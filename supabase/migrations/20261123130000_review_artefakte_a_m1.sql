-- Folgepruefung Artefakte (22.11.2026), Befund A-M1
-- (Bericht docs/security/security-review-2026-11-22-artefakte.md)
--
-- Befund: Ein Mitglied, das festschreibt, konnte im Fenster zwischen
-- Reservierung und Server-Upload mit dem eigenen JWT eine eigene Datei als
-- `zugferd.pdf`/`xrechnung.xml` ablegen. Am Beleg gab es keine gespeicherte
-- Pruefsumme; Download, Vorschau, Mail-Anhang und ZIP-Export lieferten das
-- Objekt ungeprueft aus, der Reparaturweg pruefte nur die Existenz.
--
-- Umsetzung (Nutzerentscheidung 23.11.2026: sperren + selbst reparieren;
-- Altbestand beim Abruf neu erzeugen):
--   1  `invoice_artifact_confirmations`: je Artefakt genau eine bestaetigte
--      Pruefsumme. Gesetzt nur von `confirm_invoice_artifact` (Gate
--      `finalize`), und nur, wenn die Pruefsumme zu einer Reservierung des
--      Servers gehoert. Unveraenderbar.
--   2  `invoice_artifact_reference_hashes`: die Pruefsummen, die der Server je
--      fuer ein Artefakt reserviert hat — die Referenz, gegen die der Server
--      das Objekt im Archiv haelt.
--   3  `invoice_artifact_quarantine` + `quarantine_invoice_artifact`: Der
--      Server markiert ein abweichendes Objekt (Gate). Die Datenbank prueft
--      selbst, dass (a) nichts bestaetigt ist, (b) die beobachtete Pruefsumme
--      zu keiner Reservierung gehoert und (c) das Objekt **nach** einer
--      Reservierung entstanden ist. (c) schuetzt den Altbestand: Ein Objekt,
--      das vor jeder Reservierung lag, ist nie markierbar und damit nie
--      loeschbar (GoBD) — auch wenn eine Neuerzeugung heute anders ausfaellt.
--   4  DELETE-Policy: nur ein markiertes, unbestaetigtes Objekt, nur durch die
--      markierende Person, nur 10 Minuten.
--   5  `is_artifact_path`: nach der Bestaetigung kein Ablegen mehr.
--   6  PII-Inventar.

-- ============================================================================
-- 1 — Bestaetigte Pruefsummen
-- ============================================================================
create table public.invoice_artifact_confirmations (
  invoice_id      uuid not null references public.invoices (id) on delete restrict,
  organization_id uuid not null references public.organizations (id) on delete restrict,
  kind            text not null check (kind in ('zugferd_pdf', 'xrechnung_xml')),
  sha256          text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  confirmed_by    uuid not null,
  confirmed_at    timestamptz not null default now(),
  primary key (invoice_id, kind)
);
comment on table public.invoice_artifact_confirmations is
  'Review A-M1: bestaetigte Pruefsumme je Archiv-Artefakt. Gesetzt nur ueber confirm_invoice_artifact (Gate finalize); unveraenderbar. Ausgeliefert wird nur, was dazu passt.';

alter table public.invoice_artifact_confirmations enable row level security;
revoke all on public.invoice_artifact_confirmations from anon, authenticated;
grant select on public.invoice_artifact_confirmations to authenticated;
grant select, insert, update, delete, truncate on public.invoice_artifact_confirmations to service_role;

create policy invoice_artifact_confirmations_select
  on public.invoice_artifact_confirmations for select
  to authenticated
  using (private.is_member(organization_id));

create function private.guard_invoice_artifact_confirmation()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'Eine bestaetigte Artefakt-Pruefsumme ist unveraenderbar' using errcode = '42501';
end;
$$;

create trigger invoice_artifact_confirmations_immutable
  before update or delete on public.invoice_artifact_confirmations
  for each row execute function private.guard_invoice_artifact_confirmation();

