-- Spec 18 — Eingang: Upload, Persistenz und KoSIT-Befunde (DB-Anteil)
--
-- Vier Dinge, die nur die Datenbank zusichern kann:
--
--   1  Quelldateien der Import-Pipeline duerfen ueberhaupt hochgeladen werden —
--      und nur an den Pfad, den der eigene, noch dateilose Job vorsieht.
--   2  Der Upload-Job kennt Hash und Fehlercode der Datei.
--   3  Ein Eingangsbeleg entsteht atomar: Lieferant, Kopf, Positionen und die
--      Verknuepfung am Job in einer Transaktion — idempotent je Job.
--   4  KoSIT-Befunde (`validation`) werden ersetzt, nicht angehaengt, und nur
--      aus dem Serverpfad (Gate-Token) — sonst koennte ein Nutzer per PostgREST
--      seine Validierungsfehler loeschen und den Beleg freigeben.

-- ============================================================================
-- 1 — Storage: Quelldateien der Import-Pipeline
-- ============================================================================
-- Seit dem Review 04.08.2026 (Spec 07, S2) laesst `invoice_artifacts_insert`
-- nur noch `{org}/{invoice}/(zugferd.pdf|xrechnung.xml)` zu. Die Quelldateien
-- aus Spec 10 liegen aber unter `{org}/imports/{job}/quelle.*` — drei
-- Ordnerebenen, ein anderer Dateiname. Eine eigene Policy dafuer hat es nie
-- gegeben: Jeder Upload ueber die Nutzersitzung scheiterte an der RLS
-- (Review 02.10.2026, Befund 1, lokal reproduziert). Die Haertung von damals
-- war richtig, sie hat nur einen zweiten legitimen Pfad mitgeschlossen.
--
-- Die neue Policy ist genauso eng wie die fuer Artefakte: genau drei Ebenen,
-- zweite Ebene `imports`, ein Job des eigenen Mandanten, der **noch keine**
-- Quelldatei hat, und ein Dateiname, der zu seinem Dateityp passt. Damit kann
-- niemand eine Quelldatei nachtraeglich unterschieben — weder an einen fremden
-- noch an einen eigenen, schon belegten Job. Ein UPDATE oder DELETE gibt es
-- weiterhin nicht.
create or replace function private.is_import_source_path(
  p_org     text,
  p_segment text,
  p_job     text,
  p_file    text
)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_org uuid;
  v_job uuid;
begin
  if p_org is null or p_job is null or p_segment is distinct from 'imports' then
    return false;
  end if;

  begin
    v_org := p_org::uuid;
    v_job := p_job::uuid;
  exception when invalid_text_representation then
    return false;
  end;

  if not private.is_member(v_org) or private.account_locked() then
    return false;
  end if;

  return exists (
    select 1
      from public.import_jobs j
     where j.id = v_job
       and j.organization_id = v_org
       and j.source_path is null
       and p_file = case j.file_type::text
                      when 'pdf'      then 'quelle.pdf'
                      when 'markdown' then 'quelle.md'
                      when 'xml'      then 'quelle.xml'
                    end
  );
end;
$$;

revoke execute on function private.is_import_source_path(text, text, text, text) from public;
grant  execute on function private.is_import_source_path(text, text, text, text) to authenticated, service_role;

comment on function private.is_import_source_path(text, text, text, text) is
  'Spec 18 (Review 02.10.2026, Befund 1): Darf an diesen Pfad eine Quelldatei? Nur {org}/imports/{job}/quelle.<typ> fuer einen eigenen Job ohne source_path.';

drop policy if exists invoice_import_sources_insert on storage.objects;
create policy invoice_import_sources_insert
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'invoices'
    and array_length(storage.foldername(name), 1) = 3
    and private.is_import_source_path(
          (storage.foldername(name))[1],
          (storage.foldername(name))[2],
          (storage.foldername(name))[3],
          storage.filename(name)
        )
  );

-- ============================================================================
-- 2 — Upload-Job: Hash und Fehlercode
-- ============================================================================
-- `file_sha256` am Job, weil der Beleg erst eine Stufe spaeter entsteht: Zwei
-- Uploads derselben Datei kurz hintereinander faenden sonst beide noch keinen
-- Beleg mit diesem Hash und legten zwei Jobs an. Der Index schliesst genau das
-- — gescheiterte Jobs zaehlen nicht, sonst liesse sich eine Datei nach einem
-- behobenen Fehler nie wieder hochladen.
--
-- `error_code` ist der maschinenlesbare Grund (`no_embedded_xml`,
-- `xml_malformed`, …). Er traegt nie Dokumentinhalt (CHECK wie beim Befund),
-- `error_text` bleibt die Meldung fuer den Nutzer.
alter table public.import_jobs
  add column file_sha256 text check (file_sha256 ~ '^[0-9a-f]{64}$'),
  add column error_code  text check (error_code ~ '^[a-z][a-z0-9_]{0,63}$');

