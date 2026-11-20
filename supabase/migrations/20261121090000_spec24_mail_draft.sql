-- Spec 24 — Versand als Mail-Entwurf (guidelines 036)
--
-- 1  `mail_settings`: Betreff- und Textvorlagen je Mandant fuer Rechnung und
--    Angebot, Vorgabe des Versandwegs (`mailto`, Entscheidung A).
-- 2  `document_dispatch_log`: Versandprotokoll, nur Einfuegen. Eigene Tabelle,
--    weil Rechnungen nach dem Festschreiben unveraenderbar sind.
--      draft_created   schreibt die Route bzw. die Server Action automatisch
--      sent_confirmed  setzt der Nutzer per Knopf
--    Protokollierbar ist nur, was versendet werden darf: festgeschriebene
--    Rechnung oder Stornobeleg (Entscheidung C), Angebot mit abgelegtem PDF.
-- 3  Loeschlauf: Vorlagen werden hart geloescht (keine Aufbewahrungspflicht,
--    koennen Namen enthalten). Das Protokoll bleibt als Nachweis zum Beleg.
--
-- Rechte: Seit Review M2 entstehen Rechte nur durch ausdrueckliches `grant`.

-- ===========================================================================
-- 1 — Vorlagen
-- ===========================================================================
create table public.mail_settings (
  organization_id uuid primary key references public.organizations(id) on delete restrict,
  invoice_subject text,
  invoice_body    text,
  quote_subject   text,
  quote_body      text,
  default_way     text not null default 'mailto' check (default_way in ('eml', 'mailto')),
  updated_at      timestamptz not null default now(),

  constraint mail_settings_lengths check (
        coalesce(char_length(invoice_subject), 0) <= 200
    and coalesce(char_length(quote_subject), 0)   <= 200
    and coalesce(char_length(invoice_body), 0)    <= 5000
    and coalesce(char_length(quote_body), 0)      <= 5000
  ),
  -- Ein Betreff ist eine Zeile. Die Route entfernt Umbrueche ohnehin; hier
  -- steht die Zusage zusaetzlich auf DB-Ebene (learning 26.07.2026).
  constraint mail_settings_subject_single_line check (
        coalesce(invoice_subject, '') !~ '[\r\n]'
    and coalesce(quote_subject, '')   !~ '[\r\n]'
  )
);
comment on table public.mail_settings is
  'Spec 24: Mail-Vorlagen je Mandant (Betreff/Text fuer Rechnung und Angebot) und Vorgabe des Versandwegs. NULL = Standardtext.';

alter table public.mail_settings enable row level security;

create policy mail_settings_select on public.mail_settings
  for select to authenticated
  using (private.is_member(organization_id));

create policy mail_settings_insert on public.mail_settings
  for insert to authenticated
  with check (private.is_member(organization_id) and not private.account_locked());

create policy mail_settings_update on public.mail_settings
  for update to authenticated
  using (private.is_member(organization_id))
  with check (private.is_member(organization_id) and not private.account_locked());

create trigger mail_settings_no_truncate
  before truncate on public.mail_settings
  for each statement execute function private.forbid_truncate();

-- ===========================================================================
-- 2 — Versandprotokoll
-- ===========================================================================
create table public.document_dispatch_log (
  id              bigint generated always as identity primary key,
  organization_id uuid not null references public.organizations(id) on delete restrict,
  invoice_id      uuid,
  quote_id        uuid,
  event           text not null check (event in ('draft_created', 'sent_confirmed')),
  way             text check (way in ('eml', 'mailto')),
  format          text check (format in ('zugferd', 'xrechnung', 'pdf')),
  created_by      uuid not null default auth.uid(),
  created_at      timestamptz not null default now(),

  constraint dispatch_one_document check ((invoice_id is null) <> (quote_id is null)),
  constraint dispatch_invoice_same_tenant
    foreign key (organization_id, invoice_id)
    references public.invoices (organization_id, id) on delete restrict,
  constraint dispatch_quote_same_tenant
    foreign key (organization_id, quote_id)
    references public.quotes (organization_id, id) on delete restrict,
  -- Ein erzeugter Entwurf hat immer einen Weg.
  constraint dispatch_draft_has_way check (event <> 'draft_created' or way is not null)
);
create index document_dispatch_log_invoice_idx on public.document_dispatch_log (invoice_id, created_at) where invoice_id is not null;
create index document_dispatch_log_quote_idx   on public.document_dispatch_log (quote_id, created_at)   where quote_id is not null;
comment on table public.document_dispatch_log is
  'Spec 24: Versandprotokoll je Beleg (Entwurf erzeugt / als versendet bestaetigt). Nur Einfuegen; Nachweis zum archivierten Beleg.';

