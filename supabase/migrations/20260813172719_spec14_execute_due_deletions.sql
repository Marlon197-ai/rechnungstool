-- ============================================================================
-- 14 — Ausfuehrung nach Karenz: private.execute_due_deletions()
-- ============================================================================
-- guidelines 020, Dreiteilung des Bestands:
--
--   anonymisieren   auth.users, auth.identities, profiles, organizations
--   hart loeschen   Entwuerfe samt Positionen, Import-Jobs und Quelldateien
--                   ohne aufbewahrten Beleg, Sitzungen und Auth-Nebentabellen
--   aufbewahren     finalisierte und stornierte Rechnungen, ihre Positionen,
--                   Artefakte, Kaeuferdaten, seller_snapshot, Nummernkreis und
--                   die Quelldateien dieser Belege (guidelines 014) — 10 Jahre
--
-- Der Aufbewahren-Block ist im Code ein no-op und steht trotzdem ausdruecklich
-- da: Was diese Funktion NICHT anfasst, ist die eigentliche Zusage.
--
-- Der Lauf schreibt keine PII in Rueckgabe oder Fehlermeldungen — nur IDs und
-- Zaehlwerte (rules/security.md).

create function private.execute_due_deletions()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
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
  n             int;
begin
  -- `skip locked`: Faellt ein Lauf aus und der naechste holt nach, waehrend der
  -- Runbook-Weg parallel angestossen wird, arbeiten beide nebeneinander statt
  -- denselben Antrag zweimal.
  for v_req in
    select id, user_id
      from public.deletion_requests
     where status = 'pending'
       and scheduled_for <= now()
     order by scheduled_for
       for update skip locked
  loop
    v_requests := v_requests + 1;
    v_placeholder := 'geloescht+' || v_req.user_id::text || '@konto.invalid';

    -- ======================================================================
    -- A — je Mandant dieses Nutzers
    -- ======================================================================
    for v_org in
      select m.organization_id
        from public.memberships m
       where m.user_id = v_req.user_id
    loop
      -- Mitglieder-Verwaltung ist ausdruecklich nicht Teil von 14. Einen
      -- Mandanten mit weiteren Mitgliedern zu anonymisieren traefe fremde
      -- Daten — er bleibt unangetastet und wird gezaehlt.
      if (select count(*) from public.memberships m2
           where m2.organization_id = v_org) > 1 then
        v_shared := v_shared + 1;
        continue;
      end if;

      v_orgs := v_orgs + 1;

      -- --------------------------------------------------------------------
      -- A1 — Storage-Pfade vormerken, BEVOR die Zeilen verschwinden
      -- --------------------------------------------------------------------
      -- Die physische Loeschung ist ein protokollierter Runbook-Schritt: der
      -- App-Pfad traegt keinen Service-Role-Key, und ein `delete` auf
      -- storage.objects wuerde nur die Zeile entfernen, nicht das Objekt.
      insert into public.pending_storage_deletions
        (organization_id, bucket_id, object_path, reason)
      select v_org, 'invoices', j.source_path, 'import_source'
        from public.import_jobs j
       where j.organization_id = v_org
         and j.source_path is not null
         and not exists (
               select 1 from public.invoices i
                where i.id = j.invoice_id and i.status <> 'draft')
      on conflict (bucket_id, object_path) do nothing;
      get diagnostics n = row_count;
      v_paths := v_paths + n;

      -- Entwuerfe tragen normalerweise keine Artefakte (die entstehen erst beim
      -- Festschreiben). Der Zweig steht trotzdem hier: Faende sich doch eines,
      -- waere es sonst genau der verwaiste Rest, den 14 verhindern soll.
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

      -- --------------------------------------------------------------------
      -- A2 — hart loeschen: Import-Jobs ohne aufbewahrten Beleg
      -- --------------------------------------------------------------------
      -- Zuerst die Jobs, dann die Entwuerfe: import_jobs.invoice_id zeigt ohne
      -- `on delete`-Regel auf invoices, die umgekehrte Reihenfolge liefe in
      -- eine Fremdschluesselverletzung.
      delete from public.import_jobs j
       where j.organization_id = v_org
         and not exists (
               select 1 from public.invoices i
                where i.id = j.invoice_id and i.status <> 'draft');
      get diagnostics n = row_count;
      v_jobs := v_jobs + n;

      -- --------------------------------------------------------------------
      -- A3 — hart loeschen: Entwuerfe samt Positionen (cascade)
      -- --------------------------------------------------------------------
      delete from public.invoices i
       where i.organization_id = v_org
         and i.status = 'draft';
      get diagnostics n = row_count;
      v_drafts := v_drafts + n;

      -- --------------------------------------------------------------------
      -- A4 — aufbewahren (bewusst leer)
      -- --------------------------------------------------------------------
      -- Unberuehrt bleiben: invoices mit status <> 'draft' samt Positionen,
      -- seller_snapshot, Kaeuferdaten, tax_breakdown und Artefaktpfaden;
      -- invoice_counters; die Quelldateien und Import-Jobs dieser Belege.
      -- Rechtsgrundlage: §147 Abs. 1 Nr. 3 AO i. V. m. §14b UStG, 10 Jahre;
      -- Quelldateien nach guidelines 014. Der automatische Ablauf der Frist
      -- ist Backlog (Kriterium: issue_date + 10 Jahre).

      -- --------------------------------------------------------------------
      -- A5 — anonymisieren: Stammdaten und Mandant
      -- --------------------------------------------------------------------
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
    -- B — Konto-Identitaet: anonymisieren und sperren, Zeile bleibt
    -- ======================================================================
    -- Die Zeile faellt NICHT weg (guidelines 015): ohne sie greift keine
    -- RLS-Policy mehr, und die aufbewahrungspflichtigen Belege waeren fuer
    -- niemanden mehr erreichbar.
    --
    -- confirmed_at fehlt hier absichtlich — generierte Spalte aus
    -- email_confirmed_at/phone_confirmed_at, sie folgt automatisch.
    update auth.users u
       set email                       = v_placeholder,
           -- Kein bcrypt-Hash beginnt mit '!': jeder Vergleich schlaegt fehl.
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

    -- identity_data traegt die E-Mail (auth.identities.email ist daraus
    -- generiert und folgt automatisch).
    update auth.identities i
       set identity_data   = jsonb_build_object('sub', i.user_id::text,
                                                'email', v_placeholder),
           last_sign_in_at = null,
           updated_at      = now()
     where i.user_id = v_req.user_id;

    -- Laufende Sitzungen und alles, was eine neue erzeugen koennte.
    delete from auth.sessions        where user_id = v_req.user_id;
    delete from auth.refresh_tokens  where user_id = v_req.user_id::text;
    delete from auth.mfa_factors     where user_id = v_req.user_id;
    delete from auth.one_time_tokens where user_id = v_req.user_id;
    delete from auth.flow_state      where user_id = v_req.user_id;
    -- GoTrue-Protokoll: traegt E-Mail und IP des Anmeldevorgangs.
    delete from auth.audit_log_entries
     where payload ->> 'actor_id' = v_req.user_id::text;

    -- ======================================================================
    -- C — Antrag als vollzogen festhalten
    -- ======================================================================
    update public.deletion_requests
       set status = 'executed'
     where id = v_req.id;
  end loop;

  return jsonb_build_object(
    'requests',        v_requests,
    'organizations',   v_orgs,
    'shared_skipped',  v_shared,
    'drafts_deleted',  v_drafts,
    'import_jobs_deleted', v_jobs,
    'storage_paths_queued', v_paths
  );
end;
$$;

comment on function private.execute_due_deletions() is
  'Spec 14: fuehrt faellige Loeschantraege aus (anonymisieren / hart loeschen / aufbewahren / Storage vormerken). Idempotent: ein zweiter Lauf findet keinen offenen Antrag mehr.';

-- Kein Client ruft das auf — nur der Scheduler und der Runbook-Weg.
revoke execute on function private.execute_due_deletions()
  from public, anon, authenticated;
