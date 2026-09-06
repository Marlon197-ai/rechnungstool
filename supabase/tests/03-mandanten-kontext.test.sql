-- 03 — Mandanten-Kontext: Trennung und stillgelegte Mandanten
--
-- Reines, ausfuehrbares SQL ohne psql-Metakommandos — laeuft ueber psql im
-- CI-Job `db` und ueber den Supabase MCP `execute_sql`. Jede Pruefung wirft bei
-- Fehlschlag; ein Durchlauf ohne Fehler heisst, alle geprueften Kriterien sind
-- erfuellt.
--
-- Laeuft komplett in EINER Transaktion mit ROLLBACK — persistiert NICHTS.
--
-- ABGRENZUNG: Die Anwendungsseite (Cookie-Override, Redirect-Matrix, Header)
-- steht in `scripts/e2e-mandant.ts` und in `tests/active-org.test.ts`. Hier
-- steht, was die Datenbank allein zusichert — und nur das traegt, wenn jemand
-- mit gueltigem JWT und dem Publishable Key direkt an PostgREST geht.
--
-- Vergleiche bewusst als `is distinct from`: Fehlt eine erwartete Zeile, ist die
-- Variable NULL, und `NULL <> x` waere NULL — die Pruefung liefe stumm durch.

begin;
do $$
declare
  u_still uuid := gen_random_uuid();
  u_aktiv uuid := gen_random_uuid();
  org_still uuid; org_aktiv uuid;
  inv uuid;
  cnt int; erlaubt boolean;
