-- Review 02.10.2026, Befunde B4 und N2
--
-- B4 — Archivpfade festgeschriebener Rechnungen liessen sich belegen.
-- `private.is_artifact_path` verlangte nur `status <> 'draft'`. Jedes Mitglied
-- durfte deshalb ueber die Storage-API an den Archivpfad einer
-- festgeschriebenen oder stornierten Rechnung schreiben, solange dort noch kein
-- Objekt lag:
--   (a) bei `pdf_only` dauerhaft `xrechnung.xml` — ein Objekt im GoBD-Archiv,
--       das es zu diesem Beleg nicht gibt;
--   (b) nach gescheiterter Archivierung (`incomplete`) ein beliebiges PDF, das
--       der Download danach ausliefert.
--
-- Umsetzung nach dem Muster der DATEV-Pakete (Spec 22, Review K3):
--   1  Ablegen nur mit **Reservierung**. Die setzt allein der Serverpfad
--      (Gate `finalize`) unmittelbar vor dem eigenen Upload, fuer genau ein
--      Artefakt, und nur, wenn die Rechnung es als Pfad fuehrt — fuer
--      `pdf_only` gibt es keinen XML-Pfad und damit keine Reservierung.
--      Mitgeschrieben wird der SHA-256 des erzeugten Dokuments.
--   2  Die Storage-Policy verlangt die Reservierung derselben Person,
--      hoechstens 10 Minuten alt, und genau den Pfad aus der Rechnungszeile.
--
-- Restrisiko, bewusst benannt: Wer das Festschreiben selbst ausloest, haelt
-- die Reservierung und koennte im Fenster vor dem Server hochladen. Dann
-- scheitert dessen Upload, die Byte-Gegenprobe in `archiveArtifacts` meldet
-- `ArtifactMismatchError`, und der erwartete Hash steht in der Reservierung.
-- Vorher genuegte dafuer jedes Mitglied zu jeder Zeit.
--
-- N2 — Karenzsperre lueckenhaft. Seit den Spec-17-Nachtraegen pruefen die
-- Eingangstabellen sie; offen waren noch:
--   3  `invoice_artifacts_insert` — jetzt in `is_artifact_path`.
--   4  `finalize_invoice`, `cancel_invoice`, `apply_incoming_checks`,
--      `apply_incoming_validation`, `apply_po_match` (SECURITY DEFINER, ohne
--      Pruefung). Alle haengen am Gate; die Sperre steht deshalb jetzt in
--      `private.assert_gate_token` selbst. Jeder Gate-Vorgang ist ein
--      schreibender Nutzervorgang — sechs weitere pruefen die Sperre ohnehin
--      schon einzeln —, und eine kuenftige Gate-RPC erbt sie, statt sie
--      vergessen zu koennen. Ohne Sitzung (Cron, Loeschlauf) ist
--      `account_locked()` false.

