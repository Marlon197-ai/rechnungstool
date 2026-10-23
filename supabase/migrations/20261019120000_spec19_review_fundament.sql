-- Spec 19 / E7 — Fundament fuer Extraktion und Review der Eingangsseite
--
--   1  `source_snapshot` und `field_confidence` am Beleg. Beide schreibt
--      `persist_incoming_invoice` beim Anlegen, danach sind sie
--      unveraenderbar (Muster N1, `guard_incoming_invoice_provenance`).
--      Der Schnappschuss haelt fest, was beim Einlesen ankam — jede spaetere
--      Korrektur bleibt dagegen nachvollziehbar (Spec 19, Akzeptanzkriterium
--      Persistenz). Altbestand: kein Nachtragen. Der heutige Stand der Zeile
--      ist nicht, was beim Einlesen ankam; ihn als Schnappschuss einzutragen,
--      haette genau das verwischt, was die Spalte festhalten soll.
--   2  `persist_incoming_invoice` schreibt beides. Die Signatur bleibt: Der
--      Schnappschuss entsteht aus `p_supplier`, `p_invoice` und `p_lines`,
--      die Bewertung kommt als Schluessel `field_confidence` in `p_invoice`.
--   3  `incoming_invoice_edits`: Protokoll jeder Korrektur im Review (wer,
--      wann, alt/neu je Feld und je Position). Nur fortschreibbar. Faellt ein
--      Beleg vor der ersten Pruefung weg (Spec 17, S3), geht sein Protokoll
--      mit — sonst nichts.
--   4  `save_incoming_review`: einziger Weg, den Inhalt eines Belegs nach dem
--      Einlesen zu aendern. Nur der Serverpfad (Gate `incoming_checks`, der
--      Inhalt ist dort zod-validiert), nur ein angemeldetes Mitglied, nur
--      vor der Freigabe und nur fuer `pdf_llm`: Bei XRechnung und ZUGFeRD ist
--      die XML das Original, ein Bearbeiten widersprache dem Abgleich
--      Datei ↔ Datenbank (Review Spec 18, D1b). `checks_stale` setzt der
--      Guard aus Spec 20 von selbst, sobald sich Inhalt aendert.
--
-- Bewusst nicht aenderbar: `supplier_key`/`supplier_id` (Zuordnung zum
-- Stammsatz und Grundlage der Duplikatpruefung) — offen fuer Spec 19 Teil 2.

-- ============================================================================
-- 1 — Spalten
-- ============================================================================
-- `case` statt `and` wie bei N2: `jsonb_typeof` zuerst, sonst wirft die Laenge.
alter table public.incoming_invoices
  add column source_snapshot jsonb,
  add column field_confidence jsonb,
  add constraint incoming_invoices_source_snapshot_limits check (
    source_snapshot is null or case
      when jsonb_typeof(source_snapshot) = 'object'
        then source_snapshot ?& array['supplier', 'invoice', 'lines']
         and octet_length(source_snapshot::text) <= 1048576
      else false
    end
  ),
  add constraint incoming_invoices_field_confidence_limits check (
    field_confidence is null or case
      when jsonb_typeof(field_confidence) = 'object'
        then octet_length(field_confidence::text) <= 1048576
      else false
    end
  );

comment on column public.incoming_invoices.source_snapshot is
  'Spec 19: Was beim Einlesen ankam (supplier, invoice, lines), geschrieben von persist_incoming_invoice. Unveraenderbar; Grundlage des Unterschieds im Review.';
comment on column public.incoming_invoices.field_confidence is
  'Spec 19 / guidelines 016: Feldpfad -> Bewertung (level, reasons, alternative) aus der Extraktion. Unveraenderbar wie der Schnappschuss.';

-- ============================================================================
-- 1b — unveraenderbar nach dem Anlegen
-- ============================================================================
-- Unveraendert aus 20261005120000 bis auf die beiden Spalten.
create or replace function private.guard_incoming_invoice_provenance()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    -- Ein mitgegebener Wert wird nicht abgewiesen, sondern ersetzt: Der
    -- Eingangszeitpunkt ist der Zeitpunkt, zu dem der Beleg hier ankommt.
    new.received_at := now();
    new.created_at  := now();
    return new;
  end if;

  if new.received_at is distinct from old.received_at
     or new.created_at is distinct from old.created_at
     or new.file_sha256 is distinct from old.file_sha256 then
    raise exception 'Eingangszeitpunkt, Anlagezeitpunkt und Datei-Hash eines Belegs sind unveraenderbar'
      using errcode = '42501';
  end if;

  if new.source_snapshot is distinct from old.source_snapshot
     or new.field_confidence is distinct from old.field_confidence then
    raise exception 'Schnappschuss und Bewertung der Extraktion sind unveraenderbar'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

