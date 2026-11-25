-- Review Spec 25, M1 — Freigabe eines geschaetzten Belegs nur nach Review
-- (Bericht docs/security/security-review-2026-11-22-spec25.md)
--
-- Befund: Ordner-Belege aus der LLM-Extraktion (`pdf_llm`) liefen im Worker
-- direkt in die Pruefstufe und liessen sich ohne Review freigeben. Das Tor
-- „Mensch vergleicht mit dem Original" hing am Ablauf im Frontend (erst das
-- Speichern im Review stiess die Pruefstufe an), nicht an der Datenbank.
--
--   1  Spalten `reviewed_at`, `reviewed_by`: der Review-Nachweis.
--   2  `save_incoming_review` setzt ihn bei jedem Speichern, auch ohne
--      Aenderung („Daten pruefen und bestaetigen").
--   3  `guard_incoming_review_proof`: Nachweis setzt nur (2); Freigabe eines
--      `pdf_llm`-Belegs ohne Nachweis wird abgewiesen.
--   4  `guard_incoming_invoice`: Nachweis zaehlt zu den Protokollfeldern.
--   5  Bestand (Nutzerentscheidung 23.11.2026): per Upload erfasste
--      `pdf_llm`-Belege gelten als bestaetigt — sie kamen nur ueber das Review
--      in die Pruefstufe. Ordner-Belege muessen neu bestaetigt werden.
--   6  PII-Inventar.

-- ============================================================================
-- 1 — Spalten
-- ============================================================================
alter table public.incoming_invoices
  add column reviewed_at timestamptz,
  add column reviewed_by uuid;

comment on column public.incoming_invoices.reviewed_at is
  'Review Spec 25 M1: zuletzt im Review bestaetigt (save_incoming_review). Pflicht fuer die Freigabe eines pdf_llm-Belegs. Gesetzt nur von save_incoming_review.';
comment on column public.incoming_invoices.reviewed_by is
  'Review Spec 25 M1: Person, die zuletzt im Review bestaetigt hat. NULL bei nachgetragenem Bestand (vor dem 23.11.2026 per Upload erfasst).';

-- ============================================================================
-- 2 — save_incoming_review setzt den Nachweis
-- ============================================================================
create or replace function public.save_incoming_review(
  p_invoice_id uuid,
  p_invoice    jsonb,
  p_lines      jsonb,
  p_gate_token text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  -- Was der Nutzer korrigieren darf: der Beleginhalt. Nicht: Zustand,
  -- Herkunft, Hash, Lieferantenzuordnung, Bestellbezug, Pruef- und
  -- Exportfelder. Jeder andere Schluessel in `p_invoice` ist ein Fehler.
  v_editable constant text[] := array[
    'document_type', 'external_number', 'external_number_normalized',
    'issue_date', 'service_date', 'service_period_start', 'service_period_end',
    'buyer_reference', 'purchase_order_reference', 'currency',
    'document_line_total', 'document_tax_basis_total', 'document_tax_total',
    'document_grand_total', 'document_due_payable', 'tax_breakdown',
    'buyer_name', 'buyer_address_line1', 'buyer_address_line2', 'buyer_postal_code',
    'buyer_city', 'buyer_country_code', 'buyer_vat_id',
    'document_allowance_total', 'document_charge_total', 'document_prepaid_amount',
    'document_rounding_amount', 'document_allowance_charges',
    'supplier_name', 'supplier_address_line1', 'supplier_address_line2', 'supplier_postal_code',
    'supplier_city', 'supplier_country_code', 'supplier_vat_id', 'supplier_tax_number', 'supplier_iban'
  ];
  v_line_keys constant text[] := array[
    'position', 'article_number', 'order_line_reference', 'description', 'quantity', 'unit_code',
    'unit_price', 'price_base_quantity', 'allowance_total', 'charge_total',
    'tax_rate', 'tax_category', 'line_net'
  ];
  -- Was an einer Position kein Inhalt ist.
  v_line_meta constant text[] := array['id', 'incoming_invoice_id', 'organization_id', 'created_at', 'position'];
  v_old       public.incoming_invoices;
  v_new       public.incoming_invoices;
  v_old_lines jsonb;
  v_new_lines jsonb;
  v_fields    jsonb;
  v_lines     jsonb;
  v_edit      uuid;
begin
  perform private.assert_gate_token('incoming_checks', p_gate_token);

  select * into v_old
    from public.incoming_invoices
   where id = p_invoice_id
   for update;

  -- SECURITY DEFINER laeuft an der RLS vorbei: Mandant und Sperre explizit.
  -- Ohne Nutzer keine Korrektur — das Protokoll braucht eine Person.
  if v_old.id is null
     or auth.uid() is null
     or not private.is_member(v_old.organization_id)
     or private.account_locked() then
    raise exception 'save_incoming_review: Beleg nicht gefunden' using errcode = '42501';
  end if;
  if v_old.source <> 'pdf_llm' then
    raise exception 'save_incoming_review: nur aus PDF extrahierte Belege sind korrigierbar, nicht %', v_old.source
      using errcode = '42501';
  end if;
  if v_old.status not in ('extracted', 'checked', 'needs_review') then
    raise exception 'save_incoming_review: Beleg steht auf %, Korrektur nur vor der Freigabe', v_old.status
      using errcode = '42501';
  end if;

  if p_invoice is null or jsonb_typeof(p_invoice) <> 'object' then
    raise exception 'save_incoming_review: p_invoice muss ein Objekt sein' using errcode = '22023';
  end if;
  if exists (select 1 from jsonb_object_keys(p_invoice) k where k <> all (v_editable)) then
    raise exception 'save_incoming_review: p_invoice enthaelt nicht korrigierbare Felder' using errcode = '22023';
  end if;
  -- Die Normalisierung lebt im Code (`keys.ts`); beide kommen zusammen oder gar nicht.
  if (p_invoice ? 'external_number') <> (p_invoice ? 'external_number_normalized') then
    raise exception 'save_incoming_review: Rechnungsnummer nur zusammen mit ihrer Normalform' using errcode = '22023';
  end if;

  if p_lines is null or jsonb_typeof(p_lines) <> 'array' then
    raise exception 'save_incoming_review: p_lines muss ein Array sein' using errcode = '22023';
  end if;
  if exists (
       select 1 from jsonb_array_elements(p_lines) e
        where jsonb_typeof(e) <> 'object'
           or not (e ? 'position')
           or exists (select 1 from jsonb_object_keys(e) k where k <> all (v_line_keys))) then
    raise exception 'save_incoming_review: ungueltige Position in p_lines' using errcode = '22023';
  end if;
  -- Abgleich nach Positionsnummer: Sie muss eindeutig und gesetzt sein.
  if exists (
       select 1 from jsonb_array_elements(p_lines) e
        group by e -> 'position'
       having count(*) > 1 or (e -> 'position') = 'null'::jsonb) then
    raise exception 'save_incoming_review: Positionsnummern fehlen oder sind doppelt' using errcode = '22023';
  end if;

  -- Review Spec 25, M1: Wer hier speichert, hat die gelesenen Werte mit dem
  -- Original verglichen und bestaetigt — auch ohne Aenderung. Das ist der
  -- Nachweis, an den die Freigabe eines `pdf_llm`-Belegs gebunden ist. Die
  -- Marke ist transaktionslokal und nur hier gesetzt (Muster
  -- `incoming.applying_checks`).
  perform set_config('incoming.recording_review', p_invoice_id::text, true);
  update public.incoming_invoices
     set reviewed_at = now(), reviewed_by = auth.uid()
   where id = p_invoice_id;
  perform set_config('incoming.recording_review', '', true);

  select coalesce(jsonb_object_agg(l.position::text, to_jsonb(l) - v_line_meta), '{}')
    into v_old_lines
    from public.incoming_invoice_lines l
   where l.incoming_invoice_id = p_invoice_id;

  -- --- Kopf ----------------------------------------------------------------
  v_new := jsonb_populate_record(v_old, p_invoice);

  begin
    update public.incoming_invoices i
       set document_type              = v_new.document_type,
           external_number            = v_new.external_number,
           external_number_normalized = v_new.external_number_normalized,
           issue_date                 = v_new.issue_date,
           service_date               = v_new.service_date,
           service_period_start       = v_new.service_period_start,
           service_period_end         = v_new.service_period_end,
           buyer_reference            = v_new.buyer_reference,
           purchase_order_reference   = v_new.purchase_order_reference,
           currency                   = v_new.currency,
           document_line_total        = v_new.document_line_total,
           document_tax_basis_total   = v_new.document_tax_basis_total,
           document_tax_total         = v_new.document_tax_total,
           document_grand_total       = v_new.document_grand_total,
           document_due_payable       = v_new.document_due_payable,
           tax_breakdown              = v_new.tax_breakdown,
           buyer_name                 = v_new.buyer_name,
           buyer_address_line1        = v_new.buyer_address_line1,
           buyer_address_line2        = v_new.buyer_address_line2,
           buyer_postal_code          = v_new.buyer_postal_code,
           buyer_city                 = v_new.buyer_city,
           buyer_country_code         = v_new.buyer_country_code,
           buyer_vat_id               = v_new.buyer_vat_id,
           document_allowance_total   = v_new.document_allowance_total,
           document_charge_total      = v_new.document_charge_total,
           document_prepaid_amount    = v_new.document_prepaid_amount,
           document_rounding_amount   = v_new.document_rounding_amount,
           document_allowance_charges = v_new.document_allowance_charges,
           supplier_name              = v_new.supplier_name,
           supplier_address_line1     = v_new.supplier_address_line1,
           supplier_address_line2     = v_new.supplier_address_line2,
           supplier_postal_code       = v_new.supplier_postal_code,
           supplier_city              = v_new.supplier_city,
           supplier_country_code      = v_new.supplier_country_code,
           supplier_vat_id            = v_new.supplier_vat_id,
           supplier_tax_number        = v_new.supplier_tax_number,
           supplier_iban              = v_new.supplier_iban
     where i.id = p_invoice_id;
  exception when unique_violation then
    -- `incoming_invoices_business_key_uq`: Die korrigierte Nummer gibt es
    -- beim selben Lieferanten schon.
    raise exception 'save_incoming_review: diese Rechnungsnummer ist beim Lieferanten bereits erfasst'
      using errcode = '23505';
  end;

  -- --- Positionen, abgeglichen nach Positionsnummer --------------------------
  -- Kein Ersetzen: Eine unveraenderte Position behaelt ihre ID und damit ihre
  -- Zuordnung im Bestellabgleich (`incoming_invoice_po_matches`).
  delete from public.incoming_invoice_lines l
   where l.incoming_invoice_id = p_invoice_id
     and l.position not in (
       select n.position from jsonb_populate_recordset(null::public.incoming_invoice_lines, p_lines) n);

  update public.incoming_invoice_lines l
     set article_number       = n.article_number,
         order_line_reference = n.order_line_reference,
         description          = n.description,
         quantity             = n.quantity,
         unit_code            = n.unit_code,
         unit_price           = n.unit_price,
         price_base_quantity  = n.price_base_quantity,
         allowance_total      = n.allowance_total,
         charge_total         = n.charge_total,
         tax_rate             = n.tax_rate,
         tax_category         = n.tax_category,
         line_net             = n.line_net
    from jsonb_populate_recordset(null::public.incoming_invoice_lines, p_lines) n
   where l.incoming_invoice_id = p_invoice_id
     and l.position = n.position
     and (l.article_number, l.order_line_reference, l.description, l.quantity, l.unit_code,
          l.unit_price, l.price_base_quantity, l.allowance_total, l.charge_total,
          l.tax_rate, l.tax_category, l.line_net)
         is distinct from
         (n.article_number, n.order_line_reference, n.description, n.quantity, n.unit_code,
          n.unit_price, n.price_base_quantity, n.allowance_total, n.charge_total,
          n.tax_rate, n.tax_category, n.line_net);

  insert into public.incoming_invoice_lines
    (incoming_invoice_id, organization_id, position, article_number, order_line_reference,
     description, quantity, unit_code,
     unit_price, price_base_quantity, allowance_total, charge_total,
     tax_rate, tax_category, line_net)
  select p_invoice_id, v_old.organization_id, n.position, n.article_number, n.order_line_reference,
         n.description, n.quantity, n.unit_code,
         n.unit_price, n.price_base_quantity, n.allowance_total, n.charge_total,
         n.tax_rate, n.tax_category, n.line_net
    from jsonb_populate_recordset(null::public.incoming_invoice_lines, p_lines) n
   where not exists (
     select 1 from public.incoming_invoice_lines l
      where l.incoming_invoice_id = p_invoice_id and l.position = n.position);

  -- --- Unterschied, gelesen aus dem gespeicherten Stand ----------------------
  -- Nach dem Schreiben gelesen, nicht aus der Eingabe: So vergleicht das
  -- Protokoll Werte mit denselben Typen und Nachkommastellen.
  select * into v_new from public.incoming_invoices where id = p_invoice_id;

  select coalesce(jsonb_object_agg(k, jsonb_build_object('old', o.v, 'new', n.v)), '{}')
    into v_fields
    from unnest(v_editable) k
    cross join lateral (select to_jsonb(v_old) -> k as v) o
    cross join lateral (select to_jsonb(v_new) -> k as v) n
   where o.v is distinct from n.v;

  select coalesce(jsonb_object_agg(l.position::text, to_jsonb(l) - v_line_meta), '{}')
    into v_new_lines
    from public.incoming_invoice_lines l
   where l.incoming_invoice_id = p_invoice_id;

  select coalesce(jsonb_object_agg(p, jsonb_build_object('old', v_old_lines -> p, 'new', v_new_lines -> p)), '{}')
    into v_lines
    from (select jsonb_object_keys(v_old_lines) union select jsonb_object_keys(v_new_lines)) s(p)
   where (v_old_lines -> p) is distinct from (v_new_lines -> p);

  if v_fields = '{}' and v_lines = '{}' then
    return jsonb_build_object('changed', false);
  end if;

  insert into public.incoming_invoice_edits (organization_id, incoming_invoice_id, edited_by, changes)
  values (v_old.organization_id, p_invoice_id, auth.uid(),
          jsonb_build_object('fields', v_fields, 'lines', v_lines))
  returning id into v_edit;

  return jsonb_build_object('changed', true, 'editId', v_edit);
end;
$$;


-- ============================================================================
-- 3 — Nachweis schuetzen, Freigabe daran binden
-- ============================================================================
create or replace function private.guard_incoming_review_proof()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_recording boolean;
begin
  if tg_op = 'INSERT' then
    if new.reviewed_at is not null or new.reviewed_by is not null then
      raise exception 'Eingangsrechnung: reviewed_at setzt nur save_incoming_review'
        using errcode = '42501';
    end if;
    return new;
  end if;

  v_recording := current_setting('incoming.recording_review', true) is not distinct from new.id::text;

  if not v_recording and (
       new.reviewed_at is distinct from old.reviewed_at or
       new.reviewed_by is distinct from old.reviewed_by
     ) then
    raise exception 'Eingangsrechnung: reviewed_at setzt nur save_incoming_review'
      using errcode = '42501';
  end if;

  if new.status = 'approved' and old.status is distinct from 'approved'
     and new.source = 'pdf_llm' and new.reviewed_at is null then
    raise exception 'Freigabe abgewiesen: die vom Modell gelesenen Daten wurden im Review noch nicht bestaetigt'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

revoke execute on function private.guard_incoming_review_proof() from public, anon, authenticated;

create trigger incoming_invoices_review_proof
  before insert or update on public.incoming_invoices
  for each row execute function private.guard_incoming_review_proof();

-- ============================================================================
-- 4 — Nachweis ist Protokoll, nicht Inhalt
-- ============================================================================
create or replace function private.guard_incoming_invoice()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  -- Laeuft gerade `apply_incoming_checks` fuer genau diesen Beleg? Die Marke
  -- ist transaktionslokal und wird nur dort gesetzt. PostgREST bietet keinen
  -- Weg, sie von aussen zu setzen: eine Anfrage ist eine Transaktion, und
  -- `set_config` ist kein freigegebener Endpunkt.
  v_applying boolean;
  -- Spalten, die nicht zum Beleginhalt gehoeren: der Zustand und seine
  -- Protokollfelder. Alles andere ist Inhalt — auch eine kuenftige Spalte,
  -- ohne dass jemand daran denken muss (Muster `invoice_fingerprint`, Spec 07).
  v_meta constant text[] := array[
    'status', 'checks_stale', 'checked_at', 'exported_at',
    'rejection_reason', 'rejection_note', 'rejected_at', 'rejected_by',
    -- Review Spec 25, M1: Der Review-Nachweis ist Protokoll, kein Inhalt.
    -- Bestaetigen ohne Aenderung entwertet die Pruefung nicht.
    'reviewed_at', 'reviewed_by'
  ];
  v_changed boolean;
begin
  if tg_op = 'DELETE' then
    if old.status = 'exported' then
      raise exception 'GoBD: exportierte Eingangsrechnung % darf nicht geloescht werden', old.id
        using errcode = '42501';
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    -- Ein Beleg beginnt am Anfang der Kette. Ohne diese Zeile liesse sich eine
    -- Zeile direkt mit `status = 'approved'` anlegen — an jedem Guard vorbei.
    if new.status not in ('received', 'extracted') then
      raise exception 'Eingangsrechnung: ein neuer Beleg beginnt bei received oder extracted, nicht bei %', new.status
        using errcode = '42501';
    end if;
    new.checks_stale := true;
    new.checked_at := null;
    return new;
  end if;

  if old.organization_id <> new.organization_id then
    raise exception 'Eingangsrechnung: organization_id ist unveraenderbar'
      using errcode = '42501';
  end if;

  if old.status = 'exported' then
    raise exception 'GoBD: exportierte Eingangsrechnung % ist unveraenderbar', old.id
      using errcode = '42501';
  end if;

  v_applying := current_setting('incoming.applying_checks', true) is not distinct from new.id::text;
  v_changed := (to_jsonb(new) - v_meta) is distinct from (to_jsonb(old) - v_meta);

  -- Freigegeben heisst: so, wie er geprueft und quittiert wurde. Erlaubt
  -- bleiben nur Zustandswechsel (exportieren, ablehnen).
  if old.status = 'approved' and v_changed then
    raise exception 'Eingangsrechnung % ist freigegeben und nicht mehr aenderbar', old.id
      using errcode = '42501';
  end if;

  -- Der Grund einer Ablehnung ist Teil der Aufzeichnung.
  if old.status = 'rejected' and (
       new.rejection_reason is distinct from old.rejection_reason or
       new.rejection_note   is distinct from old.rejection_note or
       new.rejected_at      is distinct from old.rejected_at or
       new.rejected_by      is distinct from old.rejected_by
     ) then
    raise exception 'Eingangsrechnung: die Ablehnung ist unveraenderbar'
      using errcode = '42501';
  end if;

  -- Das Pruefergebnis setzt nur der Prueflauf. Jeder andere darf es nur
  -- entwerten — eine Aenderung am Inhalt tut das von selbst.
  if not v_applying then
    new.checks_stale := old.checks_stale or new.checks_stale or v_changed;
    new.checked_at := old.checked_at;
  end if;

  if old.status = new.status then
    return new;
  end if;

  if new.status = 'rejected' then
    if old.status = 'rejected' then
      return new;
    end if;
    new.rejected_at := now();
    new.rejected_by := auth.uid();
    return new;
  end if;

  if (old.status, new.status) not in (
    ('received',     'extracted'),
    ('extracted',    'checked'),
    ('extracted',    'needs_review'),
    ('checked',      'needs_review'),
    ('needs_review', 'checked'),
    ('checked',      'approved'),
    ('needs_review', 'approved'),
    ('approved',     'exported')
  ) then
    raise exception 'Eingangsrechnung: unzulaessiger Statusuebergang % -> %', old.status, new.status
      using errcode = '42501';
  end if;

  if new.status in ('checked', 'needs_review') and not v_applying then
    raise exception 'Eingangsrechnung: % setzt nur der Prueflauf (apply_incoming_checks)', new.status
      using errcode = '42501';
  end if;

  if new.status = 'approved' then
    if new.checks_stale then
      raise exception 'Freigabe abgewiesen: der Beleg wurde nach der letzten Pruefung geaendert'
        using errcode = '42501';
    end if;

    if new.duplicate_of_id is not null then
      raise exception 'Freigabe abgewiesen: der Beleg ist ein Duplikat'
        using errcode = '42501';
    end if;

    if exists (
      select 1 from public.incoming_invoice_findings f
       where f.incoming_invoice_id = new.id and f.severity = 'error'
    ) then
      raise exception 'Freigabe abgewiesen: es gibt offene Fehlerbefunde'
        using errcode = '42501';
    end if;

    if exists (
      select 1 from public.incoming_invoice_findings f
       where f.incoming_invoice_id = new.id
         and f.severity = 'warning'
         and f.acknowledged_at is null
    ) then
      raise exception 'Freigabe abgewiesen: es gibt nicht quittierte Warnungen'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;


-- ============================================================================
-- 5 — Bestand: per Upload erfasste pdf_llm-Belege gelten als bestaetigt
-- ============================================================================
-- Nur Belege, die schon in der Pruefstufe oder danach stehen; `extracted`
-- wurde nie bestaetigt. Die Waechter sind fuer diesen einen Nachtrag aus:
-- exportierte Belege sind sonst unveraenderbar, und den Nachweis setzt sonst
-- nur save_incoming_review. Geaendert wird ausschliesslich der Nachweis.
alter table public.incoming_invoices disable trigger incoming_invoices_guard;
alter table public.incoming_invoices disable trigger incoming_invoices_review_proof;

update public.incoming_invoices i
   set reviewed_at = coalesce(i.validated_at, i.created_at)
 where i.source = 'pdf_llm'
   and i.status in ('checked', 'needs_review', 'approved', 'exported')
   and exists (
     select 1 from public.import_jobs j
      where j.incoming_invoice_id = i.id
        and j.organization_id = i.organization_id
        and j.origin = 'upload');

alter table public.incoming_invoices enable trigger incoming_invoices_review_proof;
alter table public.incoming_invoices enable trigger incoming_invoices_guard;

-- ============================================================================
-- 6 — PII-Inventar
-- ============================================================================
insert into private.pii_inventory (table_schema, table_name, column_name, classification, basis) values
('public','incoming_invoices','reviewed_at','keine pii','Zeitpunkt der Bestaetigung im Review.'),
('public','incoming_invoices','reviewed_by','aufbewahren','Nutzerkennung der bestaetigenden Person; pseudonym. GoBD-Nachvollziehbarkeit der Erfassung.');