-- ============================================================================
-- 2 — Referenz: die Pruefsummen der Reservierungen
-- ============================================================================
create function public.invoice_artifact_reference_hashes(p_invoice_id uuid, p_kind text)
returns text[]
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_org uuid;
begin
  select organization_id into v_org from public.invoices where id = p_invoice_id;
  if v_org is null or auth.uid() is null or not private.is_member(v_org) then
    raise exception 'invoice_artifact_reference_hashes: Rechnung nicht gefunden' using errcode = '42501';
  end if;

  return coalesce((
    select array_agg(distinct u.sha256 order by u.sha256)
      from public.invoice_artifact_uploads u
     where u.invoice_id = p_invoice_id
       and u.organization_id = v_org
       and u.kind = p_kind), '{}');
end;
$$;
comment on function public.invoice_artifact_reference_hashes(uuid, text) is
  'Review A-M1: Pruefsummen, die der Server fuer dieses Artefakt reserviert hat (Referenz fuer den Vergleich mit dem Archiv). Nur Mitglieder.';

revoke execute on function public.invoice_artifact_reference_hashes(uuid, text) from public, anon;
grant  execute on function public.invoice_artifact_reference_hashes(uuid, text) to authenticated;

-- ============================================================================
-- 1b — Bestaetigen
-- ============================================================================
create function public.confirm_invoice_artifact(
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
  v_invoice  public.invoices;
  v_existing text;
begin
  perform private.assert_gate_token('finalize', p_gate_token);

  select * into v_invoice from public.invoices where id = p_invoice_id;
  if v_invoice.id is null
     or auth.uid() is null
     or not private.is_member(v_invoice.organization_id) then
    raise exception 'confirm_invoice_artifact: Rechnung nicht gefunden' using errcode = '42501';
  end if;

  if v_invoice.status = 'draft'
     or p_kind not in ('zugferd_pdf', 'xrechnung_xml')
     or (p_kind = 'zugferd_pdf' and v_invoice.artifact_pdf_path is null)
     or (p_kind = 'xrechnung_xml' and v_invoice.artifact_xml_path is null) then
    raise exception 'confirm_invoice_artifact: dieses Artefakt gehoert nicht zur Rechnung' using errcode = '42501';
  end if;

  if p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'confirm_invoice_artifact: Pruefsumme fehlt oder ist ungueltig' using errcode = '22023';
  end if;

  -- Bestaetigt wird nur, was der Server selbst erzeugt und reserviert hat.
  if not exists (
    select 1 from public.invoice_artifact_uploads u
     where u.invoice_id = p_invoice_id
       and u.organization_id = v_invoice.organization_id
       and u.kind = p_kind
       and u.sha256 = p_sha256) then
    raise exception 'confirm_invoice_artifact: Pruefsumme gehoert zu keiner Reservierung' using errcode = '42501';
  end if;

  select sha256 into v_existing
    from public.invoice_artifact_confirmations
   where invoice_id = p_invoice_id and kind = p_kind;

  if v_existing is not null then
    if v_existing <> p_sha256 then
      raise exception 'confirm_invoice_artifact: bereits mit anderer Pruefsumme bestaetigt' using errcode = '42501';
    end if;
    return;
  end if;

  insert into public.invoice_artifact_confirmations (invoice_id, organization_id, kind, sha256, confirmed_by)
  values (p_invoice_id, v_invoice.organization_id, p_kind, p_sha256, auth.uid());
end;
$$;
comment on function public.confirm_invoice_artifact(uuid, text, text, text) is
  'Review A-M1: Archiv-Artefakt bestaetigen. Nur Serverpfad (Gate finalize), nur mit einer Pruefsumme aus einer Reservierung, einmalig.';

revoke execute on function public.confirm_invoice_artifact(uuid, text, text, text) from public, anon;
grant  execute on function public.confirm_invoice_artifact(uuid, text, text, text) to authenticated;

-- ============================================================================
-- 3 — Quarantaene
-- ============================================================================
create table public.invoice_artifact_quarantine (
  id              bigint generated always as identity primary key,
  invoice_id      uuid not null references public.invoices (id) on delete restrict,
  organization_id uuid not null references public.organizations (id) on delete restrict,
  kind            text not null check (kind in ('zugferd_pdf', 'xrechnung_xml')),
  observed_sha256 text not null check (observed_sha256 ~ '^[0-9a-f]{64}$'),
  flagged_by      uuid not null,
  flagged_at      timestamptz not null default now()
);
create index invoice_artifact_quarantine_lookup_idx
  on public.invoice_artifact_quarantine (invoice_id, kind, flagged_at);
comment on table public.invoice_artifact_quarantine is
  'Review A-M1: Protokoll untergeschobener Archiv-Objekte (beobachtete Pruefsumme). Gesetzt nur ueber quarantine_invoice_artifact (Gate finalize); unveraenderbar. Oeffnet fuer 10 Minuten das Loeschen genau dieses Objekts durch die markierende Person.';

alter table public.invoice_artifact_quarantine enable row level security;
revoke all on public.invoice_artifact_quarantine from anon, authenticated;
grant select, insert, update, delete, truncate on public.invoice_artifact_quarantine to service_role;

create trigger invoice_artifact_quarantine_immutable
  before update or delete on public.invoice_artifact_quarantine
  for each row execute function private.guard_invoice_artifact_upload();

create function public.quarantine_invoice_artifact(
  p_invoice_id      uuid,
  p_kind            text,
  p_observed_sha256 text,
  p_gate_token      text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_invoice public.invoices;
  v_path    text;
  v_created timestamptz;
begin
  perform private.assert_gate_token('finalize', p_gate_token);

  select * into v_invoice from public.invoices where id = p_invoice_id;
  if v_invoice.id is null
     or auth.uid() is null
     or not private.is_member(v_invoice.organization_id) then
    raise exception 'quarantine_invoice_artifact: Rechnung nicht gefunden' using errcode = '42501';
  end if;

  v_path := case p_kind when 'zugferd_pdf'   then v_invoice.artifact_pdf_path
                        when 'xrechnung_xml' then v_invoice.artifact_xml_path end;
  if v_invoice.status = 'draft' or v_path is null then
    raise exception 'quarantine_invoice_artifact: dieses Artefakt gehoert nicht zur Rechnung' using errcode = '42501';
  end if;

  if p_observed_sha256 is null or p_observed_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'quarantine_invoice_artifact: Pruefsumme fehlt oder ist ungueltig' using errcode = '22023';
  end if;

  -- (a) Bestaetigt ist bestaetigt.
  if exists (select 1 from public.invoice_artifact_confirmations c
              where c.invoice_id = p_invoice_id and c.kind = p_kind) then
    raise exception 'quarantine_invoice_artifact: das Artefakt ist bestaetigt' using errcode = '42501';
  end if;

  -- (b) Was der Server selbst erzeugt hat, ist kein fremdes Objekt.
  if exists (select 1 from public.invoice_artifact_uploads u
              where u.invoice_id = p_invoice_id and u.kind = p_kind
                and u.sha256 = p_observed_sha256) then
    raise exception 'quarantine_invoice_artifact: die Pruefsumme gehoert zu einer Reservierung' using errcode = '42501';
  end if;

  -- (c) Nur ein Objekt, das in einem Reservierungsfenster entstanden ist.
  -- Altbestand von vor der ersten Reservierung bleibt unberuehrbar.
  select o.created_at into v_created
    from storage.objects o
   where o.bucket_id = 'invoices' and o.name = v_path;
  if v_created is null then
    raise exception 'quarantine_invoice_artifact: kein Objekt im Archiv' using errcode = '42501';
  end if;
  if not exists (select 1 from public.invoice_artifact_uploads u
                  where u.invoice_id = p_invoice_id and u.kind = p_kind
                    and u.reserved_at <= v_created) then
    raise exception 'quarantine_invoice_artifact: das Objekt lag vor jeder Reservierung (Altbestand)' using errcode = '42501';
  end if;

  insert into public.invoice_artifact_quarantine (invoice_id, organization_id, kind, observed_sha256, flagged_by)
  values (p_invoice_id, v_invoice.organization_id, p_kind, p_observed_sha256, auth.uid());
end;
$$;
comment on function public.quarantine_invoice_artifact(uuid, text, text, text) is
  'Review A-M1: abweichendes Archiv-Objekt markieren. Nur Serverpfad (Gate finalize); nur unbestaetigt, nicht vom Server erzeugt und nach einer Reservierung entstanden.';

revoke execute on function public.quarantine_invoice_artifact(uuid, text, text, text) from public, anon;
grant  execute on function public.quarantine_invoice_artifact(uuid, text, text, text) to authenticated;

-- ============================================================================
-- 4 — Loeschen nur markierter Objekte
-- ============================================================================
create function private.is_quarantined_artifact(p_org text, p_invoice text, p_file text)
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
begin
  if p_org is null or p_invoice is null then
    return false;
  end if;

  v_kind := case p_file when 'zugferd.pdf' then 'zugferd_pdf'
                        when 'xrechnung.xml' then 'xrechnung_xml' end;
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

  return exists (
           select 1 from public.invoice_artifact_quarantine q
            where q.invoice_id = v_invoice
              and q.organization_id = v_org
              and q.kind = v_kind
              and q.flagged_by = auth.uid()
              and q.flagged_at > now() - interval '10 minutes')
     and not exists (
           select 1 from public.invoice_artifact_confirmations c
            where c.invoice_id = v_invoice and c.kind = v_kind);
end;
$$;
comment on function private.is_quarantined_artifact(text, text, text) is
  'Review A-M1: Darf die aufrufende Person dieses Archiv-Objekt loeschen? Nur nach Markierung durch den Server (10 Minuten, dieselbe Person), nie nach der Bestaetigung.';

revoke execute on function private.is_quarantined_artifact(text, text, text) from public;
grant  execute on function private.is_quarantined_artifact(text, text, text) to authenticated, service_role;

drop policy if exists invoice_artifacts_quarantined_delete on storage.objects;
create policy invoice_artifacts_quarantined_delete
  on storage.objects for delete
  to authenticated
  using (
    bucket_id = 'invoices'
    and array_length(storage.foldername(name), 1) = 2
    and private.is_quarantined_artifact(
          (storage.foldername(name))[1],
          (storage.foldername(name))[2],
          storage.filename(name)
        )
  );

-- ============================================================================
-- 5 — Nach der Bestaetigung kein Ablegen mehr
-- ============================================================================
create or replace function private.is_artifact_path(p_org text, p_invoice text, p_file text)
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
  -- Review A-M1: und nur, solange nichts bestaetigt ist.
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
              and u.reserved_at > now() - interval '10 minutes')
     and not exists (
           select 1
             from public.invoice_artifact_confirmations c
            where c.invoice_id = v_invoice and c.kind = v_kind);
end;
$$;

-- ============================================================================
-- 6 — PII-Inventar
-- ============================================================================
insert into private.pii_inventory (table_schema, table_name, column_name, classification, basis)
values
  ('public','invoice_artifact_confirmations','invoice_id','keine pii','Technischer Schluessel.'),
  ('public','invoice_artifact_confirmations','organization_id','keine pii','Technischer Schluessel.'),
  ('public','invoice_artifact_confirmations','kind','keine pii','Art des Artefakts.'),
  ('public','invoice_artifact_confirmations','sha256','keine pii','Pruefsumme des archivierten Dokuments.'),
  ('public','invoice_artifact_confirmations','confirmed_by','aufbewahren','Nutzerkennung der ausloesenden Person; pseudonym. Nachvollziehbarkeit der Archivierung (GoBD).'),
  ('public','invoice_artifact_confirmations','confirmed_at','keine pii','Zeitpunkt der Bestaetigung.'),
  ('public','invoice_artifact_quarantine','id','keine pii','Technischer Schluessel.'),
  ('public','invoice_artifact_quarantine','invoice_id','keine pii','Technischer Schluessel.'),
  ('public','invoice_artifact_quarantine','organization_id','keine pii','Technischer Schluessel.'),
  ('public','invoice_artifact_quarantine','kind','keine pii','Art des Artefakts.'),
  ('public','invoice_artifact_quarantine','observed_sha256','keine pii','Pruefsumme des untergeschobenen Objekts.'),
  ('public','invoice_artifact_quarantine','flagged_by','aufbewahren','Nutzerkennung der Sitzung, in der die Abweichung erkannt wurde; pseudonym. Nachvollziehbarkeit (GoBD, Sicherheit).'),
  ('public','invoice_artifact_quarantine','flagged_at','keine pii','Zeitpunkt der Markierung.');
