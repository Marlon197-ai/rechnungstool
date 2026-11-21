-- Spec 23 B — Angebote: PDF und Statusablauf (guidelines 035, P. 7–12)
--
-- 1  Neue Spalten: sent_at, decided_at, pdf_path, pdf_sha256.
-- 2  Unveraenderbarkeit: Die neuen Spalten gehoeren wie Status und Nummer zu
--    den Feldern, die nur die Uebergaenge setzen (Sitzungsmarke
--    `quote.transition`). Inhalt bleibt ab `sent` eingefroren.
-- 3  Uebergaenge als RPCs:
--      issue_quote          draft -> sent, Nummer (falls leer), PDF-Pfad
--      set_quote_decision   sent|accepted|declined -> accepted|declined
--    Die Uebernahme (Trigger aus 23 A) nimmt jetzt draft, sent, accepted.
--    Der Rueckfall geht nach `accepted`, wenn das Angebot je versendet war.
-- 4  Angebots-PDF: Ablage unter {org}/quotes/{quote_id}/angebot.pdf, nur mit
--    Reservierung (Muster Review B4) und nur aus dem Serverpfad (Gate
--    `finalize`). `confirm_quote_pdf` schreibt die Pruefsumme genau einmal.
-- 5  Loeschlauf: loescht keine Angebote mehr (Entscheidung B, 20.11.2026).

-- ===========================================================================
-- 1 — Spalten
-- ===========================================================================
alter table public.quotes
  add column sent_at    timestamptz,
  add column decided_at timestamptz,
  add column pdf_path   text,
  add column pdf_sha256 text,
  -- Versendet heisst: Nummer und Zeitpunkt stehen fest.
  add constraint quotes_sent_has_number
    check (status not in ('sent', 'accepted', 'declined')
           or (sent_at is not null and number is not null)),
  add constraint quotes_decided_has_time
    check (status not in ('accepted', 'declined') or decided_at is not null),
  add constraint quotes_pdf_path_format
    check (pdf_path is null
           or pdf_path = organization_id::text || '/quotes/' || id::text || '/angebot.pdf'),
  add constraint quotes_pdf_sha256_format
    check (pdf_sha256 is null or (pdf_sha256 ~ '^[0-9a-f]{64}$' and pdf_path is not null));

comment on column public.quotes.sent_at is
  'Spec 23 B: Zeitpunkt des Festschreibens (Versenden). Gesetzt nur von issue_quote; entscheidet den Rueckfall nach accepted.';
comment on column public.quotes.pdf_sha256 is
  'Spec 23 B: SHA-256 des abgelegten Angebots-PDF. NULL = PDF fehlt noch (nachholbar).';

-- ===========================================================================
-- 2 — Unveraenderbarkeit (ersetzt die Fassung aus 23 A)
-- ===========================================================================
create or replace function private.enforce_quote_immutability()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_transition boolean;
begin
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then
      raise exception 'Angebot %: nur Entwuerfe duerfen geloescht werden', old.id
        using errcode = '42501';
    end if;
    if old.number is not null and not private.is_internal_caller() then
      raise exception 'Angebot %: ein nummeriertes Angebot ist nicht loeschbar', old.id
        using errcode = '42501';
    end if;
    return old;
  end if;

  v_transition := current_setting('quote.transition', true) is not distinct from new.id::text;

  if new.id is distinct from old.id
     or new.organization_id is distinct from old.organization_id
     or new.created_at is distinct from old.created_at then
    raise exception 'Angebot: id, organization_id und created_at sind nicht aenderbar'
      using errcode = '42501';
  end if;

  -- Verwaltete Felder setzen nur die Uebergaenge (guidelines 035 P. 5/7).
  if (new.status, new.number, new.numbered_at, new.sent_at, new.decided_at,
      new.pdf_path, new.pdf_sha256)
     is distinct from
     (old.status, old.number, old.numbered_at, old.sent_at, old.decided_at,
      old.pdf_path, old.pdf_sha256)
     and not v_transition then
    raise exception 'Angebot: Status, Nummer und PDF setzen nur die Uebergaenge'
      using errcode = '42501';
  end if;

  -- Einmal gesetzt, bleibt es (Nummer, Versandzeitpunkt, PDF).
  if (old.number is not null and new.number is distinct from old.number)
     or (old.sent_at is not null and new.sent_at is distinct from old.sent_at)
     or (old.pdf_path is not null and new.pdf_path is distinct from old.pdf_path)
     or (old.pdf_sha256 is not null and new.pdf_sha256 is distinct from old.pdf_sha256) then
    raise exception 'Angebot: Nummer, Versandzeitpunkt und PDF sind unveraenderbar'
      using errcode = '42501';
  end if;

  if old.status <> 'draft'
     and (to_jsonb(new) - 'status' - 'number' - 'numbered_at' - 'sent_at'
                        - 'decided_at' - 'pdf_path' - 'pdf_sha256')
         is distinct from
         (to_jsonb(old) - 'status' - 'number' - 'numbered_at' - 'sent_at'
                        - 'decided_at' - 'pdf_path' - 'pdf_sha256') then
    raise exception 'Angebot %: nur Entwuerfe sind bearbeitbar', old.id
      using errcode = '42501';
  end if;

  return new;
