-- Spec 14 / Visual Loop 29.10.2026 — der Loeschlauf kennt Eingangsbelege.
--
-- Befund: `private.execute_due_deletions()` stammt aus Spec 14 und kannte nur
-- `import_jobs.invoice_id`. Eingangsrechnungen (Spec 17/18) haengen ueber
-- `import_jobs.incoming_invoice_id` an ihrem Job, `invoice_id` ist dort null.
-- Der Lauf hielt deshalb jeden Eingangs-Job fuer „ohne aufbewahrten Beleg“:
-- B1 merkte die Originaldatei (`{org}/imports/{job}/quelle.*`) zur physischen
-- Loeschung vor, B2 loeschte den Job. Die Zeile in `incoming_invoices` blieb
-- stehen — ohne Verbindung zu ihrem Original.
--
-- Gemessen am lokalen Stack (Transaktion, zurueckgerollt): Konto A mit sieben
-- Eingangsbelegen, davon drei freigegeben → `storage_paths_queued: 7`,
-- `import_jobs_deleted: 7`, alle sieben `import_source`.
--
-- Empfangene Rechnungen sind zehn Jahre aufzubewahren (§ 147 Abs. 1 Nr. 4 AO
-- i. V. m. § 14b Abs. 1 UStG), eine E-Rechnung im Format, in dem sie empfangen
-- wurde. `source_snapshot` ist die geparste Fassung, nicht das Original.
--
-- Fix: B1 und B2 behandeln einen Job mit Eingangsbeleg wie einen Job mit
-- festgeschriebener Ausgangsrechnung — Job und Quelldatei bleiben. Die
-- Gegenprobe in `tools/purge-storage.ts` misst das zusaetzlich nach.
-- Alles Uebrige ist unveraendert aus 20260905200752 uebernommen.

create or replace function private.execute_due_deletions()
 returns jsonb
 language plpgsql
 security definer
 set search_path to ''
as $function$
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
$function$;