-- ============================================================================
-- 4 — Karenzsperre im Gate
-- ============================================================================
create or replace function private.assert_gate_token(p_name text, p_token text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_secret text;
begin
  select secret into v_secret from private.gate_secrets where name = p_name;

  -- Nicht konfiguriert heisst zu, nicht offen. Sonst waere das Gate genau so
  -- lange wirkungslos, wie jemand vergisst, es einzurichten.
  if v_secret is null then
    raise exception 'Gate-Secret "%" ist nicht konfiguriert — dieser Vorgang ist gesperrt', p_name
      using errcode = '42501';
  end if;

  if p_token is null or p_token <> v_secret then
    raise exception 'Dieser Vorgang ist kein direkt aufrufbarer Endpunkt'
      using errcode = '42501';
  end if;

  -- Review 02.10.2026, N2: waehrend der Karenz kein Gate-Vorgang.
  if private.account_locked() then
    raise exception 'Das Konto ist zur Loeschung vorgemerkt — dieser Vorgang ist gesperrt'
      using errcode = '42501';
  end if;
end;
$$;

-- ============================================================================
-- 1 — Reservierung
-- ============================================================================
create table public.invoice_artifact_uploads (
  id              bigint generated always as identity primary key,
  invoice_id      uuid not null references public.invoices (id) on delete restrict,
  organization_id uuid not null references public.organizations (id) on delete restrict,
  kind            text not null check (kind in ('zugferd_pdf', 'xrechnung_xml')),
  sha256          text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  reserved_by     uuid not null,
  reserved_at     timestamptz not null default now()
);
create index invoice_artifact_uploads_lookup_idx
  on public.invoice_artifact_uploads (invoice_id, kind, reserved_at);
comment on table public.invoice_artifact_uploads is
  'Review B4: Reservierung eines Archiv-Uploads (zugferd.pdf / xrechnung.xml) samt erwartetem SHA-256. Gesetzt nur ueber reserve_invoice_artifact_upload (Gate finalize); unveraenderbar.';

alter table public.invoice_artifact_uploads enable row level security;
revoke all on public.invoice_artifact_uploads from anon, authenticated;
grant select, insert, update, delete, truncate on public.invoice_artifact_uploads to service_role;

-- Ein Protokoll: geschrieben wird nur ueber die RPC, geaendert nie.
create function private.guard_invoice_artifact_upload()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'Eine Artefakt-Reservierung ist unveraenderbar' using errcode = '42501';
end;
$$;

create trigger invoice_artifact_uploads_immutable
  before update or delete on public.invoice_artifact_uploads
  for each row execute function private.guard_invoice_artifact_upload();

insert into private.pii_inventory (table_schema, table_name, column_name, classification, basis)
values
  ('public','invoice_artifact_uploads','id','keine pii','Technischer Schluessel.'),
  ('public','invoice_artifact_uploads','invoice_id','keine pii','Technischer Schluessel.'),
  ('public','invoice_artifact_uploads','organization_id','keine pii','Technischer Schluessel.'),
  ('public','invoice_artifact_uploads','kind','keine pii','Art des Artefakts.'),
  ('public','invoice_artifact_uploads','sha256','keine pii','Pruefsumme des erzeugten Dokuments.'),
  ('public','invoice_artifact_uploads','reserved_by','aufbewahren','Nutzerkennung der ausloesenden Person; pseudonym. Nachvollziehbarkeit der Archivierung (GoBD).'),
  ('public','invoice_artifact_uploads','reserved_at','keine pii','Zeitpunkt der Reservierung.');

create function public.reserve_invoice_artifact_upload(
  p_invoice_id uuid,
  p_kind       text,
  p_sha256     text,
  p_gate_token text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_invoice public.invoices;
begin
  perform private.assert_gate_token('finalize', p_gate_token);

  select * into v_invoice from public.invoices where id = p_invoice_id;

  if v_invoice.id is null
     or auth.uid() is null
     or not private.is_member(v_invoice.organization_id) then
    raise exception 'reserve_invoice_artifact_upload: Rechnung nicht gefunden' using errcode = '42501';
  end if;

  if v_invoice.status = 'draft' then
    raise exception 'reserve_invoice_artifact_upload: Entwuerfe haben kein Archiv' using errcode = '42501';
  end if;

  -- Nur, was die Zeile als Pfad fuehrt. `pdf_only` hat keinen XML-Pfad.
  if (p_kind = 'zugferd_pdf' and v_invoice.artifact_pdf_path is null)
     or (p_kind = 'xrechnung_xml' and v_invoice.artifact_xml_path is null)
     or p_kind not in ('zugferd_pdf', 'xrechnung_xml') then
    raise exception 'reserve_invoice_artifact_upload: dieses Artefakt gehoert nicht zur Rechnung' using errcode = '42501';
  end if;

  if p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'reserve_invoice_artifact_upload: Pruefsumme fehlt oder ist ungueltig' using errcode = '22023';
  end if;

  insert into public.invoice_artifact_uploads (invoice_id, organization_id, kind, sha256, reserved_by)
  values (v_invoice.id, v_invoice.organization_id, p_kind, p_sha256, auth.uid());
end;
$$;
comment on function public.reserve_invoice_artifact_upload(uuid, text, text, text) is
  'Review B4: Archiv-Upload eines Artefakts reservieren. Nur Serverpfad (Gate finalize), nur festgeschriebene Rechnungen, nur Artefakte mit Pfad in der Zeile.';

revoke execute on function public.reserve_invoice_artifact_upload(uuid, text, text, text) from public, anon;
grant  execute on function public.reserve_invoice_artifact_upload(uuid, text, text, text) to authenticated;

-- ============================================================================
-- 2 + 3 — Storage-Policy
-- ============================================================================
create function private.is_artifact_path(p_org text, p_invoice text, p_file text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_org     uuid;
  v_invoice uuid;
  v_kind    text;
  v_path    text;
begin
  if p_org is null or p_invoice is null then
    return false;
  end if;

  v_kind := case p_file
              when 'zugferd.pdf'   then 'zugferd_pdf'
              when 'xrechnung.xml' then 'xrechnung_xml'
            end;
  if v_kind is null then
    return false;
  end if;

  begin
    v_org     := p_org::uuid;
    v_invoice := p_invoice::uuid;
  exception when invalid_text_representation then
    return false;
  end;

  if not private.is_member(v_org) or private.account_locked() then
    return false;
  end if;

  v_path := p_org || '/' || p_invoice || '/' || p_file;

  -- Genau der Pfad aus der (unveraenderbaren) Rechnungszeile — und eine
  -- frische Reservierung derselben Person fuer genau dieses Artefakt.
  return exists (
           select 1
             from public.invoices i
            where i.id = v_invoice
              and i.organization_id = v_org
              and i.status <> 'draft'
              and v_path = case v_kind when 'zugferd_pdf' then i.artifact_pdf_path
                                       else i.artifact_xml_path end)
     and exists (
           select 1
             from public.invoice_artifact_uploads u
            where u.invoice_id = v_invoice
              and u.organization_id = v_org
              and u.kind = v_kind
              and u.reserved_by = auth.uid()
              and u.reserved_at > now() - interval '10 minutes');
end;
$$;
comment on function private.is_artifact_path(text, text, text) is
  'Review B4: Darf die aufrufende Person dieses Archiv-Artefakt jetzt ablegen? Pfad aus der Rechnungszeile, frische Reservierung derselben Person, keine Karenzsperre.';

revoke execute on function private.is_artifact_path(text, text, text) from public;
grant  execute on function private.is_artifact_path(text, text, text) to authenticated, service_role;

drop policy if exists invoice_artifacts_insert on storage.objects;
create policy invoice_artifacts_insert
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'invoices'
    and array_length(storage.foldername(name), 1) = 2
    and private.is_artifact_path(
          (storage.foldername(name))[1],
          (storage.foldername(name))[2],
          storage.filename(name)
        )
  );

-- Die alte Fassung ohne Dateinamen wird von nichts mehr gerufen.
drop function private.is_artifact_path(text, text);
