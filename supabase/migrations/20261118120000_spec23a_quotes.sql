-- Spec 23 A — Angebote: Datenmodell und Übernahme in die Rechnung
--
-- Angebote sind ein eigenes Modell (guidelines 035, gleiche Logik wie 027):
-- `quotes`, `quote_items`, `quote_counters`. Nichts davon beruehrt den
-- Nummernkreis, das Finalize-Gate oder den Umsatz der Rechnungen.
--
-- Die Uebernahme ist ein Insert: Eine Rechnung, die mit `quote_id` angelegt
-- wird, sperrt im Trigger das Angebot, vergibt — falls noch leer — die
-- Nummer `AN-JJJJ-NNNN` und setzt `invoiced`. Scheitert das, scheitert die
-- Rechnung mit (guidelines 035 P. 3). Ein partieller Unique-Index verhindert
-- eine zweite Rechnung zum selben Angebot.
--
-- Rueckfall: Wird der verknuepfte Entwurf geloescht oder die Rechnung
-- storniert, steht das Angebot wieder auf `draft`; die Nummer bleibt.
--
-- Status und Nummer aendern ausschliesslich die Trigger dieser Migration.
-- Sie setzen dafuer die Sitzungsmarke `quote.transition` (transaktionslokal)
-- auf die Angebots-ID; ohne sie weist `enforce_quote_immutability` jede
-- Aenderung an Status, Nummer und Vergabezeitpunkt ab.
--
-- Rechte: Seit Review M2 entstehen Rechte nur durch ausdrueckliches `grant`.

-- ===========================================================================
-- 1 — Tabellen
-- ===========================================================================
create table public.quotes (
  id                   uuid primary key default gen_random_uuid(),
  organization_id      uuid not null references public.organizations(id) on delete restrict,
  -- Alle Werte schon jetzt, damit 23 B keine Migration bestehender Zeilen
  -- braucht. In 23 A benutzt: draft, invoiced.
  status               text not null default 'draft'
                       check (status in ('draft', 'sent', 'accepted', 'declined', 'invoiced')),
  number               text,
  numbered_at          timestamptz,
  issue_date           date not null default current_date,
  valid_until          date not null,
  currency             char(3) not null default 'EUR' check (currency = 'EUR'),
  buyer_reference      text,
  buyer_name           text,
  buyer_address_line1  text,
  buyer_address_line2  text,
  buyer_postal_code    text,
  buyer_city           text,
  buyer_country_code   char(2) not null default 'DE' check (buyer_country_code ~ '^[A-Z]{2}$'),
  buyer_vat_id         text,
  buyer_email          text,
  intro                text,
  notes                text,
  is_small_business    boolean not null default false,
  small_business_note  text,
  total_net            numeric(14,2) not null default 0,
  total_tax            numeric(14,2) not null default 0,
  total_gross          numeric(14,2) not null default 0,
  tax_breakdown        jsonb not null default '[]'::jsonb
                       check (jsonb_typeof(tax_breakdown) = 'array'),
  supersedes_quote_id  uuid,
  created_at           timestamptz not null default now(),

  constraint quotes_org_id_uq unique (organization_id, id),
  constraint quotes_number_uq unique (organization_id, number),
  constraint quotes_number_pair check ((number is null) = (numbered_at is null)),
  constraint quotes_number_format check (number is null or number ~ '^AN-[0-9]{4}-[0-9]{4,}$'),
  constraint quotes_issue_date_range check (issue_date >= date '2000-01-01' and issue_date < date '2100-01-01'),
  constraint quotes_valid_until_after_issue check (valid_until >= issue_date and valid_until < date '2100-01-01'),
  constraint quotes_supersedes_same_tenant
    foreign key (organization_id, supersedes_quote_id)
    references public.quotes (organization_id, id),
  constraint quotes_text_lengths check (
        coalesce(char_length(buyer_name), 0)          <= 200
    and coalesce(char_length(buyer_address_line1), 0) <= 200
    and coalesce(char_length(buyer_address_line2), 0) <= 200
    and coalesce(char_length(buyer_postal_code), 0)   <= 20
    and coalesce(char_length(buyer_city), 0)          <= 100
    and coalesce(char_length(buyer_vat_id), 0)        <= 30
    and coalesce(char_length(buyer_email), 0)         <= 254
    and coalesce(char_length(buyer_reference), 0)     <= 200
    and coalesce(char_length(intro), 0)               <= 5000
    and coalesce(char_length(notes), 0)               <= 5000
    and coalesce(char_length(small_business_note), 0) <= 5000
  )
);
comment on table public.quotes is
  'Spec 23 A: Angebote, eigenes Modell (guidelines 035). Bearbeitbar nur im Status draft; Status und Nummer setzen die Trigger.';