begin
  -- ==========================================================================
  -- 0 — Testbestand: zwei Mandanten, einer davon stillgelegt
  -- ==========================================================================
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values
    (u_still,'00000000-0000-0000-0000-000000000000','authenticated','authenticated',
     'mandant-still-' || u_still || '@test.local','$2a$10$abcdefghijklmnopqrstuv',now(),now(),
     '{"provider":"email"}','{"firma":"Stillgelegt GmbH"}'),
    (u_aktiv,'00000000-0000-0000-0000-000000000000','authenticated','authenticated',
     'mandant-aktiv-' || u_aktiv || '@test.local','$2a$10$abcdefghijklmnopqrstuv',now(),now(),
     '{"provider":"email"}','{"firma":"Aktiv GmbH"}');

  select organization_id into org_still from public.memberships where user_id = u_still;
  select organization_id into org_aktiv from public.memberships where user_id = u_aktiv;

  if org_still is null or org_aktiv is null then
    raise exception 'SETUP: der Signup-Trigger aus Spec 02 hat keine Membership angelegt';
  end if;

  -- Der Zustand nach dem Loeschlauf (Spec 14): der Mandant traegt `deleted_at`.
  update public.organizations set deleted_at = now() where id = org_still;

  -- ==========================================================================
  -- 1 — Stillgelegter Mandant: nichts mehr lesbar
  -- ==========================================================================
  -- Bis zum Review 06.09.2026 (S1) war `deleted_at` allein eine Zusage von
  -- `src/lib/tenant/active-org.ts`. Ueber PostgREST war der Mandant vollstaendig
  -- offen — sichtbar, beschreibbar, aenderbar. `references/runbooks/
  -- pruefungszugriff.md` sagt aber zu, dass nach dem Vollzug niemand die Belege
  -- mehr ueber die App sieht.
  perform set_config('request.jwt.claims', json_build_object('sub', u_still)::text, true);
  set local role authenticated;

  select count(*) into cnt from public.organizations where id = org_still;
  if cnt is distinct from 0 then
    raise exception 'FAIL 1a: der stillgelegte Mandant ist noch sichtbar (% Zeilen)', cnt;
  end if;

  select count(*) into cnt from public.memberships where organization_id = org_still;
  if cnt is distinct from 0 then
    raise exception 'FAIL 1b: die Mitgliedschaft im stillgelegten Mandanten ist noch sichtbar (% Zeilen)', cnt;
  end if;

  select count(*) into cnt from public.profiles where organization_id = org_still;
  if cnt is distinct from 0 then
    raise exception 'FAIL 1c: die Stammdaten des stillgelegten Mandanten sind noch lesbar (% Zeilen)', cnt;
  end if;

  -- ==========================================================================
  -- 2 — Stillgelegter Mandant: nichts mehr schreibbar
  -- ==========================================================================
  -- Der schaerfste Fall: Nach dem Vollzug bleibt ein bereits ausgestelltes
  -- Access-Token bis `exp` gueltig (PostgREST prueft die Signatur, nicht
  -- `auth.sessions`), und `private.account_locked()` greift nicht mehr, weil
  -- der Antrag dann `executed` ist. Eine hier angelegte Zeile gehoerte zu
  -- niemandem mehr und kein Lauf haette sie je wieder eingesammelt.
  erlaubt := true;
  begin
    insert into public.invoices (organization_id, status, issue_date, buyer_name, buyer_country_code)
    values (org_still, 'draft', current_date, 'Kunde', 'DE');
  exception when insufficient_privilege then
    erlaubt := false;
  end;
  if erlaubt then
    raise exception 'FAIL 2a: im stillgelegten Mandanten liess sich eine Rechnung anlegen';
  end if;

  update public.profiles set legal_name = 'Nach dem Loeschen' where organization_id = org_still;
  get diagnostics cnt = row_count;
  if cnt is distinct from 0 then
    raise exception 'FAIL 2b: die Stammdaten des stillgelegten Mandanten liessen sich aendern (% Zeilen)', cnt;
  end if;

  erlaubt := true;
  begin
    insert into public.import_jobs (organization_id, status, file_type)
    values (org_still, 'uploaded', 'pdf');
  exception when insufficient_privilege then
    erlaubt := false;
  end;
  if erlaubt then
    raise exception 'FAIL 2c: im stillgelegten Mandanten liess sich ein Import-Job anlegen';
  end if;

  -- ==========================================================================
  -- 3 — Gegenprobe: der aktive Mandant ist unberuehrt
  -- ==========================================================================
  -- Ohne diesen Abschnitt waeren 1 und 2 auch dann gruen, wenn `is_member()`
  -- schlicht immer `false` lieferte.
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', u_aktiv)::text, true);
  set local role authenticated;

  select count(*) into cnt from public.organizations where id = org_aktiv;
  if cnt is distinct from 1 then
    raise exception 'FAIL 3a: der aktive Mandant ist nicht sichtbar (% Zeilen)', cnt;
  end if;

  insert into public.invoices (organization_id, status, issue_date, buyer_name, buyer_country_code)
  values (org_aktiv, 'draft', current_date, 'Kunde', 'DE') returning id into inv;

  insert into public.invoice_items
    (invoice_id, position, description, quantity, unit_price, tax_rate, tax_category, unit_code, line_net)
  values (inv, 1, 'Leistung', 1, 100, 19, 'S', 'C62', 100);

  update public.profiles set legal_name = 'Aktiv GmbH' where organization_id = org_aktiv;
  get diagnostics cnt = row_count;
  if cnt is distinct from 1 then
    raise exception 'FAIL 3b: die Stammdaten des aktiven Mandanten liessen sich nicht aendern (% Zeilen)', cnt;
  end if;

  -- ==========================================================================
  -- 4 — Mandantentrennung: der fremde Mandant bleibt unsichtbar
  -- ==========================================================================
  -- Die Grundzusage aus Spec 01, hier als Dauerprobe: Der Cookie-Override in
  -- `active-org.ts` waehlt nur aus eigenen Mitgliedschaften — aber die Auswahl
  -- soll gar nicht erst entstehen koennen, und selbst wenn, muss die RLS sie
  -- abweisen.
  select count(*) into cnt from public.organizations where id = org_still;
  if cnt is distinct from 0 then
    raise exception 'FAIL 4a: ein fremder Mandant ist sichtbar (% Zeilen)', cnt;
  end if;

  select count(*) into cnt from public.memberships where organization_id = org_still;
  if cnt is distinct from 0 then
    raise exception 'FAIL 4b: fremde Mitgliedschaften sind sichtbar (% Zeilen)', cnt;
  end if;

  erlaubt := true;
  begin
    insert into public.invoices (organization_id, status, issue_date, buyer_name, buyer_country_code)
    values (org_still, 'draft', current_date, 'Kunde', 'DE');
  exception when insufficient_privilege then
    erlaubt := false;
  end;
  if erlaubt then
    raise exception 'FAIL 4c: im fremden Mandanten liess sich eine Rechnung anlegen';
  end if;

  reset role;
  raise notice 'Spec 03: alle Pruefungen bestanden.';
end $$;
rollback;
