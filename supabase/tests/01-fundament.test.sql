-- 01 — Fundament: Validierungs-Skript
--
-- Uebersetzt die Akzeptanzkriterien aus specs/01-datenbank-fundament.md in reines,
-- ausfuehrbares SQL (keine psql-Metakommandos — laeuft auch ueber den Supabase MCP
-- execute_sql). Jede Pruefung wirft bei Fehlschlag eine Exception: ein Durchlauf ohne
-- Fehler heisst, alle Kriterien sind erfuellt.
--
-- Laeuft komplett in EINER Transaktion mit ROLLBACK am Ende — persistiert NICHTS.
-- Das ist Pflicht, weil finalisierte Rechnungen per Trigger nicht mehr loeschbar sind.
-- Seedet zwei auth.users (nur im Scratch-Kontext sinnvoll; in echt aus Signups, Spec 02).
--
-- Teil A: die urspruenglichen Akzeptanzkriterien (23.07.2026).
-- Teil B: die sechs Luecken aus dem Review vom 26.07.2026 — jede als Angriff aus
--         Client-Sicht formuliert. Diese Faelle sind der Grund fuer die Migration
--         20260726_fundament_hardening.sql und muessen dauerhaft fehlschlagen.
--
-- Verifiziert am 26.07.2026 gegen Projekt gsdbnhwhvrptbwqiqbfb: sauberer Durchlauf,
-- Projekt danach leer.
--
-- Nachgezogen am 26.08.2026 (Spec 15): Spec 05 hat am 03.08.2026 zur Regel
-- gemacht, dass ein Beleg ohne Position nicht festgeschrieben werden kann und
-- dass die uebergebenen Summen zu den Positionen passen muessen
-- (`private.assert_invoice_totals`). Dieses Skript stammt von davor und lief
-- seitdem gegen JEDE Umgebung rot — aufgefallen ist es erst, als der db-Job aus
-- Spec 15 es zum ersten Mal automatisch ausfuehrte. Genau dafuer gibt es ihn.

begin;
do $$
declare
  v_token text;   -- Gate-Secret (Review 04.08.2026, S1) — wird gelesen, nie hartkodiert
  ua uuid := '11111111-1111-1111-1111-111111111111';
  ub uuid := '22222222-2222-2222-2222-222222222222';
  org_a uuid; org_b uuid;
  i1 uuid; i2 uuid; i3 uuid;
  n1 text; n3 text;
  cnt int; nrows int; ok boolean; vid uuid; item uuid; draft uuid;