create index quotes_org_created_idx on public.quotes (organization_id, created_at desc);

create table public.quote_items (
  id            uuid primary key default gen_random_uuid(),
  quote_id      uuid not null references public.quotes(id) on delete cascade,
  position      integer not null,
  description   text not null,
  quantity      numeric(14,4) not null,
  unit_price    numeric(14,4) not null,
  tax_rate      numeric(5,2) not null,
  tax_category  text not null default 'S',
  unit_code     text not null default 'C62',
  line_net      numeric(14,2) not null default 0,
  created_at    timestamptz not null default now(),

  constraint quote_items_tax_category_valid check (tax_category in ('S','Z','E','AE','K','G','L','M')),
  constraint quote_items_unit_code_format check (unit_code ~ '^[A-Z0-9]{1,3}$'),
  constraint quote_items_unit_price_not_negative check (unit_price >= 0),
  constraint quote_items_unit_price_range check (unit_price <= 9999999999.99),
  constraint quote_items_tax_rate_range check (tax_rate >= 0 and tax_rate <= 100),
  constraint quote_items_quantity_range check (abs(quantity) <= 1000000),
  constraint quote_items_line_net_derived check (line_net = round(quantity * unit_price, 2)),
  constraint quote_items_description_length check (char_length(description) between 1 and 1000)
);
create index quote_items_quote_idx on public.quote_items (quote_id, position);

create table public.quote_counters (
  organization_id uuid not null references public.organizations(id) on delete restrict,
  year            integer not null,
  last_value      bigint not null default 0,
  primary key (organization_id, year)
);
comment on table public.quote_counters is
  'Spec 23 A: Zaehler der Angebotsnummern AN-JJJJ-NNNN je Mandant und Jahr. Nur ueber Trigger beschrieben.';

-- ===========================================================================
-- 2 — Verknuepfung Rechnung → Angebot
-- ===========================================================================
alter table public.invoices
  add column quote_id uuid,
  add constraint invoices_quote_same_tenant
    foreign key (organization_id, quote_id)
    references public.quotes (organization_id, id),
  -- Eine Stornorechnung entsteht aus der Rechnung, nicht aus dem Angebot.
  add constraint invoices_quote_only_on_invoice
    check (quote_id is null or document_type = 380);

-- Eine Rechnung je Angebot (Nutzerentscheidung 15.11.2026). Stornierte
-- zaehlen nicht — nach einem Storno darf das Angebot neu uebernommen werden.
create unique index invoices_one_per_quote
  on public.invoices (quote_id)
  where quote_id is not null and status <> 'cancelled';

