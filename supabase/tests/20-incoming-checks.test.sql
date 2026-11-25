-- 20 — Eingang: Pruefstufe (DB-Anteil)
--
-- Reines, ausfuehrbares SQL ohne psql-Metakommandos — laeuft ueber den Supabase
-- MCP `execute_sql` und ueber `psql -f` in der CI. Jede Pruefung wirft bei
-- Fehlschlag; ein Durchlauf ohne Fehler heisst, alle geprueften Kriterien sind
-- erfuellt. Komplett in EINER Transaktion mit ROLLBACK — persistiert NICHTS.
--
-- ABGRENZUNG: Was geprueft wird (Pflichtangaben, Rechenkette, Duplikat-
-- erkennung), steht in `tests/incoming-checks.test.ts`. Hier stehen die
-- Zusicherungen, die nur die Datenbank geben kann:
--
--   1  Der Prueflauf ist nur mit Gate-Secret aufrufbar
--   2  Er ersetzt idempotent — Quittungen und fremde Befundarten bleiben
--   3  Der Status folgt den Befunden, auch zurueck nach einer Korrektur
--   4  Umgehungen ueber PostgREST: Status direkt setzen, Befund loeschen oder
--      umschreiben, als `approved` anlegen, `checks_stale` zuruecksetzen
--   5  Der Freigabe-Guard (Fehler, Warnung, Quittung)
--   6  Eine Aenderung nach dem Lauf entwertet ihn
--   7  Freigegeben ist eingefroren
--   8  Der fachliche Duplikatriegel, der verlorene Wettlauf, abgelehnte Belege
--   9  Ablehnung mit Grund
--  10  Mandantengrenze

begin;

-- Seit Review Spec 20 (G1) verlangt die Freigabe eine gelungene
-- Formatpruefung (`validated_at`). Belege dieses Tests gelten als validiert,
-- sofern ein Abschnitt nichts anderes sagt; die Freigabesperre ohne
-- Validierung prueft `20-incoming-checks.test.sql` (Abschnitt 11). Nur in
-- dieser Transaktion (ROLLBACK).
alter table public.incoming_invoices alter column validated_at set default now();

-- Dieser Test prueft die Trigger- und RLS-Schicht als `authenticated`. Seit
-- Review Spec 18 (D1) darf `authenticated` Inhalt von Belegen und Positionen
-- nicht mehr direkt schreiben — das prueft `18-incoming-xml.test.sql` (5h–5j).
-- Damit die Pruefungen hier weiter die Trigger treffen und nicht schon das
-- fehlende Recht, gilt das alte Recht nur in dieser Transaktion (ROLLBACK).
grant insert, update on public.incoming_invoices to authenticated;
grant insert, update, delete on public.incoming_invoice_lines to authenticated;

-- Das Gate-Secret existiert nur in dieser Transaktion.
insert into private.gate_secrets (name, secret)
values ('incoming_checks', 'test-secret-incoming-checks-0123456789abcdef')
on conflict (name) do update set secret = excluded.secret;

do $$
declare
  g1_none uuid; g1_unavail uuid; g1_pdf uuid;
  tok constant text := 'test-secret-incoming-checks-0123456789abcdef';

  ua uuid := 'cb111111-1111-1111-1111-111111111111';
  ub uuid := 'cb222222-2222-2222-2222-222222222222';
  org_a uuid; org_b uuid;

  inv uuid;   -- der Beleg, der den Lauf durchlaeuft
  orig uuid;  -- Erstbeleg (Ebene 2)
  dup uuid;   -- sein Duplikat, das den Wettlauf verliert
  dup2 uuid;  -- zweites Duplikat, rueckt nach Ablehnung des Erstbelegs nicht nach
  inv_b uuid; -- fremder Mandant, gleicher Schluessel

  f_warn uuid; f_val uuid; f_err uuid;
  v_ack_by uuid; v_ack_at timestamptz;
  v_status text; v_dup uuid;
  v_ret public.incoming_invoice_status;
  blockiert boolean; v_msg text; cnt int; nrows int;

  no_findings constant jsonb := '[]'::jsonb;
  one_warning constant jsonb := '[{"type":"missing_field","severity":"warning","code":"missing_service_date","fieldPath":"serviceDate","legalBasis":"§ 14 Abs. 4 Nr. 6 UStG","relatedInvoiceId":null}]';
  one_error constant jsonb := '[{"type":"calc_mismatch","severity":"error","code":"calc_grand_total","fieldPath":"documentTotals.grandTotal","legalBasis":"EN 16931 BR-CO-15","relatedInvoiceId":null}]';
