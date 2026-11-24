-- 32 — Review A-M1: bestaetigte Pruefsumme je Archiv-Artefakt, Quarantaene
-- (Migration 20261123130000_review_artefakte_a_m1)
--
-- Reines SQL ohne psql-Metakommandos, eine Transaktion mit ROLLBACK. Braucht
-- das Gate-Secret `finalize` wie Test 07. Jede Pruefung wirft bei Fehlschlag.
--   1  Referenz: nur Mitglieder, liefert die reservierten Pruefsummen
--   2  Bestaetigen: nur mit Gate, nur reservierte Pruefsumme, einmalig;
--      Tabelle fuer Mitglieder lesbar, nicht schreibbar
--   3  Nach der Bestaetigung: weder ablegen noch loeschen noch markieren
--   4  Quarantaene: untergeschobenes Objekt markierbar und nur von der
--      markierenden Person, nur 10 Minuten loeschbar; vom Server erzeugte
--      Pruefsumme und Altbestand (Objekt vor jeder Reservierung) nie
--   5  Mandantengrenze

begin;

do $$
declare
  ua uuid := 'c3201111-1111-4111-8111-111111111111';
  uc uuid := 'c3203333-3333-4333-8333-333333333333';
  ub uuid := 'c3202222-2222-4222-8222-222222222222';
  org_a uuid;
  inv uuid; legacy uuid;
  v_token text; v_print text;
  h_server text := repeat('a', 64);
  h_forged text := repeat('f', 64);
  refs text[];
  blockiert boolean; cnt int; nrows int;
  pdf_path text; legacy_path text;
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values
    (ua, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','c32-a@test.local','',now(),now(),'{}','{}'),
    (ub, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','c32-b@test.local','',now(),now(),'{}','{}'),
    (uc, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','c32-c@test.local','',now(),now(),'{}','{}');
  select organization_id into org_a from public.memberships where user_id = ua;
  insert into public.memberships (user_id, organization_id) values (uc, org_a);

  select secret into v_token from private.gate_secrets where name = 'finalize';
  if v_token is null then raise exception 'SETUP: Gate-Secret "finalize" ist nicht gesetzt'; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  set local role authenticated;

  -- Zwei festgeschriebene pdf_only-Rechnungen.
  for i in 1..2 loop
    insert into public.invoices (organization_id, status, issue_date, buyer_name,
                                 buyer_city, buyer_postal_code, buyer_country_code,
                                 total_net, total_tax, total_gross, tax_breakdown, output_mode)
    values (org_a, 'draft', date '2026-11-01', 'Kunden AG', 'Frankfurt', '60311', 'DE',
            100, 19, 119,
            '[{"taxCategory":"S","taxRate":"19.00","taxableAmount":"100.00","taxAmount":"19.00","exemptionReason":null}]'::jsonb,
            'pdf_only')
    returning id into inv;
    insert into public.invoice_items
      (invoice_id, position, description, quantity, unit_price, tax_rate, tax_category, unit_code, line_net)
    values (inv, 1, 'Leistung', 1, 100, 19, 'S', 'C62', 100);
    select public.invoice_fingerprint(inv) into v_print;
    perform public.finalize_invoice(inv, v_token, v_print,
      '{"legalName":"Lieferant GmbH","vatId":"DE123456789"}'::jsonb, 'pdf-only',
      org_a::text || '/' || inv::text || '/zugferd.pdf', null);
    if i = 1 then legacy := inv; end if;
  end loop;
  pdf_path    := org_a::text || '/' || inv::text || '/zugferd.pdf';
  legacy_path := org_a::text || '/' || legacy::text || '/zugferd.pdf';

  -- Altbestand: Objekt liegt, bevor es je eine Reservierung gab (vor 27.10.).
  reset role;
  insert into storage.objects (bucket_id, name, owner, metadata, created_at)
  values ('invoices', legacy_path, ua, '{}'::jsonb, now() - interval '30 days');
  set local role authenticated;

  -- ==========================================================================
  -- 1 — Referenz
  -- ==========================================================================
  refs := public.invoice_artifact_reference_hashes(inv, 'zugferd_pdf');
  if refs <> '{}' then raise exception 'FAIL 1a: Referenz ohne Reservierung: %', refs; end if;

  -- Server reserviert und laedt hoch (wie archiveArtifacts).
  perform public.reserve_invoice_artifact_upload(inv, 'zugferd_pdf', h_server, v_token);
  refs := public.invoice_artifact_reference_hashes(inv, 'zugferd_pdf');
  if refs <> array[h_server] then raise exception 'FAIL 1b: Referenz falsch: %', refs; end if;

  perform set_config('request.jwt.claims', json_build_object('sub', ub)::text, true);
  blockiert := false;
  begin refs := public.invoice_artifact_reference_hashes(inv, 'zugferd_pdf');
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 1c: fremder Mandant liest die Referenz'; end if;
  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);

  -- ==========================================================================
  -- 4 — Quarantaene (vor der Bestaetigung)
  -- ==========================================================================
  -- Der Innentaeter (ua, reservierende Person) schiebt im Fenster unter.
  insert into storage.objects (bucket_id, name, owner, metadata)
  values ('invoices', pdf_path, ua, '{}'::jsonb);

  -- Ohne Markierung: nicht loeschbar.
  perform set_config('storage.allow_delete_query', 'true', true);
  delete from storage.objects where bucket_id = 'invoices' and name = pdf_path;
  get diagnostics nrows = row_count;
  if nrows <> 0 then raise exception 'FAIL 4a: unmarkiertes Objekt geloescht'; end if;

  blockiert := false;
  begin perform public.quarantine_invoice_artifact(inv, 'zugferd_pdf', h_forged, 'falsch');
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 4b: Markierung ohne Gate'; end if;

  blockiert := false;
  begin perform public.quarantine_invoice_artifact(inv, 'zugferd_pdf', h_server, v_token);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 4c: vom Server erzeugte Pruefsumme markiert'; end if;

  -- Altbestand: nie markierbar, auch nicht mit frischer Reservierung.
  perform public.reserve_invoice_artifact_upload(legacy, 'zugferd_pdf', h_server, v_token);
  blockiert := false;
  begin perform public.quarantine_invoice_artifact(legacy, 'zugferd_pdf', h_forged, v_token);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 4d: Altbestand markiert'; end if;
  delete from storage.objects where bucket_id = 'invoices' and name = legacy_path;
  get diagnostics nrows = row_count;
  if nrows <> 0 then raise exception 'FAIL 4e: Altbestand geloescht'; end if;

  perform public.quarantine_invoice_artifact(inv, 'zugferd_pdf', h_forged, v_token);

  -- Anderes Mitglied darf das markierte Objekt nicht loeschen.
  perform set_config('request.jwt.claims', json_build_object('sub', uc)::text, true);
  delete from storage.objects where bucket_id = 'invoices' and name = pdf_path;
  get diagnostics nrows = row_count;
  if nrows <> 0 then raise exception 'FAIL 4f: fremde Person loescht markiertes Objekt'; end if;

  -- Abgelaufene Markierung zaehlt nicht.
  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  reset role;
  alter table public.invoice_artifact_quarantine disable trigger invoice_artifact_quarantine_immutable;
  update public.invoice_artifact_quarantine set flagged_at = now() - interval '11 minutes' where invoice_id = inv;
  alter table public.invoice_artifact_quarantine enable trigger invoice_artifact_quarantine_immutable;
  set local role authenticated;
  delete from storage.objects where bucket_id = 'invoices' and name = pdf_path;
  get diagnostics nrows = row_count;
  if nrows <> 0 then raise exception 'FAIL 4g: abgelaufene Markierung genutzt'; end if;

  -- Frisch markiert: die markierende Person loescht genau dieses Objekt.
  perform public.quarantine_invoice_artifact(inv, 'zugferd_pdf', h_forged, v_token);
  delete from storage.objects where bucket_id = 'invoices' and name = pdf_path;
  get diagnostics nrows = row_count;
  if nrows <> 1 then raise exception 'FAIL 4h: markiertes Objekt nicht loeschbar (%)', nrows; end if;

  -- Server legt das eigene Objekt neu ab.
  insert into storage.objects (bucket_id, name, owner, metadata)
  values ('invoices', pdf_path, ua, '{}'::jsonb);

  -- ==========================================================================
  -- 2 — Bestaetigen
  -- ==========================================================================
  blockiert := false;
  begin perform public.confirm_invoice_artifact(inv, 'zugferd_pdf', h_server, 'falsch');
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 2a: Bestaetigung ohne Gate'; end if;

  blockiert := false;
  begin perform public.confirm_invoice_artifact(inv, 'zugferd_pdf', h_forged, v_token);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 2b: fremde Pruefsumme bestaetigt'; end if;

  blockiert := false;
  begin perform public.confirm_invoice_artifact(inv, 'xrechnung_xml', h_server, v_token);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 2c: XML zu pdf_only bestaetigt'; end if;

  perform public.confirm_invoice_artifact(inv, 'zugferd_pdf', h_server, v_token);
  perform public.confirm_invoice_artifact(inv, 'zugferd_pdf', h_server, v_token); -- idempotent

  select count(*) into cnt from public.invoice_artifact_confirmations
   where invoice_id = inv and kind = 'zugferd_pdf' and sha256 = h_server and confirmed_by = ua;
  if cnt <> 1 then raise exception 'FAIL 2d: Bestaetigung nicht lesbar (%)', cnt; end if;

  blockiert := false;
  begin
    insert into public.invoice_artifact_confirmations (invoice_id, organization_id, kind, sha256, confirmed_by)
    values (legacy, org_a, 'zugferd_pdf', h_forged, ua);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 2e: Bestaetigung direkt geschrieben'; end if;

  blockiert := false;
  begin update public.invoice_artifact_confirmations set sha256 = h_forged where invoice_id = inv;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 2f: Bestaetigung geaendert'; end if;

  reset role;
  blockiert := false;
  begin update public.invoice_artifact_confirmations set sha256 = h_forged where invoice_id = inv;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 2g: Bestaetigung mit Tabellenrecht geaendert'; end if;
  set local role authenticated;

  -- ==========================================================================
  -- 3 — Nach der Bestaetigung
  -- ==========================================================================
  -- Neue Reservierung + neue Markierung helfen nicht.
  perform public.reserve_invoice_artifact_upload(inv, 'zugferd_pdf', h_server, v_token);
  blockiert := false;
  begin perform public.quarantine_invoice_artifact(inv, 'zugferd_pdf', repeat('e', 64), v_token);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 3a: bestaetigtes Artefakt markiert'; end if;

  delete from storage.objects where bucket_id = 'invoices' and name = pdf_path;
  get diagnostics nrows = row_count;
  if nrows <> 0 then raise exception 'FAIL 3b: bestaetigtes Artefakt geloescht'; end if;

  -- Ablegen: die Policy-Funktion direkt (dieselben Claims, frische
  -- Reservierung von ua liegt vor) — ein INSERT scheitert hier ohnehin am
  -- vorhandenen Objekt.
  reset role;
  if private.is_artifact_path(org_a::text, inv::text, 'zugferd.pdf') then
    raise exception 'FAIL 3c: Ablegen nach der Bestaetigung erlaubt';
  end if;
  set local role authenticated;

  -- ==========================================================================
  -- 5 — Mandantengrenze
  -- ==========================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', ub)::text, true);
  select count(*) into cnt from public.invoice_artifact_confirmations where invoice_id = inv;
  if cnt <> 0 then raise exception 'FAIL 5a: fremder Mandant sieht die Bestaetigung'; end if;
  blockiert := false;
  begin perform public.confirm_invoice_artifact(inv, 'zugferd_pdf', h_server, v_token);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 5b: fremder Mandant bestaetigt'; end if;
  blockiert := false;
  begin perform public.quarantine_invoice_artifact(legacy, 'zugferd_pdf', h_forged, v_token);
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 5c: fremder Mandant markiert'; end if;

  reset role;
  raise notice '32-review-artefakte-a-m1: alle Pruefungen bestanden';
end;
$$;

rollback;