end;
$$;

-- ===========================================================================
-- 3 — Nummernvergabe (gemeinsam fuer Versenden und Uebernahme)
-- ===========================================================================
-- Erwartet eine gesperrte Zeile und gesetzte Sitzungsmarke. Liefert die
-- vorhandene Nummer oder vergibt die naechste (guidelines 035 P. 3).
create function private.assign_quote_number(p_quote public.quotes)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_year   int;
  v_n      bigint;
  v_number text;
begin
  if p_quote.number is not null then
    return p_quote.number;
  end if;

  v_year := extract(year from p_quote.issue_date)::int;

  insert into public.quote_counters (organization_id, year, last_value)
  values (p_quote.organization_id, v_year, 1)
  on conflict (organization_id, year)
  do update set last_value = public.quote_counters.last_value + 1
  returning last_value into v_n;

  v_number := 'AN-' || v_year::text || '-' || lpad(v_n::text, 4, '0');

  update public.quotes
     set number = v_number, numbered_at = now()
   where id = p_quote.id;

  return v_number;
end;
$$;

-- ===========================================================================
-- 4 — Uebernahme und Rueckfall (ersetzt die Fassungen aus 23 A)
-- ===========================================================================
create or replace function private.link_quote_on_invoice_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_quote  public.quotes;
  v_number text;
begin
  if new.quote_id is null then
    return new;
  end if;

  -- Zeilensperre: Uebernahme und Versenden warten aufeinander.
  select * into v_quote
    from public.quotes q
   where q.id = new.quote_id
     and q.organization_id = new.organization_id
   for update;

  if not found then
    raise exception 'Angebot nicht gefunden' using errcode = '23503';
  end if;

  if v_quote.status = 'invoiced' then
    raise exception 'Angebot % ist bereits in eine Rechnung uebernommen', v_quote.id
      using errcode = '23505';
  end if;

  -- Entscheidung A: auch direkt aus dem Entwurf. Nie aus `declined`.
  if v_quote.status not in ('draft', 'sent', 'accepted') then
    raise exception 'Angebot %: aus einem abgelehnten Angebot entsteht keine Rechnung', v_quote.id
      using errcode = '42501';
  end if;

  perform set_config('quote.transition', v_quote.id::text, true);
  v_number := private.assign_quote_number(v_quote);
  update public.quotes set status = 'invoiced' where id = v_quote.id;
  perform set_config('quote.transition', '', true);

  -- Verweis in BT-22 (guidelines 035 P. 6).
  new.notes := 'Bezug: Angebot ' || v_number || ' vom '
               || to_char(v_quote.issue_date, 'DD.MM.YYYY')
               || coalesce(E'\n\n' || nullif(btrim(new.notes), ''), '');
  return new;
end;
$$;

create or replace function private.release_quote_from_invoice()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_quote_id uuid := old.quote_id;
begin
  if v_quote_id is null then
    return null;
  end if;

  if tg_op = 'UPDATE' and not (old.status <> 'cancelled' and new.status = 'cancelled') then
    return null;
  end if;

  if exists (select 1 from public.invoices i
              where i.quote_id = v_quote_id and i.status <> 'cancelled'
                and i.id <> old.id) then
    return null;
  end if;

  -- guidelines 035 P. 10: Was beim Kunden lag, faellt auf `accepted` zurueck —
  -- es war Grundlage einer Rechnung. Nie versendet: zurueck in den Entwurf.
  perform set_config('quote.transition', v_quote_id::text, true);
  update public.quotes
     set status     = case when sent_at is not null then 'accepted' else 'draft' end,
         decided_at = case when sent_at is not null then coalesce(decided_at, now())
                           else decided_at end
   where id = v_quote_id and status = 'invoiced';
  perform set_config('quote.transition', '', true);
  return null;