begin
  -- Der Trigger on_auth_user_created (Spec 02) legt je User Org + Membership +
  -- leeres Profil an. Kein Aufruf von bootstrap_organization mehr: das RPC ist
  -- seit der Haertung fuer authenticated gesperrt (Review-Befund 6), und der
  -- Trigger ist ohnehin der Weg, den die Produktion geht.
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values
    (ua, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','a@test.local','',now(),now(),'{}','{}'),
    (ub, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','b@test.local','',now(),now(),'{}','{}');

  select organization_id into org_a from public.memberships where user_id = ua;
  select organization_id into org_b from public.memberships where user_id = ub;
  if org_a is null or org_b is null or org_a = org_b then
    raise exception 'FAIL Setup: Bootstrap-Trigger hat keine getrennten Orgs angelegt';
  end if;

  -- ==========================================================================
  -- Teil A — urspruengliche Akzeptanzkriterien
  -- ==========================================================================

  perform set_config('request.jwt.claims', json_build_object('sub', ub)::text, true);
  select secret into v_token from private.gate_secrets where name = 'finalize';
  if v_token is null then raise exception 'SETUP: Gate-Secret "finalize" ist nicht gesetzt'; end if;

  set local role authenticated;
  insert into public.invoices (organization_id) values (org_b);

  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  insert into public.invoices (organization_id) values (org_a);

  -- AK: RLS-Sichtbarkeit — A sieht genau 1
  select count(*) into cnt from public.invoices;
  if cnt <> 1 then raise exception 'FAIL RLS-Sichtbarkeit: A sieht % statt 1', cnt; end if;

  -- AK: Cross-Org-Update trifft 0 Zeilen
  update public.invoices set issue_date = current_date where organization_id = org_b;
  get diagnostics nrows = row_count;
  if nrows <> 0 then raise exception 'FAIL RLS: Cross-Org-Update traf % Zeilen', nrows; end if;

  -- AK: invoice_counters ohne Direktzugriff. Seit der Haertung fehlt schon das
  -- Tabellenrecht, davor griff nur die fehlende Policy — beides ist ein Pass.
  ok := false;
  begin
    select count(*) into cnt from public.invoice_counters;
    ok := (cnt = 0);
  exception when insufficient_privilege then ok := true;
  end;
  if not ok then raise exception 'FAIL: invoice_counters direkt lesbar'; end if;

  -- AK: Nummernkreis lueckenlos trotz verworfenem Entwurf
  --
  -- Jeder Beleg, der festgeschrieben wird, traegt eine Position und passende
  -- Summen. Beides verlangt `private.assert_invoice_totals` seit Spec 05
  -- (20260803144628) — vorher ging auch ein leerer Beleg durch. Die Summen
  -- werden mitgegeben statt aus der Zeile gelesen, weil `invoices.total_*` per
  -- Default auf 0 steht und die App sie im Preflight berechnet (Spec 07).
  insert into public.invoices (organization_id, issue_date) values (org_a, date '2026-03-01') returning id into i1;
  insert into public.invoices (organization_id, issue_date) values (org_a, date '2026-03-02') returning id into i2;
  insert into public.invoices (organization_id, issue_date) values (org_a, date '2026-03-03') returning id into i3;
  insert into public.invoice_items (invoice_id, position, description, quantity, unit_price, tax_rate, line_net)
  values (i1, 1, 'Beratung', 1, 100, 19, 100),
         (i3, 1, 'Beratung', 1, 100, 19, 100);
  n1 := public.finalize_invoice(i1, v_token, public.invoice_fingerprint(i1),
          p_total_net => 100, p_total_tax => 19, p_total_gross => 119,
          p_tax_breakdown => '[{"taxableAmount": 100, "taxAmount": 19}]'::jsonb);
  delete from public.invoices where id = i2;   -- Entwurf ohne Position, erlaubt
  n3 := public.finalize_invoice(i3, v_token, public.invoice_fingerprint(i3),
          p_total_net => 100, p_total_tax => 19, p_total_gross => 119,
          p_tax_breakdown => '[{"taxableAmount": 100, "taxAmount": 19}]'::jsonb);
  if n1 <> 'RE-2026-0001' then raise exception 'FAIL Nummer1: %', n1; end if;
  if n3 <> 'RE-2026-0002' then raise exception 'FAIL Nummer3 (Luecke): %', n3; end if;

  -- ==========================================================================
  -- Teil B — Review 26.07.2026: die sechs geschlossenen Luecken
  -- Alles aus Client-Sicht (role authenticated, gueltiger JWT-Claim).
  -- ==========================================================================

  -- B1: Position darf nicht aus einer finalisierten Rechnung herausgeloest werden.
  --     Der alte Trigger prueft nur den ZIEL-Beleg und liess das Umhaengen durch.
  insert into public.invoices (organization_id) values (org_a) returning id into draft;
  insert into public.invoices (organization_id) values (org_a) returning id into vid;
  insert into public.invoice_items (invoice_id, position, description, quantity, unit_price, tax_rate, line_net)
    values (vid, 1, 'Beratung', 10, 100, 19, 1000) returning id into item;
  perform public.finalize_invoice(vid, v_token, public.invoice_fingerprint(vid),
            p_total_net => 1000, p_total_tax => 190, p_total_gross => 1190,
            p_tax_breakdown => '[{"taxableAmount": 1000, "taxAmount": 190}]'::jsonb);

  ok := false;
  begin update public.invoice_items set invoice_id = draft where id = item;
  exception when others then ok := true; end;
  if not ok then raise exception 'FAIL B1: Position liess sich aus finalisierter Rechnung umhaengen'; end if;

  select count(*) into cnt from public.invoice_items where invoice_id = vid;
  if cnt <> 1 then raise exception 'FAIL B1: finalisierte Rechnung hat % statt 1 Position', cnt; end if;

  -- B2: Ein Entwurf traegt keine Nummer und kein finalized_at.
  ok := false;
  begin insert into public.invoices (organization_id, number) values (org_a, 'RE-2026-9999');
  exception when others then ok := true; end;
  if not ok then raise exception 'FAIL B2: Entwurf mit vorbelegter Nummer anlegbar'; end if;

  ok := false;
  begin update public.invoices set number = 'FANTASIE-0042' where id = draft;
  exception when others then ok := true; end;
  if not ok then raise exception 'FAIL B2: Nummer auf Entwurf setzbar'; end if;

  ok := false;
  begin update public.invoices set finalized_at = now() where id = draft;
  exception when others then ok := true; end;
  if not ok then raise exception 'FAIL B2: finalized_at auf Entwurf setzbar'; end if;

  -- B3: Der Soft-Delete-Marker gehoert Spec 14, nicht dem Client.
  ok := false;
  begin update public.organizations set deleted_at = now() where id = org_a;
  exception when others then ok := true; end;
  if not ok then raise exception 'FAIL B3: organizations.deleted_at durch Client setzbar'; end if;

  -- ... Umbenennen muss weiter gehen.
  update public.organizations set name = 'Org A neu' where id = org_a;
  get diagnostics nrows = row_count;
  if nrows <> 1 then raise exception 'FAIL B3: Organisation nicht mehr umbenennbar'; end if;

  -- B4: Profilzeile ist bearbeitbar, nicht loeschbar.
  ok := false;
  begin delete from public.profiles where organization_id = org_a;
  exception when others then ok := true; end;
  if not ok then raise exception 'FAIL B4: profiles-Zeile loeschbar'; end if;

  -- B5: Praefix-Format wird von der DB erzwungen, nicht nur von zod.
  ok := false;
  begin update public.profiles set invoice_prefix = '  ../hack -- ' where organization_id = org_a;
  exception when others then ok := true; end;
  if not ok then raise exception 'FAIL B5: invoice_prefix mit Sonderzeichen speicherbar'; end if;

  update public.profiles set invoice_prefix = 'KANZLEI-A' where organization_id = org_a;
  get diagnostics nrows = row_count;
  if nrows <> 1 then raise exception 'FAIL B5: gueltiger Praefix wird abgelehnt'; end if;

  -- B6: bootstrap_organization ist kein Client-RPC mehr.
  ok := false;
  begin perform public.bootstrap_organization('Extra-Org');
  exception when others then ok := true; end;
  if not ok then raise exception 'FAIL B6: bootstrap_organization fuer authenticated aufrufbar'; end if;

  -- ==========================================================================
  -- Teil A (Fortsetzung) — Trigger greift auch an RLS/BYPASSRLS vorbei
  -- ==========================================================================
  reset role;
  perform set_config('request.jwt.claims', '', true);
  select id into vid from public.invoices where organization_id = org_a and status = 'finalized' limit 1;

  -- AK: kein Update auf finalized
  ok := false;
  begin update public.invoices set issue_date = current_date where id = vid;
  exception when others then ok := true; end;
  if not ok then raise exception 'FAIL: finalisierte Rechnung war aenderbar'; end if;

  -- AK: kein Delete auf finalized
  ok := false;
  begin delete from public.invoices where id = vid;
  exception when others then ok := true; end;
  if not ok then raise exception 'FAIL: finalisierte Rechnung war loeschbar'; end if;

  -- AK: Positionen an finalized eingefroren
  ok := false;
  begin insert into public.invoice_items (invoice_id, position, description, quantity, unit_price, tax_rate)
        values (vid, 1, 'X', 1, 1, 19);
  exception when others then ok := true; end;
  if not ok then raise exception 'FAIL: Position an finalisierter Rechnung einfuegbar'; end if;

  -- AK: Storno-Uebergang (nur Storno-Felder) erlaubt
  update public.invoices set status = 'cancelled', cancelled_at = now() where id = vid;
  if (select status from public.invoices where id = vid) <> 'cancelled' then
    raise exception 'FAIL: gueltiger Storno-Uebergang blockiert'; end if;

  -- AK: unzulaessiger Uebergang cancelled->draft blockiert
  ok := false;
  begin update public.invoices set status = 'draft' where id = vid;
  exception when others then ok := true; end;
  if not ok then raise exception 'FAIL: cancelled->draft war erlaubt'; end if;

  raise notice 'ALLE FUNDAMENT-KRITERIEN ERFUELLT (Teil A + B)';
end $$;
rollback;