-- ===========================================================================
-- 3 — Unveraenderbarkeit
-- ===========================================================================
create function private.enforce_quote_immutability()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_transition boolean;
begin
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then
      raise exception 'Angebot %: nur Entwuerfe duerfen geloescht werden', old.id
        using errcode = '42501';
    end if;
    -- Eine vergebene Nummer kann beim Kunden liegen. Der Loeschlauf (Spec 14)
    -- darf trotzdem raeumen; er laeuft als interner Aufrufer.
    if old.number is not null and not private.is_internal_caller() then
      raise exception 'Angebot %: ein nummeriertes Angebot ist nicht loeschbar', old.id
        using errcode = '42501';
    end if;
    return old;
  end if;

  v_transition := current_setting('quote.transition', true) is not distinct from new.id::text;

  if new.id is distinct from old.id
     or new.organization_id is distinct from old.organization_id
     or new.created_at is distinct from old.created_at then
    raise exception 'Angebot: id, organization_id und created_at sind nicht aenderbar'
      using errcode = '42501';
  end if;

  if (new.status, new.number, new.numbered_at)
     is distinct from (old.status, old.number, old.numbered_at)
     and not v_transition then
    raise exception 'Angebot: Status und Nummer setzt nur die Uebernahme in die Rechnung'
      using errcode = '42501';
  end if;

  -- Eine einmal vergebene Nummer bleibt (guidelines 035 P. 4).
  if old.number is not null and new.number is distinct from old.number then
    raise exception 'Angebot: eine vergebene Nummer ist unveraenderbar'
      using errcode = '42501';
  end if;

  if old.status <> 'draft'
     and (to_jsonb(new) - 'status' - 'number' - 'numbered_at')
         is distinct from
         (to_jsonb(old) - 'status' - 'number' - 'numbered_at') then
    raise exception 'Angebot %: nur Entwuerfe sind bearbeitbar', old.id
      using errcode = '42501';
  end if;

  return new;
end;
$$;

create trigger trg_quotes_immutable
  before update or delete on public.quotes
  for each row execute function private.enforce_quote_immutability();

create trigger quotes_no_truncate
  before truncate on public.quotes
  for each statement execute function private.forbid_truncate();

create function private.enforce_quote_item_immutability()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  s text;
begin
  -- Ist das Angebot im Cascade schon weg, ist s NULL — das bleibt erlaubt.
  if tg_op in ('UPDATE', 'DELETE') then
    select q.status into s from public.quotes q where q.id = old.quote_id;
    if s is not null and s <> 'draft' then
      raise exception 'Positionen des Angebots % sind nur im Entwurf aenderbar', old.quote_id
        using errcode = '42501';
    end if;
  end if;

  if tg_op in ('INSERT', 'UPDATE') then
    select q.status into s from public.quotes q where q.id = new.quote_id;
    if s is not null and s <> 'draft' then
      raise exception 'An das Angebot % kann nur im Entwurf angehaengt werden', new.quote_id
        using errcode = '42501';
    end if;
  end if;

  return coalesce(new, old);
end;
$$;

create trigger trg_quote_items_immutable
  before insert or update or delete on public.quote_items
  for each row execute function private.enforce_quote_item_immutability();

create trigger quote_items_no_truncate
  before truncate on public.quote_items
  for each statement execute function private.forbid_truncate();

create trigger quote_counters_no_truncate
  before truncate on public.quote_counters
  for each statement execute function private.forbid_truncate();

-- ===========================================================================
-- 4 — Uebernahme und Rueckfall (Trigger auf invoices)
-- ===========================================================================
create function private.link_quote_on_invoice_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_quote  public.quotes;
  v_year   int;
  v_n      bigint;
  v_number text;