end;
$$;

-- ===========================================================================
-- 5 — Uebergaenge
-- ===========================================================================
create function public.issue_quote(p_quote_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_quote  public.quotes;
  v_number text;
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;

  select * into v_quote from public.quotes where id = p_quote_id for update;

  if not found or not private.is_member(v_quote.organization_id) then
    raise exception 'Angebot nicht gefunden' using errcode = '42501';
  end if;

  if private.account_locked() then
    raise exception 'Das Konto ist zur Loeschung vorgemerkt — dieser Vorgang ist gesperrt'
      using errcode = '42501';
  end if;

  -- Idempotent: Ein zweiter Klick auf ein schon versendetes Angebot liefert
  -- dieselbe Nummer und vergibt keine neue.
  if v_quote.sent_at is not null then
    return v_quote.number;
  end if;

  if v_quote.status <> 'draft' then
    raise exception 'Angebot %: nur ein Entwurf kann versendet werden', v_quote.id
      using errcode = '42501';
  end if;

  if not exists (select 1 from public.quote_items where quote_id = v_quote.id) then
    raise exception 'Angebot %: ohne Positionen nicht versendbar', v_quote.id
      using errcode = '22023';
  end if;

  perform set_config('quote.transition', v_quote.id::text, true);
  v_number := private.assign_quote_number(v_quote);
  update public.quotes
     set status   = 'sent',
         sent_at  = now(),
         pdf_path = organization_id::text || '/quotes/' || id::text || '/angebot.pdf'
   where id = v_quote.id;
  perform set_config('quote.transition', '', true);

  return v_number;
end;
$$;
comment on function public.issue_quote(uuid) is
  'Spec 23 B: Angebot festschreiben (draft -> sent). Vergibt die Nummer, falls leer, und den PDF-Pfad. Idempotent.';

create function public.set_quote_decision(p_quote_id uuid, p_decision text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_quote public.quotes;
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;

  if p_decision is null or p_decision not in ('accepted', 'declined') then
    raise exception 'set_quote_decision: unbekannte Entscheidung' using errcode = '22023';
  end if;

  select * into v_quote from public.quotes where id = p_quote_id for update;

  if not found or not private.is_member(v_quote.organization_id) then
    raise exception 'Angebot nicht gefunden' using errcode = '42501';
  end if;

  if private.account_locked() then
    raise exception 'Das Konto ist zur Loeschung vorgemerkt — dieser Vorgang ist gesperrt'
      using errcode = '42501';
  end if;

  if v_quote.status = p_decision then
    return;
  end if;

  -- Entscheidung C: accepted <-> declined umkehrbar.
  if v_quote.status not in ('sent', 'accepted', 'declined') then
    raise exception 'Angebot %: Annahme/Ablehnung nur fuer versendete Angebote (Status %)',
      v_quote.id, v_quote.status using errcode = '42501';
  end if;

  perform set_config('quote.transition', v_quote.id::text, true);
  update public.quotes
     set status = p_decision, decided_at = now()
   where id = v_quote.id;
  perform set_config('quote.transition', '', true);
end;
$$;
comment on function public.set_quote_decision(uuid, text) is
  'Spec 23 B: Antwort des Kunden festhalten (sent|accepted|declined -> accepted|declined).';

-- ===========================================================================
-- 6 — Angebots-PDF: Reservierung, Ablage, Pruefsumme (Muster Review B4)
-- ===========================================================================
create table public.quote_pdf_uploads (
  id              bigint generated always as identity primary key,
  quote_id        uuid not null references public.quotes (id) on delete restrict,
  organization_id uuid not null references public.organizations (id) on delete restrict,
  sha256          text not null check (sha256 ~ '^[0-9a-f]{64}$'),
  reserved_by     uuid not null,
  reserved_at     timestamptz not null default now()
);
create index quote_pdf_uploads_lookup_idx
  on public.quote_pdf_uploads (quote_id, reserved_at);
comment on table public.quote_pdf_uploads is
  'Spec 23 B: Reservierung eines Angebots-PDF-Uploads samt erwartetem SHA-256. Nur ueber reserve_quote_pdf_upload (Gate finalize); unveraenderbar.';

alter table public.quote_pdf_uploads enable row level security;
revoke all on public.quote_pdf_uploads from anon, authenticated;
grant select, insert, update, delete, truncate on public.quote_pdf_uploads to service_role;

create trigger quote_pdf_uploads_immutable
  before update or delete on public.quote_pdf_uploads
  for each row execute function private.guard_invoice_artifact_upload();

create function public.reserve_quote_pdf_upload(
  p_quote_id   uuid,
  p_sha256     text,
  p_gate_token text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_quote public.quotes;
begin
  perform private.assert_gate_token('finalize', p_gate_token);

  select * into v_quote from public.quotes where id = p_quote_id;

  if v_quote.id is null
     or auth.uid() is null
     or not private.is_member(v_quote.organization_id) then
    raise exception 'reserve_quote_pdf_upload: Angebot nicht gefunden' using errcode = '42501';
  end if;

  if v_quote.pdf_path is null then
    raise exception 'reserve_quote_pdf_upload: Angebot ist nicht versendet' using errcode = '42501';
  end if;

  if v_quote.pdf_sha256 is not null then
    raise exception 'reserve_quote_pdf_upload: PDF liegt bereits ab' using errcode = '42501';
  end if;

  if p_sha256 is null or p_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'reserve_quote_pdf_upload: Pruefsumme fehlt oder ist ungueltig' using errcode = '22023';
  end if;

  insert into public.quote_pdf_uploads (quote_id, organization_id, sha256, reserved_by)
  values (v_quote.id, v_quote.organization_id, p_sha256, auth.uid());
end;
$$;
comment on function public.reserve_quote_pdf_upload(uuid, text, text) is
  'Spec 23 B: Upload des Angebots-PDF reservieren. Nur Serverpfad (Gate finalize), nur versendete Angebote ohne abgelegtes PDF.';

create function public.confirm_quote_pdf(
  p_quote_id   uuid,
  p_sha256     text,
  p_gate_token text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_quote public.quotes;
begin
  perform private.assert_gate_token('finalize', p_gate_token);

  select * into v_quote from public.quotes where id = p_quote_id for update;

  if v_quote.id is null
     or auth.uid() is null
     or not private.is_member(v_quote.organization_id) then
    raise exception 'confirm_quote_pdf: Angebot nicht gefunden' using errcode = '42501';
  end if;

  if v_quote.pdf_sha256 is not null then
    if v_quote.pdf_sha256 = p_sha256 then
      return;
    end if;
    raise exception 'confirm_quote_pdf: es liegt bereits ein anderes PDF ab' using errcode = '42501';
  end if;

  -- Bestaetigt wird nur, was vorher reserviert war.
  if not exists (select 1 from public.quote_pdf_uploads u
                  where u.quote_id = v_quote.id and u.sha256 = p_sha256) then
    raise exception 'confirm_quote_pdf: keine Reservierung zu dieser Pruefsumme' using errcode = '42501';
  end if;

  perform set_config('quote.transition', v_quote.id::text, true);
  update public.quotes set pdf_sha256 = p_sha256 where id = v_quote.id;
  perform set_config('quote.transition', '', true);
end;
$$;
comment on function public.confirm_quote_pdf(uuid, text, text) is
  'Spec 23 B: Pruefsumme des abgelegten Angebots-PDF festschreiben (einmalig). Nur Serverpfad (Gate finalize).';

create function private.is_quote_pdf_path(p_org text, p_segment text, p_quote text, p_file text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_org   uuid;
  v_quote uuid;
begin
  if p_segment is distinct from 'quotes' or p_file is distinct from 'angebot.pdf' then
    return false;
  end if;

  begin
    v_org   := p_org::uuid;
    v_quote := p_quote::uuid;
  exception when invalid_text_representation then
    return false;
  end;

  if not private.is_member(v_org) or private.account_locked() then
    return false;
  end if;

  return exists (
           select 1 from public.quotes q
            where q.id = v_quote
              and q.organization_id = v_org
              and q.pdf_path = p_org || '/quotes/' || p_quote || '/angebot.pdf'
              and q.pdf_sha256 is null)
     and exists (
           select 1 from public.quote_pdf_uploads u
            where u.quote_id = v_quote
              and u.organization_id = v_org
              and u.reserved_by = auth.uid()
              and u.reserved_at > now() - interval '10 minutes');
end;
$$;
comment on function private.is_quote_pdf_path(text, text, text, text) is
  'Spec 23 B: Darf die aufrufende Person das Angebots-PDF jetzt ablegen? Pfad aus der Angebotszeile, PDF noch nicht bestaetigt, frische Reservierung derselben Person.';

drop policy if exists quote_pdf_insert on storage.objects;
create policy quote_pdf_insert
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'invoices'
    and array_length(storage.foldername(name), 1) = 3
    and private.is_quote_pdf_path(
          (storage.foldername(name))[1],
          (storage.foldername(name))[2],
          (storage.foldername(name))[3],
          storage.filename(name)
        )
  );

-- ===========================================================================
-- 7 — Rechte
-- ===========================================================================
revoke all on function private.assign_quote_number(public.quotes) from public, anon, authenticated;
revoke execute on function private.is_quote_pdf_path(text, text, text, text) from public;
grant  execute on function private.is_quote_pdf_path(text, text, text, text) to authenticated, service_role;

revoke execute on function public.issue_quote(uuid)                          from public, anon;
grant  execute on function public.issue_quote(uuid)                          to authenticated;
revoke execute on function public.set_quote_decision(uuid, text)             from public, anon;
grant  execute on function public.set_quote_decision(uuid, text)             to authenticated;
revoke execute on function public.reserve_quote_pdf_upload(uuid, text, text) from public, anon;
grant  execute on function public.reserve_quote_pdf_upload(uuid, text, text) to authenticated;
revoke execute on function public.confirm_quote_pdf(uuid, text, text)        from public, anon;
grant  execute on function public.confirm_quote_pdf(uuid, text, text)        to authenticated;

-- ===========================================================================
-- 8 — PII-Inventar (Spec 14)
-- ===========================================================================
insert into private.pii_inventory (table_schema, table_name, column_name, classification, basis) values
  ('public', 'quotes', 'sent_at', 'aufbewahren', 'Zeitpunkt des Versendens, Handelsbrief.'),
  ('public', 'quotes', 'decided_at', 'aufbewahren', 'Zeitpunkt der Kundenentscheidung.'),
  ('public', 'quotes', 'pdf_path', 'aufbewahren', 'Ablagepfad des versendeten Angebots (Handelsbrief, §257 HGB).'),
  ('public', 'quotes', 'pdf_sha256', 'aufbewahren', 'Pruefsumme des versendeten Angebots.'),
  ('public', 'quote_pdf_uploads', 'id', 'keine pii', 'Technischer Schluessel.'),
  ('public', 'quote_pdf_uploads', 'quote_id', 'keine pii', 'Technischer Schluessel.'),
  ('public', 'quote_pdf_uploads', 'organization_id', 'keine pii', 'Technischer Schluessel.'),
  ('public', 'quote_pdf_uploads', 'sha256', 'keine pii', 'Pruefsumme des erzeugten Dokuments.'),
  ('public', 'quote_pdf_uploads', 'reserved_by', 'aufbewahren', 'Nutzerkennung der ausloesenden Person; pseudonym. Nachvollziehbarkeit der Ablage.'),
  ('public', 'quote_pdf_uploads', 'reserved_at', 'keine pii', 'Zeitpunkt der Reservierung.')
;

-- ===========================================================================
-- 9 — Loeschlauf (Spec 14): Angebote werden nicht mehr geloescht
-- ===========================================================================
-- Funktionskoerper aus 20261118120000_spec23a_quotes.sql; geaendert: Schritt
-- B3a entfaellt (Entscheidung B, guidelines 035 P. 12).
CREATE OR REPLACE FUNCTION private.execute_due_deletions()
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_req         record;
  v_org         uuid;
  v_placeholder text;
  v_requests    int := 0;
  v_orgs        int := 0;
  v_shared      int := 0;
  v_drafts      int := 0;
  v_jobs        int := 0;
  v_paths       int := 0;
  v_open        int;
  v_overdue     int;
  n             int;
  v_result      jsonb;
begin
  for v_req in
    select id, user_id
      from public.deletion_requests
     where status = 'pending'
       and scheduled_for <= now()
     order by scheduled_for
       for update skip locked
  loop
    -- ======================================================================
    -- A — Vorpruefung: kann dieser Antrag ueberhaupt vollstaendig laufen?
    -- ======================================================================
    -- Mitglieder-Verwaltung ist nicht Teil von 14. Einen Mandanten mit
    -- weiteren Mitgliedern zu anonymisieren traefe fremde Daten — er bleibt
    -- unangetastet. Vorher wurde nur er uebersprungen und der Antrag trotzdem
    -- als vollzogen gebucht: Das Konto war anonymisiert, die Kontaktdaten des
    -- Antragstellers standen weiter im Profil des geteilten Mandanten, und
    -- "executed" behauptete eine Loeschung, die nicht stattgefunden hat
    -- (Review 05.09.2026, S5).
    --
    -- Jetzt bleibt der ganze Antrag offen. Das Konto bleibt damit gesperrt und
    -- der Fall taucht in `private.deletion_health()` als ueberfaellig auf —
    -- sichtbar statt still, und von Hand aufloesbar.
    if exists (
      select 1
        from public.memberships m
       where m.user_id = v_req.user_id
         and (select count(*) from public.memberships m2
               where m2.organization_id = m.organization_id) > 1)
    then
      v_shared := v_shared + 1;
      continue;
    end if;

    v_requests := v_requests + 1;
    v_placeholder := 'geloescht+' || v_req.user_id::text || '@konto.invalid';

    -- ======================================================================
    -- B — je Mandant dieses Nutzers
    -- ======================================================================
    for v_org in
      select m.organization_id
        from public.memberships m
       where m.user_id = v_req.user_id
    loop
      v_orgs := v_orgs + 1;

      -- B1 — Storage-Pfade vormerken, BEVOR die Zeilen verschwinden.
      -- Aufbewahrt wird die Quelldatei einer festgeschriebenen Ausgangsrechnung
      -- und die eines Eingangsbelegs (29.10.2026) — dort ist sie das Original.
      insert into public.pending_storage_deletions
        (organization_id, bucket_id, object_path, reason)
      select v_org, 'invoices', j.source_path, 'import_source'
        from public.import_jobs j
       where j.organization_id = v_org
         and j.source_path is not null
         and j.incoming_invoice_id is null
         and not exists (
               select 1 from public.invoices i
                where i.id = j.invoice_id and i.status <> 'draft')
      on conflict (bucket_id, object_path) do nothing;
      get diagnostics n = row_count;
      v_paths := v_paths + n;

      insert into public.pending_storage_deletions
        (organization_id, bucket_id, object_path, reason)
      select v_org, 'invoices', a.p, 'draft_artifact'
        from public.invoices i
       cross join lateral (values (i.artifact_pdf_path), (i.artifact_xml_path)) as a(p)
       where i.organization_id = v_org
         and i.status = 'draft'
         and a.p is not null
      on conflict (bucket_id, object_path) do nothing;
      get diagnostics n = row_count;
      v_paths := v_paths + n;

      -- B2 — hart loeschen: Import-Jobs ohne aufbewahrten Beleg. Dieselbe
      -- Bedingung wie in B1 — was dort aufbewahrt wird, bleibt hier stehen.
      delete from public.import_jobs j
       where j.organization_id = v_org
         and j.incoming_invoice_id is null
         and not exists (
               select 1 from public.invoices i
                where i.id = j.invoice_id and i.status <> 'draft');
      get diagnostics n = row_count;
      v_jobs := v_jobs + n;

      -- B3 — hart loeschen: Entwuerfe samt Positionen (cascade)
      delete from public.invoices i
       where i.organization_id = v_org
         and i.status = 'draft';
      get diagnostics n = row_count;
      v_drafts := v_drafts + n;

      -- B3a — entfallen (Spec 23 B, Nutzerentscheidung 20.11.2026):
      -- Angebote loescht der Lauf nicht, auch keine Entwuerfe. Sie bleiben
      -- samt Positionen und PDF (guidelines 035 P. 12).

      -- B4 — aufbewahren (bewusst leer)
      -- Unberuehrt bleiben: invoices mit status <> 'draft' samt Positionen,
      -- seller_snapshot, Kaeuferdaten, tax_breakdown und Artefaktpfaden;
      -- invoice_counters; die Quelldateien und Import-Jobs dieser Belege.
      -- Ebenso die Eingangsbelege (Spec 17 ff.) samt Import-Job und
      -- Originaldatei. Rechtsgrundlage: §147 Abs. 1 Nr. 3 und 4 AO i. V. m.
      -- §14b UStG, 10 Jahre; Quelldateien nach guidelines 014.

      -- B5 — anonymisieren: Stammdaten und Mandant
      update public.profiles
         set legal_name           = null,
             address_line1        = null,
             address_line2        = null,
             postal_code          = null,
             city                 = null,
             vat_id               = null,
             tax_number           = null,
             is_small_business    = false,
             small_business_note  = null,
             seller_contact_name  = null,
             seller_contact_phone = null,
             seller_contact_email = null
       where organization_id = v_org;

      update public.organizations
         set name       = 'Geloeschte Organisation',
             deleted_at = coalesce(deleted_at, now())
       where id = v_org;
    end loop;

    -- ======================================================================
    -- C — Konto-Identitaet: anonymisieren und sperren, Zeile bleibt
    -- ======================================================================
    update auth.users u
       set email                       = v_placeholder,
           encrypted_password          = '!' || md5(random()::text || u.id::text),
           email_confirmed_at          = null,
           invited_at                  = null,
           confirmation_token          = '',
           confirmation_sent_at        = null,
           recovery_token              = '',
           recovery_sent_at            = null,
           email_change_token_new      = '',
           email_change                = '',
           email_change_sent_at        = null,
           email_change_token_current  = '',
           email_change_confirm_status = 0,
           last_sign_in_at             = null,
           raw_app_meta_data           = '{}'::jsonb,
           raw_user_meta_data          = '{}'::jsonb,
           phone                       = null,
           phone_confirmed_at          = null,
           phone_change                = '',
           phone_change_token          = '',
           phone_change_sent_at        = null,
           reauthentication_token      = '',
           reauthentication_sent_at    = null,
           banned_until                = now() + interval '100 years',
           deleted_at                  = coalesce(u.deleted_at, now()),
           updated_at                  = now()
     where u.id = v_req.user_id;

    update auth.identities i
       set identity_data   = jsonb_build_object('sub', i.user_id::text,
                                                'email', v_placeholder),
           last_sign_in_at = null,
           updated_at      = now()
     where i.user_id = v_req.user_id;

    delete from auth.sessions        where user_id = v_req.user_id;
    delete from auth.refresh_tokens  where user_id = v_req.user_id::text;
    delete from auth.mfa_factors     where user_id = v_req.user_id;
    delete from auth.one_time_tokens where user_id = v_req.user_id;
    delete from auth.flow_state      where user_id = v_req.user_id;
    delete from auth.audit_log_entries
     where payload ->> 'actor_id' = v_req.user_id::text;

    -- ======================================================================
    -- D — Antrag als vollzogen festhalten
    -- ======================================================================
    update public.deletion_requests
       set status = 'executed'
     where id = v_req.id;
  end loop;

  -- ======================================================================
  -- E — Die Spur des Laufs (S4)
  -- ======================================================================
  -- Auch ein Lauf ohne Arbeit schreibt seine Zeile: Genau das unterscheidet
  -- "nichts zu tun" von "der Job laeuft nicht mehr".
  select count(*) into v_open
    from public.pending_storage_deletions where deleted_at is null;
  select count(*) into v_overdue
    from public.deletion_requests
   where status = 'pending' and scheduled_for <= now();

  insert into public.deletion_run_log
    (requests_executed, organizations, blocked_shared, drafts_deleted,
     import_jobs_deleted, storage_paths_queued, storage_open, requests_overdue)
  values (v_requests, v_orgs, v_shared, v_drafts, v_jobs, v_paths, v_open, v_overdue);

  v_result := jsonb_build_object(
    'requests',             v_requests,
    'organizations',        v_orgs,
    'blocked_shared',       v_shared,
    'drafts_deleted',       v_drafts,
    'import_jobs_deleted',  v_jobs,
    'storage_paths_queued', v_paths,
    'storage_open',         v_open,
    'requests_overdue',     v_overdue
  );

  return v_result;
end;
$function$

;