begin
  insert into auth.users (id, instance_id, aud, role, email, encrypted_password,
                          created_at, updated_at, raw_app_meta_data, raw_user_meta_data)
  values
    (ua, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','pa@test.local','',now(),now(),'{}','{}'),
    (ub, '00000000-0000-0000-0000-000000000000','authenticated','authenticated','pb@test.local','',now(),now(),'{}','{}');

  select organization_id into org_a from public.memberships where user_id = ua;
  select organization_id into org_b from public.memberships where user_id = ub;
  if org_a is null or org_b is null then
    raise exception 'SETUP: der Bootstrap-Trigger hat keine Organisation angelegt';
  end if;

  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  set local role authenticated;

  insert into public.incoming_invoices
    (organization_id, source, status, external_number, external_number_normalized,
     supplier_key, issue_date, document_grand_total)
  values
    (org_a, 'xrechnung_cii', 'extracted', 'RE-1', 'RE1', 'DE123456789', date '2026-09-01', 279.65)
  returning id into inv;

  -- Ein Befund einer anderen Stufe (Spec 18, KoSIT) — er muss jeden Lauf
  -- ueberleben.
  insert into public.incoming_invoice_findings
    (incoming_invoice_id, organization_id, finding_type, severity, code)
  values (inv, org_a, 'validation', 'info', 'kosit_br_de_hint')
  returning id into f_val;

  -- ==========================================================================
  -- 1 — Nur mit Gate-Secret
  -- ==========================================================================
  foreach v_msg in array array[null, '', 'falsch'] loop
    blockiert := false;
    begin
      perform public.apply_incoming_checks(inv, no_findings, null, v_msg);
    exception when insufficient_privilege then blockiert := true;
    end;
    if not blockiert then raise exception 'FAIL 1a: Prueflauf ohne gueltiges Secret (%) lief', coalesce(v_msg, 'NULL'); end if;
  end loop;

  -- Fremde Befundarten lassen sich darueber weder anlegen noch entfernen.
  blockiert := false;
  begin
    perform public.apply_incoming_checks(inv,
      '[{"type":"validation","severity":"info","code":"x","fieldPath":null,"legalBasis":null,"relatedInvoiceId":null}]',
      null, tok);
  exception when invalid_parameter_value then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 1b: der Lauf nahm einen validation-Befund an'; end if;

  -- ==========================================================================
  -- 2 — Idempotent ersetzen
  -- ==========================================================================
  v_ret := public.apply_incoming_checks(inv, one_warning, null, tok);
  if v_ret <> 'checked' then raise exception 'FAIL 2a: Warnung allein ergab %', v_ret; end if;

  select id into f_warn from public.incoming_invoice_findings
   where incoming_invoice_id = inv and code = 'missing_service_date';
  if f_warn is null then raise exception 'FAIL 2b: die Warnung wurde nicht gespeichert'; end if;

  select count(*) into cnt from public.incoming_invoice_findings
   where id = f_warn and field_path = 'serviceDate' and legal_basis = '§ 14 Abs. 4 Nr. 6 UStG';
  if cnt <> 1 then raise exception 'FAIL 2c: Feld oder Rechtsgrundlage fehlen am Befund'; end if;

  -- Quittieren: wer und wann setzt die Datenbank, nicht der Aufrufer.
  update public.incoming_invoice_findings
     set acknowledged_at = timestamptz '2000-01-01', acknowledged_by = ub
   where id = f_warn;
  select acknowledged_by, acknowledged_at into v_ack_by, v_ack_at
    from public.incoming_invoice_findings where id = f_warn;
  if v_ack_by is distinct from ua then raise exception 'FAIL 2d: quittiert von % statt vom Nutzer', v_ack_by; end if;
  if v_ack_at < now() - interval '1 minute' then raise exception 'FAIL 2e: Quittungszeit vom Aufrufer uebernommen'; end if;

  -- Zweiter Lauf, gleiche Befunde: dieselbe Zeile, Quittung bleibt.
  perform public.apply_incoming_checks(inv, one_warning, null, tok);
  select count(*) into cnt from public.incoming_invoice_findings
   where id = f_warn and acknowledged_by = ua;
  if cnt <> 1 then raise exception 'FAIL 2f: der zweite Lauf hat die quittierte Warnung ersetzt'; end if;

  select count(*) into cnt from public.incoming_invoice_findings where incoming_invoice_id = inv;
  if cnt <> 2 then raise exception 'FAIL 2g: nach zwei Laeufen % Befunde statt 2', cnt; end if;

  -- ==========================================================================
  -- 3 — Status folgt den Befunden, auch zurueck
  -- ==========================================================================
  v_ret := public.apply_incoming_checks(inv, one_error, null, tok);
  if v_ret <> 'needs_review' then raise exception 'FAIL 3a: Fehlerbefund ergab %', v_ret; end if;

  select count(*) into cnt from public.incoming_invoice_findings where id = f_warn;
  if cnt <> 0 then raise exception 'FAIL 3b: die nicht mehr zutreffende Warnung blieb stehen'; end if;

  select count(*) into cnt from public.incoming_invoice_findings where id = f_val;
  if cnt <> 1 then raise exception 'FAIL 3c: der Lauf hat einen validation-Befund geloescht'; end if;

  -- Korrektur behebt den Fehler: zurueck nach `checked`.
  v_ret := public.apply_incoming_checks(inv, no_findings, null, tok);
  if v_ret <> 'checked' then raise exception 'FAIL 3d: nach der Korrektur %', v_ret; end if;

  -- Ein fremder Fehlerbefund (KoSIT) haelt den Beleg in needs_review.
  insert into public.incoming_invoice_findings
    (incoming_invoice_id, organization_id, finding_type, severity, code)
  values (inv, org_a, 'validation', 'error', 'kosit_br_co_15')
  returning id into f_err;
  v_ret := public.apply_incoming_checks(inv, no_findings, null, tok);
  if v_ret <> 'needs_review' then raise exception 'FAIL 3e: ein validation-Fehler ergab %', v_ret; end if;

  -- ==========================================================================
  -- 4 — Umgehungen ueber PostgREST
  -- ==========================================================================
  -- Fehlerbefund loeschen und dann freigeben — der kuerzeste Weg vorbei.
  blockiert := false;
  begin
    delete from public.incoming_invoice_findings where id = f_err;
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 4a: ein Nutzer konnte einen Fehlerbefund loeschen'; end if;

  blockiert := false;
  begin
    update public.incoming_invoice_findings set severity = 'info' where id = f_err;
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 4b: ein Fehlerbefund liess sich herabstufen'; end if;

  blockiert := false;
  begin
    update public.incoming_invoice_findings set acknowledged_at = now() where id = f_err;
  exception when check_violation then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 4c: ein Fehlerbefund liess sich quittieren'; end if;

  -- Als bereits freigegebener Beleg anlegen.
  blockiert := false;
  begin
    insert into public.incoming_invoices (organization_id, source, status)
    values (org_a, 'pdf_llm', 'approved');
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 4d: ein Beleg liess sich als approved anlegen'; end if;

  -- Ohne Lauf nach checked.
  insert into public.incoming_invoices (organization_id, source, status)
  values (org_a, 'pdf_llm', 'extracted')
  returning id into dup2;
  blockiert := false;
  begin
    update public.incoming_invoices set status = 'checked', checks_stale = false where id = dup2;
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 4e: checked liess sich ohne Prueflauf setzen'; end if;

  -- ==========================================================================
  -- 5 — Freigabe-Guard
  -- ==========================================================================
  blockiert := false;
  begin
    update public.incoming_invoices set status = 'approved' where id = inv;
  exception when insufficient_privilege then
    blockiert := true;
    get stacked diagnostics v_msg = message_text;
  end;
  if not blockiert then raise exception 'FAIL 5a: Freigabe mit offenem Fehler ging durch'; end if;
  if v_msg not like '%Fehlerbefunde%' then raise exception 'FAIL 5b: falscher Grund: %', v_msg; end if;

  -- Fehler behoben (KoSIT-Befund entfaellt durch Korrektur in Spec 18), jetzt
  -- eine nicht quittierte Warnung.
  reset role;
  delete from public.incoming_invoice_findings where id = f_err;
  set local role authenticated;
  v_ret := public.apply_incoming_checks(inv, one_warning, null, tok);

  blockiert := false;
  begin
    update public.incoming_invoices set status = 'approved' where id = inv;
  exception when insufficient_privilege then
    blockiert := true;
    get stacked diagnostics v_msg = message_text;
  end;
  if not blockiert then raise exception 'FAIL 5c: Freigabe mit offener Warnung ging durch'; end if;
  if v_msg not like '%quittierte Warnungen%' then raise exception 'FAIL 5d: falscher Grund: %', v_msg; end if;

  -- Quittieren kann nur ein Mensch.
  reset role;
  set local role service_role;
  perform set_config('request.jwt.claims', '{}', true);
  blockiert := false;
  begin
    update public.incoming_invoice_findings set acknowledged_at = now()
     where incoming_invoice_id = inv and code = 'missing_service_date';
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 5e: service_role konnte quittieren'; end if;
  reset role;
  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);
  set local role authenticated;

  update public.incoming_invoice_findings set acknowledged_at = now()
   where incoming_invoice_id = inv and code = 'missing_service_date';

  -- Die Gegenprobe: Jetzt ist der Weg frei — direkt aus `checked`.
  update public.incoming_invoices set status = 'approved' where id = inv;
  select status::text into v_status from public.incoming_invoices where id = inv;
  if v_status <> 'approved' then raise exception 'FAIL 5f: Freigabe endete auf %', v_status; end if;

  -- ==========================================================================
  -- 7 — Freigegeben ist eingefroren
  -- ==========================================================================
  -- (vor 6, weil `inv` jetzt freigegeben ist)
  blockiert := false;
  begin
    update public.incoming_invoices set document_grand_total = 1.00 where id = inv;
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 7a: ein freigegebener Beleg war editierbar'; end if;

  blockiert := false;
  begin
    insert into public.incoming_invoice_lines
      (incoming_invoice_id, organization_id, position, description)
    values (inv, org_a, 1, 'nachgeschoben');
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 7b: an einen freigegebenen Beleg liess sich eine Position haengen'; end if;

  blockiert := false;
  begin
    insert into public.incoming_invoice_findings
      (incoming_invoice_id, organization_id, finding_type, severity, code)
    values (inv, org_a, 'validation', 'error', 'nachgeschoben');
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 7c: an einen freigegebenen Beleg liess sich ein Befund haengen'; end if;

  blockiert := false;
  begin
    perform public.apply_incoming_checks(inv, no_findings, null, tok);
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 7d: ein freigegebener Beleg wurde neu geprueft'; end if;

  -- Exportieren bleibt moeglich (Spec 22).
  -- Seit Spec 22 setzt `exported` nur der Exportlauf (Marke `incoming.exporting`);
  -- der Test simuliert ihn, um den Zustand danach zu pruefen.
  perform set_config('incoming.exporting', inv::text, true);
  update public.incoming_invoices set status = 'exported', exported_at = now() where id = inv;

  -- ==========================================================================
  -- 6 — Eine Aenderung nach dem Lauf entwertet ihn
  -- ==========================================================================
  insert into public.incoming_invoices
    (organization_id, source, status, external_number, external_number_normalized,
     supplier_key, issue_date, document_grand_total)
  values
    (org_a, 'zugferd', 'extracted', 'RE-6', 'RE6', 'DE123456789', date '2026-09-02', 100.00)
  returning id into inv;

  -- Review Spec 25 M1: Review-Nachweis wie `save_incoming_review` (dessen
  -- echten Weg prueft Test 31); Thema hier ist die Pruefstufe.
  perform set_config('incoming.recording_review', inv::text, true);
  update public.incoming_invoices set reviewed_at = now() where id = inv;
  perform set_config('incoming.recording_review', '', true);
  perform public.apply_incoming_checks(inv, no_findings, null, tok);

  -- `checks_stale` laesst sich nicht von Hand zuruecksetzen.
  update public.incoming_invoices set document_grand_total = 99999.00 where id = inv;
  update public.incoming_invoices set checks_stale = false where id = inv;
  blockiert := false;
  begin
    update public.incoming_invoices set status = 'approved' where id = inv;
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 6a: Freigabe nach Aenderung am Betrag ging durch'; end if;

  -- Eine neue Position entwertet ebenso.
  perform public.apply_incoming_checks(inv, no_findings, null, tok);
  insert into public.incoming_invoice_lines
    (incoming_invoice_id, organization_id, position, description)
  values (inv, org_a, 1, 'nach der Pruefung ergaenzt');
  select count(*) into cnt from public.incoming_invoices where id = inv and checks_stale;
  if cnt <> 1 then raise exception 'FAIL 6b: eine neue Position liess das Pruefergebnis gelten'; end if;

  -- Neuer Lauf: wieder freigebbar.
  perform public.apply_incoming_checks(inv, no_findings, null, tok);
  update public.incoming_invoices set status = 'approved' where id = inv;

  -- ==========================================================================
  -- 8 — Fachlicher Duplikatriegel
  -- ==========================================================================
  insert into public.incoming_invoices
    (organization_id, source, status, external_number, external_number_normalized,
     supplier_key, issue_date, document_grand_total)
  values
    (org_a, 'xrechnung_cii', 'extracted', 'RE-2026-0815', 'RE20260815', 'DE999', date '2026-09-01', 50.00),
    (org_a, 'zugferd',       'extracted', 're 2026/0815', 'RE20260815', 'DE999', date '2026-09-01', 50.00),
    (org_a, 'pdf_llm',       'extracted', 'RE20260815',   'RE20260815', 'DE999', date '2026-09-01', 50.00);

  -- Beide extrahiert: Das zweite Exemplar darf existieren, sonst gaebe es
  -- keinen Beleg, an dem der Befund haengen koennte.
  select id into orig from public.incoming_invoices where external_number = 'RE-2026-0815';
  select id into dup  from public.incoming_invoices where external_number = 're 2026/0815';
  select id into dup2 from public.incoming_invoices where external_number = 'RE20260815' and source = 'pdf_llm';

  -- Review Spec 25 M1: Review-Nachweis wie `save_incoming_review` (dessen
  -- echten Weg prueft Test 31); Thema hier ist die Pruefstufe.
  perform set_config('incoming.recording_review', dup2::text, true);
  update public.incoming_invoices set reviewed_at = now() where id = dup2;
  perform set_config('incoming.recording_review', '', true);

  perform public.apply_incoming_checks(orig, no_findings, null, tok);

  -- Der verlorene Wettlauf: Der Lauf fuer `dup` hat seine Kandidaten gelesen,
  -- bevor `orig` geprueft war, und haelt sich fuer das Original. Die Datenbank
  -- faengt den Konflikt ab — kein Fehler, sondern ein markiertes Duplikat.
  v_ret := public.apply_incoming_checks(dup, no_findings, null, tok);
  if v_ret <> 'needs_review' then raise exception 'FAIL 8a: der Verlierer steht auf %', v_ret; end if;

  select duplicate_of_id into v_dup from public.incoming_invoices where id = dup;
  if v_dup is distinct from orig then raise exception 'FAIL 8b: duplicate_of_id ist % statt des Erstbelegs', v_dup; end if;

  select count(*) into cnt from public.incoming_invoice_findings
   where incoming_invoice_id = dup and code = 'duplicate_external_number'
     and severity = 'error' and related_incoming_invoice_id = orig;
  if cnt <> 1 then raise exception 'FAIL 8c: der Duplikatbefund fehlt'; end if;

  select count(*) into cnt from public.incoming_invoices
   where organization_id = org_a and supplier_key = 'DE999' and duplicate_of_id is null
     and status in ('checked', 'needs_review', 'approved', 'exported');
  if cnt <> 1 then raise exception 'FAIL 8d: % Originale statt 1', cnt; end if;

  -- Der regulaere Weg: Der Lauf kennt den Erstbeleg.
  v_ret := public.apply_incoming_checks(dup2,
    jsonb_build_array(jsonb_build_object('type','duplicate','severity','error',
      'code','duplicate_external_number','fieldPath','externalNumber',
      'legalBasis',null,'relatedInvoiceId',orig)),
    orig, tok);
  if v_ret <> 'needs_review' then raise exception 'FAIL 8e: das Duplikat steht auf %', v_ret; end if;

  -- Sich selbst zum Original erklaeren: am Index, nicht an der Disziplin.
  -- (Die Aenderung macht das Ergebnis ungueltig — der Status bleibt, der
  -- Index greift trotzdem, weil needs_review den Platz beansprucht.)
  blockiert := false;
  begin
    update public.incoming_invoices set duplicate_of_id = null where id = dup;
  exception when unique_violation then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 8f: zwei Originale liessen sich herstellen'; end if;

  -- Ein Duplikat wird nicht freigegeben, auch ohne offene Befunde.
  reset role;
  delete from public.incoming_invoice_findings where incoming_invoice_id = dup2;
  set local role authenticated;
  blockiert := false;
  begin
    update public.incoming_invoices set status = 'approved' where id = dup2;
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 8g: ein Duplikat liess sich freigeben'; end if;

  -- Duplikat ablehnen: Der Erstbeleg bleibt unveraendert.
  update public.incoming_invoices
     set status = 'rejected', rejection_reason = 'duplicate'
   where id = dup;
  select status::text into v_status from public.incoming_invoices where id = orig;
  if v_status <> 'checked' then raise exception 'FAIL 8h: der Erstbeleg steht nach Ablehnung des Duplikats auf %', v_status; end if;

  -- Erstbeleg ablehnen: Das verbleibende Duplikat rueckt NICHT nach, bekommt
  -- aber einen Hinweis.
  update public.incoming_invoices
     set status = 'rejected', rejection_reason = 'incorrect_content'
   where id = orig;

  select status::text, duplicate_of_id into v_status, v_dup from public.incoming_invoices where id = dup2;
  if v_status <> 'needs_review' or v_dup is distinct from orig then
    raise exception 'FAIL 8i: das Duplikat ist nachgerueckt (%, %)', v_status, v_dup;
  end if;

  select count(*) into cnt from public.incoming_invoice_findings
   where incoming_invoice_id = dup2 and code = 'duplicate_original_rejected'
     and severity = 'info' and related_incoming_invoice_id = orig;
  if cnt <> 1 then raise exception 'FAIL 8j: der Hinweis am Duplikat fehlt'; end if;

  -- Erneut geprueft, ohne Erstbeleg: Jetzt haelt es den Platz regulaer.
  v_ret := public.apply_incoming_checks(dup2, no_findings, null, tok);
  if v_ret <> 'checked' then raise exception 'FAIL 8k: nach erneuter Pruefung %', v_ret; end if;

  -- Die Grenze ist der Mandant: Dieselbe Nummer beim fremden Mandanten ist
  -- ein eigener Beleg.
  reset role;
  insert into public.incoming_invoices
    (organization_id, source, status, external_number, external_number_normalized, supplier_key)
  values (org_b, 'zugferd', 'extracted', 'RE-2026-0815', 'RE20260815', 'DE999')
  returning id into inv_b;
  perform set_config('request.jwt.claims', json_build_object('sub', ub)::text, true);
  set local role authenticated;
  v_ret := public.apply_incoming_checks(inv_b, no_findings, null, tok);
  if v_ret <> 'checked' then raise exception 'FAIL 8l: der fremde Mandant kollidiert (%)', v_ret; end if;

  -- ==========================================================================
  -- 9 — Ablehnung mit Grund
  -- ==========================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', ua)::text, true);

  insert into public.incoming_invoices (organization_id, source, status)
  values (org_a, 'pdf_llm', 'extracted')
  returning id into inv;

  blockiert := false;
  begin
    update public.incoming_invoices set status = 'rejected' where id = inv;
  exception when check_violation then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 9a: Ablehnung ohne Grund ging durch'; end if;

  blockiert := false;
  begin
    update public.incoming_invoices set status = 'rejected', rejection_reason = 'other' where id = inv;
  exception when check_violation then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 9b: "other" ohne Erlaeuterung ging durch'; end if;

  update public.incoming_invoices
     set status = 'rejected', rejection_reason = 'other', rejection_note = 'Leistung nie erbracht'
   where id = inv;

  select count(*) into cnt from public.incoming_invoices
   where id = inv and rejected_by = ua and rejected_at is not null;
  if cnt <> 1 then raise exception 'FAIL 9c: wer/wann der Ablehnung fehlt'; end if;

  blockiert := false;
  begin
    update public.incoming_invoices set rejection_reason = 'duplicate' where id = inv;
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 9d: der Ablehnungsgrund liess sich nachtraeglich aendern'; end if;

  -- ==========================================================================
  -- 10 — Mandantengrenze
  -- ==========================================================================
  perform set_config('request.jwt.claims', json_build_object('sub', ub)::text, true);

  -- Fremder Prueflauf — auch mit gueltigem Secret.
  blockiert := false;
  begin
    perform public.apply_incoming_checks(dup2, no_findings, null, tok);
  exception when insufficient_privilege then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 10a: fremder Mandant konnte einen Prueflauf ausloesen'; end if;

  -- Fremde Freigabe und fremde Quittung: unsichtbar, also 0 Zeilen.
  update public.incoming_invoices set status = 'approved' where id = dup2;
  get diagnostics nrows = row_count;
  if nrows <> 0 then raise exception 'FAIL 10b: fremder Mandant hat % Belege freigegeben', nrows; end if;

  update public.incoming_invoice_findings set acknowledged_at = now()
   where organization_id = org_a;
  get diagnostics nrows = row_count;
  if nrows <> 0 then raise exception 'FAIL 10c: fremder Mandant hat % Befunde quittiert', nrows; end if;

  select count(*) into cnt from public.incoming_invoice_findings where organization_id = org_a;
  if cnt <> 0 then raise exception 'FAIL 10d: fremder Mandant sieht % Befunde', cnt; end if;

  -- Ein Duplikatverweis ueber die Mandantengrenze scheitert am Fremdschluessel.
  blockiert := false;
  begin
    update public.incoming_invoices set duplicate_of_id = dup2 where id = inv_b;
  exception when foreign_key_violation then blockiert := true;
  end;
  if not blockiert then raise exception 'FAIL 10e: Duplikatverweis in einen fremden Mandanten ging durch'; end if;

  reset role;

  -- ==========================================================================
  -- 11 — Freigabe nur nach gelungener Formatpruefung (Review 04.10.2026, G1)
  -- ==========================================================================
  insert into public.incoming_invoices (organization_id, source, status, external_number, validated_at)
  values (org_a, 'xrechnung_ubl', 'extracted', 'G1-OHNE', null) returning id into g1_none;
  insert into public.incoming_invoices (organization_id, source, status, external_number)
  values (org_a, 'xrechnung_ubl', 'extracted', 'G1-UNAVAILABLE') returning id into g1_unavail;
  insert into public.incoming_invoices (organization_id, source, status, external_number, validated_at)
  values (org_a, 'pdf_llm', 'extracted', 'G1-PDF', null) returning id into g1_pdf;

  -- Review Spec 25 M1: Review-Nachweis wie `save_incoming_review` (dessen
  -- echten Weg prueft Test 31); Thema hier ist die Pruefstufe.
  perform set_config('incoming.recording_review', g1_pdf::text, true);
  update public.incoming_invoices set reviewed_at = now() where id = g1_pdf;
  perform set_config('incoming.recording_review', '', true);

  perform set_config('request.jwt.claims', json_build_object('sub', ua, 'role', 'authenticated')::text, true);
  set local role authenticated;

  -- (a) nie validiert
  perform public.apply_incoming_checks(g1_none, '[]', null, tok);
  blockiert := false;
  begin
    update public.incoming_invoices set status = 'approved' where id = g1_none;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 11a: Freigabe ohne Validierungslauf'; end if;

  -- (b) Pruefdienst nicht erreichbar, Warnung quittiert
  insert into public.incoming_invoice_findings (incoming_invoice_id, organization_id, finding_type, severity, code)
  values (g1_unavail, org_a, 'validation', 'warning', 'validator_unavailable');
  perform public.apply_incoming_checks(g1_unavail, '[]', null, tok);
  update public.incoming_invoice_findings set acknowledged_at = now()
   where incoming_invoice_id = g1_unavail and code = 'validator_unavailable';
  blockiert := false;
  begin
    update public.incoming_invoices set status = 'approved' where id = g1_unavail;
  exception when insufficient_privilege then blockiert := true; end;
  if not blockiert then raise exception 'FAIL 11b: Freigabe trotz nicht erreichbarem Pruefdienst'; end if;

  -- (c) PDF ohne XML (Spec 19): nichts, was KoSIT pruefen koennte — ausgenommen
  perform public.apply_incoming_checks(g1_pdf, '[]', null, tok);
  update public.incoming_invoices set status = 'approved' where id = g1_pdf;
  select count(*) into cnt from public.incoming_invoices where id = g1_pdf and status = 'approved';
  if cnt <> 1 then raise exception 'FAIL 11c: pdf_llm-Beleg nicht freigebbar'; end if;

  reset role;

  raise notice 'OK — alle DB-seitigen Pruefungen aus Spec 20 bestanden';
end $$;

select '20-incoming-checks: alle Pruefungen bestanden' as ergebnis;

rollback;