begin
  if new.quote_id is null then
    return new;
  end if;

  -- Zeilensperre: Zwei gleichzeitige Uebernahmen warten aufeinander; die
  -- zweite sieht danach `invoiced` und scheitert.
  select * into v_quote
    from public.quotes q
   where q.id = new.quote_id
     and q.organization_id = new.organization_id
   for update;

  if not found then
    raise exception 'Angebot nicht gefunden' using errcode = '23503';
  end if;

  -- 23 B erweitert das um sent/accepted.
  if v_quote.status <> 'draft' then
    raise exception 'Angebot % ist bereits in eine Rechnung uebernommen', v_quote.id
      using errcode = '23505';
  end if;

  perform set_config('quote.transition', v_quote.id::text, true);

  if v_quote.number is null then
    v_year := extract(year from v_quote.issue_date)::int;

    insert into public.quote_counters (organization_id, year, last_value)
    values (v_quote.organization_id, v_year, 1)
    on conflict (organization_id, year)
    do update set last_value = public.quote_counters.last_value + 1
    returning last_value into v_n;

    v_number := 'AN-' || v_year::text || '-' || lpad(v_n::text, 4, '0');

    update public.quotes
       set status      = 'invoiced',
           number      = v_number,
           numbered_at = now()
     where id = v_quote.id;
  else
    v_number := v_quote.number;
    update public.quotes set status = 'invoiced' where id = v_quote.id;
  end if;

  perform set_config('quote.transition', '', true);

  -- Verweis in BT-22 (guidelines 035 P. 6). Hier und nicht im Formular, weil
  -- die Nummer erst in diesem Moment feststeht.
  new.notes := 'Bezug: Angebot ' || v_number || ' vom '
               || to_char(v_quote.issue_date, 'DD.MM.YYYY')
               || coalesce(E'\n\n' || nullif(btrim(new.notes), ''), '');
  return new;
end;
$$;

-- BEFORE, damit der Verweis in derselben Zeile landet. Scheitert der Insert
-- danach (Constraint, RLS), rollt die Anweisung die Nummernvergabe mit zurueck.
create trigger trg_invoices_link_quote
  before insert on public.invoices
  for each row execute function private.link_quote_on_invoice_insert();

-- Die Verknuepfung entsteht nur beim Anlegen (guidelines 035 P. 3).
create function private.guard_invoice_quote_link()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.quote_id is distinct from old.quote_id then
    raise exception 'Rechnung: der Angebotsbezug ist unveraenderbar' using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger trg_invoices_quote_link_fixed
  before update of quote_id on public.invoices
  for each row execute function private.guard_invoice_quote_link();

create function private.release_quote_from_invoice()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_quote_id uuid := old.quote_id;
begin
  if v_quote_id is null then
    return null;
  end if;

  if tg_op = 'UPDATE' and not (old.status <> 'cancelled' and new.status = 'cancelled') then
    return null;
  end if;

  -- Gibt es noch eine aktive Rechnung zum Angebot, bleibt es `invoiced`.
  if exists (select 1 from public.invoices i
              where i.quote_id = v_quote_id and i.status <> 'cancelled'
                and i.id <> old.id) then
    return null;
  end if;

  perform set_config('quote.transition', v_quote_id::text, true);
  update public.quotes set status = 'draft'
   where id = v_quote_id and status = 'invoiced';
  perform set_config('quote.transition', '', true);
  return null;
end;
$$;

create trigger trg_invoices_release_quote_delete
  after delete on public.invoices
  for each row execute function private.release_quote_from_invoice();

create trigger trg_invoices_release_quote_cancel
  after update of status on public.invoices
  for each row execute function private.release_quote_from_invoice();

-- ===========================================================================
-- 5 — Entwurf speichern in einer Transaktion (Vorbild Review B5)
-- ===========================================================================
create function public.replace_quote_items(p_quote_id uuid, p_items jsonb)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_count int;
begin
  if p_items is null or jsonb_typeof(p_items) <> 'array' then
    raise exception 'p_items muss ein JSON-Array sein' using errcode = '22023';
  end if;

  delete from public.quote_items where quote_id = p_quote_id;

  insert into public.quote_items (
    quote_id, position, description, quantity, unit_price,
    tax_rate, tax_category, unit_code, line_net
  )
  select p_quote_id, item.position, item.description, item.quantity, item.unit_price,
         item.tax_rate, item.tax_category, item.unit_code, item.line_net
    from jsonb_to_recordset(p_items) as item(
           position     int,
           description  text,
           quantity     numeric,
           unit_price   numeric,
           tax_rate     numeric,
           tax_category text,
           unit_code    text,
           line_net     numeric
         );

  get diagnostics v_count = row_count;
  return v_count;