-- ============================================================================
-- 2 — Einlesen schreibt Schnappschuss und Bewertung
-- ============================================================================
-- Unveraendert aus 20261005090000 bis auf `source_snapshot`/`field_confidence`.
create or replace function public.persist_incoming_invoice(
  p_job_id      uuid,
  p_file_sha256 text,
  p_supplier    jsonb,
  p_invoice     jsonb,
  p_lines       jsonb,
  p_gate_token  text
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job      public.import_jobs;
  v_supplier uuid;
  v_invoice  uuid;
  v_key      text := p_supplier ->> 'supplier_key';
begin
  -- Review Spec 18, D2: Nur der Serverpfad speichert — er hat die Datei
  -- gelesen, deren Inhalt hier ankommt. Direkt ueber PostgREST liess sich
  -- sonst beliebiger Inhalt zu einem eigenen Job ablegen.
  perform private.assert_gate_token('incoming_checks', p_gate_token);

  select * into v_job
    from public.import_jobs
   where id = p_job_id
   for update;

  -- SECURITY DEFINER laeuft an der RLS vorbei: Mandant und Sperre explizit.
  if v_job.id is null
     or (auth.uid() is not null
         and (not private.is_member(v_job.organization_id) or private.account_locked())) then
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
  -- Der Server bildet den Hash an den gespeicherten Bytes; er muss dem
  -- entsprechen, der beim Upload am Inhalt gebildet wurde. Ein frei gewaehlter
  -- Hash (Duplikatpruefung umgehen, fremden Hash vorbelegen) faellt hier.
  if v_job.file_sha256 is distinct from p_file_sha256 then
    raise exception 'persist_incoming_invoice: Datei weicht vom Upload ab' using errcode = '42501';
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
       supplier_name, supplier_address_line1, supplier_address_line2, supplier_postal_code,
       supplier_city, supplier_country_code, supplier_vat_id, supplier_tax_number, supplier_iban,
       file_sha256, profile_id, source_snapshot, field_confidence)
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
           r.supplier_name, r.supplier_address_line1, r.supplier_address_line2, r.supplier_postal_code,
           r.supplier_city, r.supplier_country_code, r.supplier_vat_id, r.supplier_tax_number, r.supplier_iban,
           p_file_sha256, r.profile_id,
           jsonb_build_object(
             'supplier', p_supplier,
             'invoice',  p_invoice - 'field_confidence',
             'lines',    p_lines),
           r.field_confidence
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
    (incoming_invoice_id, organization_id, position, article_number, order_line_reference,
     description, quantity, unit_code,
     unit_price, price_base_quantity, allowance_total, charge_total,
     tax_rate, tax_category, line_net)
  select v_invoice, v_job.organization_id, l.position, l.article_number, l.order_line_reference,
         l.description, l.quantity, l.unit_code,
         l.unit_price, l.price_base_quantity, l.allowance_total, l.charge_total,
         l.tax_rate, l.tax_category, l.line_net
    from jsonb_populate_recordset(null::public.incoming_invoice_lines, p_lines) l;

  -- Review Spec 22 (L1): Die Verknuepfung Job ↔ Beleg setzt nur diese
  -- Funktion, einmal, unter der Marke `incoming.linking_job`.
  perform set_config('incoming.linking_job', p_job_id::text, true);
  update public.import_jobs
     set status              = 'extracted',
         incoming_invoice_id = v_invoice,
         error_text          = null,
         error_code          = null
   where id = p_job_id;
  perform set_config('incoming.linking_job', '', true);

  return jsonb_build_object('status', 'created', 'invoiceId', v_invoice);
end;
$$;