create unique index import_jobs_incoming_sha256_uq
  on public.import_jobs (organization_id, file_sha256)
  where kind = 'incoming_invoice'
    and file_sha256 is not null
    and status <> 'failed';

-- Das gelesene ZUGFeRD-/XRechnung-Profil (`GuidelineSpecifiedDocumentContextParameter`
-- bzw. `cbc:CustomizationID`), unveraendert gespeichert (format-research §7.1).
alter table public.incoming_invoices
  add column profile_id text check (char_length(profile_id) <= 200);

-- Wann KoSIT den Beleg zuletzt geprueft hat (oder es versucht hat — dann steht
-- `validator_unavailable` daneben). `null` heisst: noch nie. Die Stufe
-- entscheidet daran, ob die Validierung noch aussteht. Gesetzt wird die Spalte
-- von `apply_incoming_validation`; sie ist Information, keine Freigabe-
-- voraussetzung — die haengt an den Befunden selbst (Spec 20).
alter table public.incoming_invoices
  add column validated_at timestamptz;

-- ============================================================================
-- 3 — Persistenz: ein Beleg pro Job, atomar und idempotent
-- ============================================================================
-- SECURITY INVOKER: Die RLS entscheidet ueber jeden Schreibzugriff, genau wie
-- bei einem direkten PostgREST-Aufruf. Die Funktion fasst nur zusammen, was
-- sonst vier getrennte Requests waeren — und ein Abbruch dazwischen hinterliesse
-- einen Kopf ohne Positionen.
--
-- Rueckgabe statt Ausnahme fuer den Duplikatfall: „diese Datei gibt es schon"
-- ist ein Ergebnis mit Verweis, kein Fehler.
create or replace function public.persist_incoming_invoice(
  p_job_id      uuid,
  p_file_sha256 text,
  p_supplier    jsonb,
  p_invoice     jsonb,
  p_lines       jsonb
)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_job      public.import_jobs;
  v_supplier uuid;
  v_invoice  uuid;
  v_key      text := p_supplier ->> 'supplier_key';