-- Nur Einfuegen, und nur fuer Belege, die versendet werden duerfen.
create function private.guard_dispatch_log()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op <> 'INSERT' then
    raise exception 'Das Versandprotokoll ist unveraenderbar' using errcode = '42501';
  end if;

  if new.created_by is distinct from auth.uid() and not private.is_internal_caller() then
    raise exception 'Versandprotokoll: created_by ist die aufrufende Person' using errcode = '42501';
  end if;

  if new.invoice_id is not null then
    -- Festgeschrieben, nicht storniert: Rechnung oder Stornobeleg (Entscheidung C).
    if not exists (select 1 from public.invoices i
                    where i.id = new.invoice_id
                      and i.organization_id = new.organization_id
                      and i.status = 'finalized') then
      raise exception 'Versandprotokoll: nur festgeschriebene, nicht stornierte Rechnungen'
        using errcode = '42501';
    end if;
    if new.format = 'pdf' then
      raise exception 'Versandprotokoll: Rechnungen tragen zugferd oder xrechnung' using errcode = '22023';
    end if;
  else
    if not exists (select 1 from public.quotes q
                    where q.id = new.quote_id
                      and q.organization_id = new.organization_id
                      and q.pdf_sha256 is not null) then
      raise exception 'Versandprotokoll: nur Angebote mit abgelegtem PDF' using errcode = '42501';
    end if;
    if new.format is not null and new.format <> 'pdf' then
      raise exception 'Versandprotokoll: Angebote tragen nur pdf' using errcode = '22023';
    end if;
  end if;

  return new;
end;
$$;

create trigger trg_document_dispatch_log_guard
  before insert or update or delete on public.document_dispatch_log
  for each row execute function private.guard_dispatch_log();

create trigger document_dispatch_log_no_truncate
  before truncate on public.document_dispatch_log
  for each statement execute function private.forbid_truncate();

alter table public.document_dispatch_log enable row level security;

create policy dispatch_select on public.document_dispatch_log
  for select to authenticated
  using (private.is_member(organization_id));

create policy dispatch_insert on public.document_dispatch_log
  for insert to authenticated
  with check (private.is_member(organization_id)
              and not private.account_locked()
              and created_by = (select auth.uid()));

-- ===========================================================================
-- 3 — Rechte (Review M2: nur ausdruecklich)
-- ===========================================================================
grant select, insert, update on public.mail_settings to authenticated;
grant select, insert on public.document_dispatch_log to authenticated;
grant all on public.mail_settings, public.document_dispatch_log to service_role;
revoke all on function private.guard_dispatch_log() from public, anon, authenticated;

-- ===========================================================================
-- 4 — PII-Inventar (Spec 14)
-- ===========================================================================
insert into private.pii_inventory (table_schema, table_name, column_name, classification, basis) values
  ('public', 'mail_settings', 'organization_id', 'hart loeschen', 'Vorlagen ohne Aufbewahrungspflicht; der Loeschlauf entfernt die Zeile.'),
  ('public', 'mail_settings', 'invoice_subject', 'hart loeschen', 'Vorlagentext, kann Namen enthalten; keine Aufbewahrungspflicht.'),
  ('public', 'mail_settings', 'invoice_body', 'hart loeschen', 'Vorlagentext, kann Namen enthalten (Grussformel); keine Aufbewahrungspflicht.'),
  ('public', 'mail_settings', 'quote_subject', 'hart loeschen', 'Vorlagentext, kann Namen enthalten; keine Aufbewahrungspflicht.'),
  ('public', 'mail_settings', 'quote_body', 'hart loeschen', 'Vorlagentext, kann Namen enthalten (Grussformel); keine Aufbewahrungspflicht.'),
  ('public', 'mail_settings', 'default_way', 'hart loeschen', 'Einstellung, faellt mit der Zeile.'),
  ('public', 'mail_settings', 'updated_at', 'hart loeschen', 'Zeitstempel, faellt mit der Zeile.'),
  ('public', 'document_dispatch_log', 'id', 'keine pii', 'Technischer Schluessel.'),
  ('public', 'document_dispatch_log', 'organization_id', 'keine pii', 'Technischer Schluessel.'),
  ('public', 'document_dispatch_log', 'invoice_id', 'keine pii', 'Technischer Schluessel des Belegs.'),
  ('public', 'document_dispatch_log', 'quote_id', 'keine pii', 'Technischer Schluessel des Belegs.'),
  ('public', 'document_dispatch_log', 'event', 'keine pii', 'Ereignisart.'),
  ('public', 'document_dispatch_log', 'way', 'keine pii', 'Versandweg.'),
  ('public', 'document_dispatch_log', 'format', 'keine pii', 'Format des Anhangs.'),
  ('public', 'document_dispatch_log', 'created_by', 'aufbewahren', 'Nutzerkennung der handelnden Person; pseudonym. Nachweis des Versands zum aufbewahrten Beleg.'),
  ('public', 'document_dispatch_log', 'created_at', 'aufbewahren', 'Zeitpunkt des Versandereignisses, Nachweis zum Beleg.')
;

-- ===========================================================================
-- 5 — Loeschlauf (Spec 14): Vorlagen hart loeschen
-- ===========================================================================
-- Funktionskoerper aus 20261120120000_spec23b_quote_status.sql; eingefuegt
-- ist nur das Loeschen der Vorlagen vor Schritt B5.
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

      -- B4a — hart loeschen: Mail-Vorlagen (Spec 24). Keine Aufbewahrungs-
      -- pflicht, koennen Namen enthalten. Das Versandprotokoll bleibt als
      -- Nachweis zum aufbewahrten Beleg.
      delete from public.mail_settings where organization_id = v_org;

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