end;
$$;
comment on function public.replace_quote_items(uuid, jsonb) is
  'Spec 23 A: Positionen eines Angebotsentwurfs ersetzen. SECURITY INVOKER — RLS und Trigger greifen.';

create function public.update_quote_draft(
  p_quote_id        uuid,
  p_organization_id uuid,
  p_head            jsonb,
  p_items           jsonb
)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  r public.quotes;
begin
  if p_head is null or jsonb_typeof(p_head) <> 'object' then
    raise exception 'update_quote_draft: p_head muss ein JSON-Objekt sein' using errcode = '22023';
  end if;

  r := jsonb_populate_record(null::public.quotes, p_head);

  update public.quotes q
     set issue_date          = r.issue_date,
         valid_until         = r.valid_until,
         currency            = r.currency,
         buyer_reference     = r.buyer_reference,
         buyer_name          = r.buyer_name,
         buyer_address_line1 = r.buyer_address_line1,
         buyer_address_line2 = r.buyer_address_line2,
         buyer_postal_code   = r.buyer_postal_code,
         buyer_city          = r.buyer_city,
         buyer_country_code  = r.buyer_country_code,
         buyer_vat_id        = r.buyer_vat_id,
         buyer_email         = r.buyer_email,
         intro               = r.intro,
         notes               = r.notes,
         is_small_business   = r.is_small_business,
         small_business_note = r.small_business_note,
         total_net           = r.total_net,
         total_tax           = r.total_tax,
         total_gross         = r.total_gross,
         tax_breakdown       = r.tax_breakdown
   where q.id = p_quote_id
     and q.organization_id = p_organization_id
     and q.status = 'draft';

  if not found then
    return false;
  end if;

  perform public.replace_quote_items(p_quote_id, p_items);
  return true;
end;
$$;
comment on function public.update_quote_draft(uuid, uuid, jsonb, jsonb) is
  'Spec 23 A: Kopf und Positionen eines Angebotsentwurfs in einer Transaktion. SECURITY INVOKER. false = kein Entwurf dieses Mandanten.';

-- ===========================================================================
-- 6 — RLS
-- ===========================================================================
alter table public.quotes         enable row level security;
alter table public.quote_items    enable row level security;
alter table public.quote_counters enable row level security;

create policy quote_select on public.quotes
  for select to authenticated
  using (private.is_member(organization_id));

create policy quote_insert on public.quotes
  for insert to authenticated
  with check (private.is_member(organization_id) and status = 'draft'
              and number is null and not private.account_locked());

create policy quote_update on public.quotes
  for update to authenticated
  using (private.is_member(organization_id) and status = 'draft')
  with check (private.is_member(organization_id) and status = 'draft'
              and not private.account_locked());

create policy quote_delete on public.quotes
  for delete to authenticated
  using (private.is_member(organization_id) and status = 'draft'
         and number is null and not private.account_locked());

create policy quote_items_select on public.quote_items
  for select to authenticated
  using (exists (select 1 from public.quotes q
                  where q.id = quote_items.quote_id and private.is_member(q.organization_id)));

create policy quote_items_insert on public.quote_items
  for insert to authenticated
  with check (exists (select 1 from public.quotes q
                       where q.id = quote_items.quote_id and private.is_member(q.organization_id))
              and not private.account_locked());

create policy quote_items_update on public.quote_items
  for update to authenticated
  using (exists (select 1 from public.quotes q
                  where q.id = quote_items.quote_id and private.is_member(q.organization_id)))
  with check (exists (select 1 from public.quotes q
                       where q.id = quote_items.quote_id and private.is_member(q.organization_id))
              and not private.account_locked());

create policy quote_items_delete on public.quote_items
  for delete to authenticated
  using (exists (select 1 from public.quotes q
                  where q.id = quote_items.quote_id and private.is_member(q.organization_id))
         and not private.account_locked());