begin
  select * into v_job
    from public.import_jobs
   where id = p_job_id
   for update;

  if v_job.id is null then
    raise exception 'persist_incoming_invoice: Job nicht gefunden' using errcode = '42501';
  end if;
  if v_job.kind <> 'incoming_invoice' then
    raise exception 'persist_incoming_invoice: kein Eingangs-Job' using errcode = '42501';
  end if;

  -- Idempotenz: Der zweite Aufruf derselben Stufe liefert denselben Beleg.
  if v_job.incoming_invoice_id is not null then
    return jsonb_build_object('status', 'created', 'invoiceId', v_job.incoming_invoice_id);
  end if;

  if v_job.status <> 'parsing' then
    raise exception 'persist_incoming_invoice: Job steht auf %, erwartet parsing', v_job.status
      using errcode = '42501';
  end if;
  if p_file_sha256 is null or p_file_sha256 !~ '^[0-9a-f]{64}$' then
    raise exception 'persist_incoming_invoice: Hash fehlt oder ist ungueltig' using errcode = '22023';
  end if;
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' then
    raise exception 'persist_incoming_invoice: p_lines muss ein Array sein' using errcode = '22023';
  end if;

  select i.id into v_invoice
    from public.incoming_invoices i
   where i.organization_id = v_job.organization_id
     and i.file_sha256 = p_file_sha256;

  if v_invoice is not null then
    return jsonb_build_object('status', 'duplicate', 'invoiceId', v_invoice);
  end if;

  -- Lieferant: anlegen oder wiederverwenden. Ein vorhandener Stammsatz wird
  -- nicht ueberschrieben — eine geaenderte Anschrift auf einem neuen Beleg ist
  -- kein Grund, die Angaben frueherer Belege still mitzuaendern.
  insert into public.suppliers
    (organization_id, supplier_key, name, address_line1, address_line2, postal_code,
     city, country_code, vat_id, tax_number, iban)
  select v_job.organization_id, v_key, s.name, s.address_line1, s.address_line2,
         s.postal_code, s.city, s.country_code, s.vat_id, s.tax_number, s.iban
    from jsonb_populate_record(null::public.suppliers, p_supplier) s
  on conflict (organization_id, supplier_key) do nothing
  returning id into v_supplier;

  if v_supplier is null then
    select id into v_supplier
      from public.suppliers
     where organization_id = v_job.organization_id
       and supplier_key = v_key;
  end if;

  begin
    insert into public.incoming_invoices
      (organization_id, supplier_id, status, source, document_type,
       external_number, external_number_normalized, supplier_key,
       issue_date, service_date, service_period_start, service_period_end,
       buyer_reference, purchase_order_reference, currency,
       document_line_total, document_tax_basis_total, document_tax_total,
       document_grand_total, document_due_payable, tax_breakdown,
       buyer_name, buyer_address_line1, buyer_address_line2, buyer_postal_code,
       buyer_city, buyer_country_code, buyer_vat_id,
       document_allowance_total, document_charge_total, document_prepaid_amount,
       document_rounding_amount, document_allowance_charges,
       file_sha256, profile_id)
    select v_job.organization_id, v_supplier, 'extracted', r.source, r.document_type,
           r.external_number, r.external_number_normalized, v_key,
           r.issue_date, r.service_date, r.service_period_start, r.service_period_end,
           r.buyer_reference, r.purchase_order_reference, r.currency,
           r.document_line_total, r.document_tax_basis_total, r.document_tax_total,
           r.document_grand_total, r.document_due_payable, r.tax_breakdown,
           r.buyer_name, r.buyer_address_line1, r.buyer_address_line2, r.buyer_postal_code,
           r.buyer_city, r.buyer_country_code, r.buyer_vat_id,
           r.document_allowance_total, r.document_charge_total, r.document_prepaid_amount,
           r.document_rounding_amount, r.document_allowance_charges,
           p_file_sha256, r.profile_id
      from jsonb_populate_record(null::public.incoming_invoices, p_invoice) r
    returning id into v_invoice;
  exception when unique_violation then
    -- Zwei gleichzeitige Stufen mit derselben Datei: der Verlierer verweist.
    select i.id into v_invoice
      from public.incoming_invoices i
     where i.organization_id = v_job.organization_id
       and i.file_sha256 = p_file_sha256;
    if v_invoice is null then
      raise;
    end if;
    return jsonb_build_object('status', 'duplicate', 'invoiceId', v_invoice);
  end;

  insert into public.incoming_invoice_lines
    (incoming_invoice_id, organization_id, position, description, quantity, unit_code,
     unit_price, price_base_quantity, allowance_total, charge_total,
     tax_rate, tax_category, line_net)
  select v_invoice, v_job.organization_id, l.position, l.description, l.quantity, l.unit_code,
         l.unit_price, l.price_base_quantity, l.allowance_total, l.charge_total,
         l.tax_rate, l.tax_category, l.line_net
    from jsonb_populate_recordset(null::public.incoming_invoice_lines, p_lines) l;

  update public.import_jobs
     set status              = 'extracted',
         incoming_invoice_id = v_invoice,
         error_text          = null,
         error_code          = null
   where id = p_job_id;

  return jsonb_build_object('status', 'created', 'invoiceId', v_invoice);
end;
$$;

comment on function public.persist_incoming_invoice(uuid, text, jsonb, jsonb, jsonb) is
  'Spec 18: legt Lieferant (falls neu), Eingangsbeleg und Positionen atomar an und verknuepft den Job. Idempotent je Job; liefert bei gleicher Datei den vorhandenen Beleg (status=duplicate).';

revoke execute on function public.persist_incoming_invoice(uuid, text, jsonb, jsonb, jsonb) from public, anon;
grant  execute on function public.persist_incoming_invoice(uuid, text, jsonb, jsonb, jsonb) to authenticated;