-- ============================================================================
-- 3 — Protokoll der Korrekturen
-- ============================================================================
-- `changes`: {"fields": {spalte: {"old": …, "new": …}},
--             "lines":  {position: {"old": {…}|null, "new": {…}|null}}}
create table public.incoming_invoice_edits (
  id                  uuid primary key default gen_random_uuid(),
  organization_id     uuid not null,
  incoming_invoice_id uuid not null,
  edited_at           timestamptz not null default now(),
  edited_by           uuid not null,
  changes jsonb not null check (
    case
      when jsonb_typeof(changes) = 'object'
        then changes ?& array['fields', 'lines']
         and octet_length(changes::text) <= 2097152
      else false
    end
  ),
  -- Cascade nur fuer den Beleg, der vor der ersten Pruefung verworfen wird
  -- (`guard_incoming_invoice_delete` laesst keinen anderen gehen).
  foreign key (incoming_invoice_id, organization_id)
    references public.incoming_invoices (id, organization_id) on delete cascade
);

create index incoming_invoice_edits_invoice_idx
  on public.incoming_invoice_edits (incoming_invoice_id, edited_at);

comment on table public.incoming_invoice_edits is
  'Spec 19: Korrekturen im Review, je Speichern eine Zeile. Nur fortschreibbar; geschrieben ausschliesslich von save_incoming_review.';

create or replace function private.enforce_incoming_invoice_edits_append_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- Der Cascade eines zugelassenen Verwerfens: Der Beleg ist in dieser
  -- Transaktion bereits weg.
  if tg_op = 'DELETE' and not exists (
       select 1 from public.incoming_invoices i where i.id = old.incoming_invoice_id) then
    return old;
  end if;
  raise exception 'Das Korrekturprotokoll ist nur fortschreibbar' using errcode = '42501';
end;
$$;

revoke execute on function private.enforce_incoming_invoice_edits_append_only()
  from public, anon, authenticated;

create trigger incoming_invoice_edits_append_only
  before update or delete on public.incoming_invoice_edits
  for each row execute function private.enforce_incoming_invoice_edits_append_only();

create trigger incoming_invoice_edits_no_truncate
  before truncate on public.incoming_invoice_edits
  for each statement execute function private.forbid_truncate();

-- RLS und Rechte: lesen fuer Mitglieder; geschrieben wird nur ueber die RPC.
-- Erst alles entziehen (20261006120000: Standardrechte weichen ab).
alter table public.incoming_invoice_edits enable row level security;

create policy incoming_invoice_edits_select on public.incoming_invoice_edits
  for select using (private.is_member(organization_id));

revoke all on public.incoming_invoice_edits from anon, authenticated;
grant select on public.incoming_invoice_edits to authenticated;
grant select, insert, update, delete, truncate on public.incoming_invoice_edits to service_role;

-- ============================================================================
-- 4 — Speichern im Review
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

revoke execute on function public.save_incoming_review(uuid, jsonb, jsonb, text) from public, anon;
grant execute on function public.save_incoming_review(uuid, jsonb, jsonb, text) to authenticated;

-- ============================================================================
-- 5 — PII-Inventar
-- ============================================================================
insert into private.pii_inventory (table_schema, table_name, column_name, classification, basis) values
('public','incoming_invoices','source_snapshot','aufbewahren','Beleginhalt, wie er beim Einlesen ankam (Aussteller, Empfaenger, Positionen); Nachvollziehbarkeit jeder Korrektur, GoBD.'),
('public','incoming_invoices','field_confidence','aufbewahren','Bewertung der Extraktion je Feld; das Feld alternative kann Dokumentinhalt tragen. Teil der Aufzeichnung zur Erfassung, GoBD.'),
('public','incoming_invoice_edits','id','keine pii','Technischer Schluessel.'),
('public','incoming_invoice_edits','organization_id','keine pii','Technischer Schluessel.'),
('public','incoming_invoice_edits','incoming_invoice_id','aufbewahren','Zuordnung zum aufbewahrten Beleg, GoBD-Nachvollziehbarkeit der Korrektur.'),
('public','incoming_invoice_edits','edited_at','keine pii','Zeitpunkt der Korrektur.'),
('public','incoming_invoice_edits','edited_by','aufbewahren','Nutzerkennung der korrigierenden Person; pseudonym. GoBD-Nachvollziehbarkeit.'),
('public','incoming_invoice_edits','changes','aufbewahren','Alte und neue Werte des Belegs (auch Namen, Anschriften, IBAN); Protokoll der Korrektur, GoBD.');