-- quote_counters: keine Policy — nur der Definer-Trigger schreibt.

-- ===========================================================================
-- 7 — Rechte (Review M2: nur ausdruecklich)
-- ===========================================================================
grant select, insert, update, delete on public.quotes      to authenticated;
grant select, insert, update, delete on public.quote_items to authenticated;
grant all on public.quotes, public.quote_items, public.quote_counters to service_role;

revoke all on function private.enforce_quote_immutability()       from public, anon, authenticated;
revoke all on function private.enforce_quote_item_immutability()  from public, anon, authenticated;
revoke all on function private.link_quote_on_invoice_insert()     from public, anon, authenticated;
revoke all on function private.guard_invoice_quote_link()         from public, anon, authenticated;
revoke all on function private.release_quote_from_invoice()       from public, anon, authenticated;

revoke execute on function public.replace_quote_items(uuid, jsonb)             from public, anon;
grant  execute on function public.replace_quote_items(uuid, jsonb)             to authenticated;
revoke execute on function public.update_quote_draft(uuid, uuid, jsonb, jsonb) from public, anon;
grant  execute on function public.update_quote_draft(uuid, uuid, jsonb, jsonb) to authenticated;

-- ===========================================================================
-- 8 — PII-Inventar (Spec 14)
-- ===========================================================================
-- Angebote mit festgeschriebener Rechnung sind deren Grundlage und bleiben
-- (Handelsbrief, §257 Abs. 1 Nr. 2/3 HGB); alle anderen loescht der Lauf
-- (Schritt B3a). Wie bei `invoices` steht deshalb jede Spalte auf
-- `aufbewahren`, die Ausnahme regelt der Lauf.
insert into private.pii_inventory (table_schema, table_name, column_name, classification, basis) values
  ('public', 'invoices', 'quote_id', 'aufbewahren', 'Verweis auf das zugrunde liegende Angebot, Bestandteil des Belegs.'),
  ('public', 'quote_counters', 'last_value', 'aufbewahren', 'Nachweis der vergebenen Angebotsnummern.'),
  ('public', 'quote_counters', 'organization_id', 'aufbewahren', 'Nachweis der vergebenen Angebotsnummern.'),
  ('public', 'quote_counters', 'year', 'aufbewahren', 'Nachweis der vergebenen Angebotsnummern.'),
  ('public', 'quote_items', 'created_at', 'aufbewahren', 'Entstehungszeitpunkt der Position.'),
  ('public', 'quote_items', 'description', 'aufbewahren', 'Leistungsbeschreibung des Angebots.'),
  ('public', 'quote_items', 'id', 'aufbewahren', 'Positionen sind Bestandteil des Angebots.'),
  ('public', 'quote_items', 'line_net', 'aufbewahren', 'Positionsbetrag.'),
  ('public', 'quote_items', 'position', 'aufbewahren', 'Bestandteil des Angebots.'),
  ('public', 'quote_items', 'quantity', 'aufbewahren', 'Menge.'),
  ('public', 'quote_items', 'quote_id', 'aufbewahren', 'Zuordnung zum Angebot.'),
  ('public', 'quote_items', 'tax_category', 'aufbewahren', 'Steuerkategorie.'),
  ('public', 'quote_items', 'tax_rate', 'aufbewahren', 'Steuersatz.'),
  ('public', 'quote_items', 'unit_code', 'aufbewahren', 'Einheit.'),
  ('public', 'quote_items', 'unit_price', 'aufbewahren', 'Einzelpreis.'),
  ('public', 'quotes', 'buyer_address_line1', 'aufbewahren', 'Anschrift des Empfaengers, Handelsbrief.'),
  ('public', 'quotes', 'buyer_address_line2', 'aufbewahren', 'Anschrift des Empfaengers, Handelsbrief.'),
  ('public', 'quotes', 'buyer_city', 'aufbewahren', 'Anschrift des Empfaengers, Handelsbrief.'),
  ('public', 'quotes', 'buyer_country_code', 'aufbewahren', 'Anschrift des Empfaengers, Handelsbrief.'),
  ('public', 'quotes', 'buyer_email', 'aufbewahren', 'Zustelladresse, Handelsbrief.'),
  ('public', 'quotes', 'buyer_name', 'aufbewahren', 'Empfaenger des Angebots, Handelsbrief (§257 HGB) — PII eines Dritten.'),
  ('public', 'quotes', 'buyer_postal_code', 'aufbewahren', 'Anschrift des Empfaengers, Handelsbrief.'),
  ('public', 'quotes', 'buyer_reference', 'aufbewahren', 'Leitweg-ID oder Referenz des Empfaengers, Handelsbrief.'),
  ('public', 'quotes', 'buyer_vat_id', 'aufbewahren', 'USt-IdNr. des Empfaengers, Handelsbrief.'),
  ('public', 'quotes', 'created_at', 'aufbewahren', 'Entstehungszeitpunkt.'),
  ('public', 'quotes', 'currency', 'aufbewahren', 'Waehrung.'),
  ('public', 'quotes', 'id', 'aufbewahren', 'Technischer Schluessel; Anker der Rechnung (invoices.quote_id).'),
  ('public', 'quotes', 'intro', 'aufbewahren', 'Einleitungstext des Angebots, Handelsbrief.'),
  ('public', 'quotes', 'is_small_business', 'aufbewahren', 'Steuerlicher Status des Angebots.'),
  ('public', 'quotes', 'issue_date', 'aufbewahren', 'Angebotsdatum.'),
  ('public', 'quotes', 'notes', 'aufbewahren', 'Bemerkung des Angebots, Handelsbrief.'),
  ('public', 'quotes', 'number', 'aufbewahren', 'Angebotsnummer, Verweis in der Rechnung (BT-22).'),
  ('public', 'quotes', 'numbered_at', 'aufbewahren', 'Zeitpunkt der Nummernvergabe.'),
  ('public', 'quotes', 'organization_id', 'aufbewahren', 'Zuordnung zum Mandanten.'),
  ('public', 'quotes', 'small_business_note', 'aufbewahren', 'Hinweistext §19 UStG.'),
  ('public', 'quotes', 'status', 'aufbewahren', 'Bearbeitungsstand ohne Personenbezug.'),
  ('public', 'quotes', 'supersedes_quote_id', 'aufbewahren', 'Technischer Schluessel der Vorversion.'),
  ('public', 'quotes', 'tax_breakdown', 'aufbewahren', 'Steueraufschluesselung des Angebots.'),
  ('public', 'quotes', 'total_gross', 'aufbewahren', 'Angebotssumme.'),
  ('public', 'quotes', 'total_net', 'aufbewahren', 'Angebotssumme.'),
  ('public', 'quotes', 'total_tax', 'aufbewahren', 'Angebotssumme.'),
  ('public', 'quotes', 'valid_until', 'aufbewahren', 'Bindefrist des Angebots.')
;

-- ===========================================================================
-- 9 — Loeschlauf (Spec 14): Schritt B3a fuer Angebote
-- ===========================================================================
-- Funktionskoerper unveraendert aus der Datenbank (pg_get_functiondef);
-- eingefuegt ist nur B3a.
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

      -- B3a — hart loeschen: Angebote ohne festgeschriebene Rechnung samt
      -- Positionen (cascade, Spec 23 A). Erst nach B3, weil der Rueckfall-
      -- Trigger die Angebote der geloeschten Entwuerfe auf `draft` setzt.
      -- Angebote, auf die eine festgeschriebene oder stornierte Rechnung
      -- zeigt, bleiben als deren Grundlage (Handelsbrief). Mitgezaehlt
      -- unter drafts_deleted.
      delete from public.quotes q
       where q.organization_id = v_org
         and not exists (select 1 from public.invoices i where i.quote_id = q.id);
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
$function$

;