-- ============================================================================
-- 4 — KoSIT-Befunde: ersetzen, nur aus dem Serverpfad
-- ============================================================================
-- Spec 20 hat `delete` auf `incoming_invoice_findings` fuer `authenticated`
-- entzogen — zu Recht: Sonst liesse sich ein Fehlerbefund vor der Freigabe
-- einfach wegloeschen. Damit braucht auch das Ersetzen der KoSIT-Befunde
-- einen Weg, der nicht ueber die Nutzersitzung allein laeuft. Dasselbe
-- Gate-Secret wie `apply_incoming_checks` (`incoming_checks`): Beides sind
-- Pruefergebnisse des Servers, und ein zweites Geheimnis waere nur ein
-- zweiter Ort, an dem die Konfiguration auseinanderlaufen kann.
--
-- Der Status wird hier **nicht** gesetzt. Ihn leitet `apply_incoming_checks`
-- aus allen Befunden ab, und der Serverpfad ruft es direkt danach auf. Faellt
-- dieser zweite Schritt aus, haelt der Freigabe-Guard trotzdem: Er liest die
-- Befunde selbst, nicht den Status.
create or replace function public.apply_incoming_validation(
  p_invoice_id uuid,
  p_findings   jsonb,
  p_gate_token text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_invoice public.incoming_invoices;
begin
  perform private.assert_gate_token('incoming_checks', p_gate_token);

  select * into v_invoice
    from public.incoming_invoices
   where id = p_invoice_id
   for update;

  if v_invoice.id is null
     or (auth.uid() is not null and not private.is_member(v_invoice.organization_id)) then
    raise exception 'apply_incoming_validation: Beleg nicht gefunden' using errcode = '42501';
  end if;

  if v_invoice.status not in ('extracted', 'checked', 'needs_review') then
    raise exception 'apply_incoming_validation: ein Beleg im Status % wird nicht validiert', v_invoice.status
      using errcode = '42501';
  end if;

  if p_findings is null or jsonb_typeof(p_findings) <> 'array' then
    raise exception 'apply_incoming_validation: p_findings muss ein Array sein' using errcode = '22023';
  end if;
  if jsonb_array_length(p_findings) > 500 then
    raise exception 'apply_incoming_validation: zu viele Befunde' using errcode = '22023';
  end if;
  if exists (
    select 1 from jsonb_to_recordset(p_findings) as f(type text)
     where f.type is distinct from 'validation'
  ) then
    raise exception 'apply_incoming_validation: unzulaessige Befundart' using errcode = '22023';
  end if;

  delete from public.incoming_invoice_findings x
   where x.incoming_invoice_id = p_invoice_id
     and x.finding_type = 'validation'
     and not exists (
       select 1
         from jsonb_to_recordset(p_findings) as f(
                type text, severity text, code text, "fieldPath" text, "legalBasis" text)
        where f.severity = x.severity::text
          and f.code = x.code
          and f."fieldPath" is not distinct from x.field_path
          and f."legalBasis" is not distinct from x.legal_basis
     );

  insert into public.incoming_invoice_findings
    (incoming_invoice_id, organization_id, finding_type, severity, code, field_path, legal_basis)
  select p_invoice_id, v_invoice.organization_id, 'validation',
         f.severity::public.incoming_finding_severity, f.code, f."fieldPath", f."legalBasis"
    from jsonb_to_recordset(p_findings) as f(
           type text, severity text, code text, "fieldPath" text, "legalBasis" text)
  on conflict do nothing;

  -- Der Vermerk ist ein Pruefergebnis wie `checked_at`: Er laeuft unter
  -- derselben Kennung wie der Prueflauf aus Spec 20, damit der Guard ihn nicht
  -- als inhaltliche Aenderung liest und den Beleg als „veraltet geprueft"
  -- markiert.
  perform set_config('incoming.applying_checks', p_invoice_id::text, true);
  update public.incoming_invoices
     set validated_at = now()
   where id = p_invoice_id;
  perform set_config('incoming.applying_checks', '', true);
end;
$$;

comment on function public.apply_incoming_validation(uuid, jsonb, text) is
  'Spec 18: ersetzt die KoSIT-Befunde (validation) eines Eingangsbelegs idempotent. Nur mit Gate-Secret (incoming_checks); den Status setzt danach apply_incoming_checks.';

revoke execute on function public.apply_incoming_validation(uuid, jsonb, text) from public, anon;
grant  execute on function public.apply_incoming_validation(uuid, jsonb, text) to authenticated, service_role;

-- ============================================================================
-- 5 — PII-Inventar
-- ============================================================================
insert into private.pii_inventory (table_schema, table_name, column_name, classification, basis) values
('public','import_jobs','file_sha256','hart loeschen','Fingerabdruck der hochgeladenen Datei; teilt das Schicksal des Jobs. Am aufbewahrten Beleg steht derselbe Wert in incoming_invoices.file_sha256.'),
('public','import_jobs','error_code','keine pii','Maschinenlesbarer Fehlerbezeichner; der CHECK haelt Dokumentinhalt heraus.'),
('public','incoming_invoices','profile_id','aufbewahren','Profilkennung des Belegs (ZUGFeRD-/XRechnung-URN), Bestandteil der aufbewahrten Aufzeichnung.'),
('public','incoming_invoices','validated_at','aufbewahren','Zeitpunkt der KoSIT-Pruefung, GoBD-Nachvollziehbarkeit der Verarbeitung.');
