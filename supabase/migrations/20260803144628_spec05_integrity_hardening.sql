-- Spec 05 — Integritäts-Härtung nach dem Review vom 03.08.2026
--
-- Der Befund in einem Satz: Die Aussage „der Server rechnet die maßgeblichen
-- Summen neu, Client-Werte werden nie vertraut" galt nur für den Pfad durch die
-- Server Action. Die tatsächliche Schreiboberfläche ist PostgREST, und dort
-- durfte `authenticated` jede Betragsspalte frei setzen: `invoice_insert` prüft
-- Mitgliedschaft und `status = 'draft'`, sonst nichts. `finalize_invoice` hat
-- die Summen nie nachgeschrieben — die im Preflight neu gerechneten Werte
-- landeten im Beleg, nicht in der Zeile. Danach ist die Zeile unveränderbar.
--
-- Damit konnten Zeile und Dokument dauerhaft auseinanderlaufen, und zwar an der
-- Stelle, an der es am meisten wehtut: Rechnungsliste, Detailansicht, CSV-Export
-- und `revenue_totals` lesen alle die Zeile, während der Empfänger das Dokument
-- bekommt. Das ist derselbe Angriffsweg, den `fundament_hardening` §5 für
-- `invoice_prefix` schon einmal beschrieben und geschlossen hat.
--
-- Diese Migration zieht drei Linien:
--
--   1. Was eine einzelne Zeile allein prüfen kann, prüft ein CHECK — sofort,
--      ohne Trigger, ohne Umweg (Wertebereiche, `line_net`, Längen, Formate).
--   2. Was den ganzen Beleg braucht, prüft die Datenbank **beim Finalisieren**
--      unabhängig nach: `private.assert_invoice_totals` rechnet die Summen aus
--      den Positionen und weist die Festschreibung ab, wenn sie nicht zu den
--      Spalten passen. Das ist bewusst ein zweiter, eigener Rechenweg — bei der
--      Erzeugung wäre das ein Fehler, bei der Prüfung ist es der Punkt.
--   3. `finalize_invoice` schreibt die Summen aus dem Preflight mit fest. Damit
--      trägt die Zeile genau die Werte, die auch im Beleg stehen.
--
-- Dazu zwei Dinge, die aus demselben Review stammen: der Kleinunternehmer-Status
-- gehört auf den Beleg (er hing bisher am heutigen Profil), und der
-- Positionsaustausch beim Bearbeiten braucht eine Transaktion.

-- ============================================================================
-- 1 — Kleinunternehmer-Status gehört auf den Beleg, nicht ins heutige Profil
-- ============================================================================
-- `storedToDraft` (finalize.ts) nahm Kategorie und Satz aus der gespeicherten
-- Position, den §-19-Zustand aber aus dem *aktuellen* Profil. Wer den Modus
-- zwischen Anlegen und Finalisieren umstellte, bekam zwei Ergebnisse:
--
--   an -> aus:  Positionen bleiben `E`/0 %, der Befreiungsgrund fällt weg
--               -> BR-E-10 bricht im KoSIT-Gate, ohne die Ursache zu nennen.
--   aus -> an:  Positionen bleiben `S`/19 %, der Editor zeigt über die Vorschau
--               0,00 € USt, der erzeugte Beleg trägt 19 % — ohne Sperre.
--
-- Der Zustand ist eine Eigenschaft des Belegs zum Zeitpunkt seiner Entstehung.
-- Also steht er ab jetzt auf der Zeile.

alter table public.invoices
  add column is_small_business  boolean not null default false,
  add column small_business_note text;

comment on column public.invoices.is_small_business is
  'guidelines 011/019a: Galt fuer diesen Beleg die Kleinunternehmerregelung? Steht auf der Zeile und nicht im Profil, weil der Status zum Beleg gehoert und nicht zum heutigen Stammdatensatz.';
comment on column public.invoices.small_business_note is
  'BT-120 Befreiungsgrund im Klartext (§ 19 UStG). Wird beim Speichern des Entwurfs aus dem Profil uebernommen und danach nicht mehr nachgezogen.';

-- Backfill. Für Entwürfe wäre das Profil die richtige Quelle, für festgeschriebene
-- Belege ist es die eingefrorene Aufschlüsselung — und die kennt beides: Der
-- §-19-Fall ist genau die Gruppe mit Kategorie `E` und gesetztem Befreiungsgrund
-- (dieselbe Ableitung, die `storno.ts` schon für den Gegenbeleg benutzt).
-- Deshalb eine Quelle für beide Fälle statt zweier Wege mit zwei Ergebnissen.
update public.invoices i
   set is_small_business  = true,
       small_business_note = g.reason
  from (
    select inv.id,
           trim(elem->>'exemptionReason') as reason
      from public.invoices inv
      cross join lateral jsonb_array_elements(inv.tax_breakdown) elem
     where elem->>'taxCategory' = 'E'
       and coalesce(trim(elem->>'exemptionReason'), '') <> ''
  ) g
 where g.id = i.id;

-- ============================================================================
-- 2 — Wertebereiche und Konsistenz je Position
-- ============================================================================
-- Die Grenzen spiegeln `src/lib/invoice/draft/schema.ts`. Die Doppelung ist
-- Absicht und kein Versehen: Das Schema gibt dem Nutzer die Meldung am Feld,
-- der CHECK gilt auch für den Aufrufer, der das Formular nie gesehen hat.

-- BR-27: Der Einzelpreis ist nie negativ. Ein Storno kehrt die Menge um.
alter table public.invoice_items
  add constraint invoice_items_unit_price_not_negative
  check (unit_price >= 0);

-- BT-152 als Prozentwert. `numeric(5,2)` allein ließe -999,99 bis 999,99 zu.
alter table public.invoice_items
  add constraint invoice_items_tax_rate_range
  check (tax_rate >= 0 and tax_rate <= 100);

alter table public.invoice_items
  add constraint invoice_items_quantity_range
  check (abs(quantity) <= 1000000);

alter table public.invoice_items
  add constraint invoice_items_unit_price_range
  check (unit_price <= 9999999999.99);

-- BT-131: Das Positions-Netto ist keine freie Angabe, sondern eine Ableitung.
-- `round()` auf numeric rundet in Postgres von der Null weg — dieselbe Regel wie
-- ROUND_HALF_UP in `money.ts`, für negative Mengen also spiegelbildlich gleich.
alter table public.invoice_items
  add constraint invoice_items_line_net_derived
  check (line_net = round(quantity * unit_price, 2));

alter table public.invoice_items
  add constraint invoice_items_description_length
  check (char_length(description) between 1 and 1000);

-- ============================================================================
-- 3 — Format- und Längengrenzen auf der Rechnung
-- ============================================================================

alter table public.invoices
  add constraint invoices_buyer_country_code_format
  check (buyer_country_code ~ '^[A-Z]{2}$');

-- Aus `issue_date` leitet sich das Jahr des Nummernkreises ab (guidelines 013).
-- Das enge fachliche Fenster zieht das zod-Schema; hier steht nur der äußere
-- Rand, damit ein vertipptes Jahr gar nicht erst in den Zähler läuft.
alter table public.invoices
  add constraint invoices_issue_date_range
  check (issue_date >= date '2000-01-01' and issue_date < date '2100-01-01');

alter table public.invoices
  add constraint invoices_service_date_range
  check (service_date is null
     or (service_date >= date '2000-01-01' and service_date < date '2100-01-01'));

alter table public.invoices
  add constraint invoices_text_lengths
  check (
        coalesce(char_length(buyer_name),          0) <= 200
    and coalesce(char_length(buyer_address_line1), 0) <= 200
    and coalesce(char_length(buyer_address_line2), 0) <= 200
    and coalesce(char_length(buyer_postal_code),   0) <= 20
    and coalesce(char_length(buyer_city),          0) <= 100
    and coalesce(char_length(buyer_vat_id),        0) <= 30
    and coalesce(char_length(buyer_email),         0) <= 254
    and coalesce(char_length(buyer_reference),     0) <= 200
    and coalesce(char_length(notes),               0) <= 5000
    and coalesce(char_length(small_business_note), 0) <= 5000
  );

-- ============================================================================
-- 4 — Unabhängige Nachrechnung der Summen
-- ============================================================================
-- Rechnet die Beträge aus den Positionen nach und wirft, wenn die Spalten der
-- Rechnung etwas anderes behaupten. Aufgerufen wird sie ausschließlich beim
-- Finalisieren — an der Stelle also, an der die Zeile unveränderbar wird.
--
-- Die Rundungsstellen sind dieselben wie in `src/lib/invoice/tax/engine.ts`:
-- Position -> Gruppe -> Summe, dazwischen nichts.

create function private.assert_invoice_totals(
  p_invoice_id  uuid,
  p_total_net   numeric,
  p_total_tax   numeric,
  p_total_gross numeric,
  p_breakdown   jsonb
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_net           numeric;
  v_tax           numeric;
  v_line_count    int;
  v_breakdown_net numeric;
  v_breakdown_tax numeric;
begin
  with lines as (
    select tax_category,
           tax_rate,
           round(quantity * unit_price, 2) as net
      from public.invoice_items
     where invoice_id = p_invoice_id
  ),
  groups as (
    select sum(net)                            as base,
           round(sum(net) * tax_rate / 100, 2) as tax
      from lines
     group by tax_category, tax_rate
  )
  select coalesce(sum(base), 0), coalesce(sum(tax), 0)
    into v_net, v_tax
    from groups;

  select count(*) into v_line_count
    from public.invoice_items where invoice_id = p_invoice_id;

  if v_line_count = 0 then
    raise exception 'Rechnung % hat keine Position und kann nicht festgeschrieben werden', p_invoice_id
      using errcode = '42501';
  end if;

  if p_total_net is distinct from v_net
     or p_total_tax is distinct from v_tax
     or p_total_gross is distinct from (v_net + v_tax) then
    raise exception
      'Die Summen der Rechnung % passen nicht zu ihren Positionen (erwartet netto %, steuer %, brutto %)',
      p_invoice_id, v_net, v_tax, v_net + v_tax
      using errcode = '42501';
  end if;

  -- Die Aufschlüsselung muss dieselbe Rechnung tragen wie die Summen — sonst
  -- zeigte die Detailansicht eine andere Steuer als die Kopfzeile darüber.
  select coalesce(sum((elem->>'taxableAmount')::numeric), 0),
         coalesce(sum((elem->>'taxAmount')::numeric), 0)
    into v_breakdown_net, v_breakdown_tax
    from jsonb_array_elements(coalesce(p_breakdown, '[]'::jsonb)) elem;

  if v_breakdown_net is distinct from v_net or v_breakdown_tax is distinct from v_tax then
    raise exception
      'Die Steueraufschluesselung der Rechnung % passt nicht zu ihren Positionen', p_invoice_id
      using errcode = '42501';
  end if;
end;
$$;

revoke execute on function private.assert_invoice_totals(uuid, numeric, numeric, numeric, jsonb)
  from public, anon, authenticated;

-- ============================================================================
-- 5 — finalize_invoice schreibt die Summen mit fest
-- ============================================================================
-- Die 5-Parameter-Fassung wird ersetzt, nicht überladen — mit Defaults wäre ein
-- Aufruf sonst mehrdeutig (dieselbe Begründung wie in
-- `finalize_invoice_with_snapshot`).
--
-- Reihenfolge: prüfen, **dann** den Zähler ziehen. Scheitert die Prüfung, wurde
-- keine Nummer vergeben und es entsteht keine Lücke im Nummernkreis.

drop function if exists public.finalize_invoice(uuid, jsonb, text, text, text);

create function public.finalize_invoice(
  p_invoice_id        uuid,
  p_seller_snapshot   jsonb default null,
  p_spec_version      text  default null,
  p_artifact_pdf_path text  default null,
  p_artifact_xml_path text  default null,
  p_total_net         numeric default null,
  p_total_tax         numeric default null,
  p_total_gross       numeric default null,
  p_tax_breakdown     jsonb   default null
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := (select auth.uid());
  v_org    uuid;
  v_year   int;
  v_prefix text;
  v_n      bigint;
  v_number text;
  v_net    numeric;
  v_tax    numeric;
  v_gross  numeric;
  v_break  jsonb;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;

  -- Entwurf sperren, damit zwei Finalisierungen sich nicht überholen.
  select organization_id, extract(year from issue_date)::int,
         total_net, total_tax, total_gross, tax_breakdown
    into v_org, v_year, v_net, v_tax, v_gross, v_break
  from public.invoices
  where id = p_invoice_id and status = 'draft'
  for update;
  if not found then
    raise exception 'invoice not found or not draft' using errcode = '42501';
  end if;

  if not private.is_member(v_org) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  -- Übergebene Werte gewinnen: Sie stammen aus dem Preflight und damit aus
  -- derselben Berechnung wie der Beleg, der gleich erzeugt wird. Fehlen sie
  -- (Altaufruf), bleibt der Stand der Zeile — geprüft wird in beiden Fällen.
  v_net   := coalesce(p_total_net,     v_net);
  v_tax   := coalesce(p_total_tax,     v_tax);
  v_gross := coalesce(p_total_gross,   v_gross);
  v_break := coalesce(p_tax_breakdown, v_break);

  perform private.assert_invoice_totals(p_invoice_id, v_net, v_tax, v_gross, v_break);

  select coalesce(invoice_prefix, 'RE') into v_prefix
  from public.profiles where organization_id = v_org;
  v_prefix := coalesce(v_prefix, 'RE');

  insert into public.invoice_counters (organization_id, prefix, year, last_value)
  values (v_org, v_prefix, v_year, 1)
  on conflict (organization_id, prefix, year)
  do update set last_value = public.invoice_counters.last_value + 1
  returning last_value into v_n;

  v_number := v_prefix || '-' || v_year::text || '-' || lpad(v_n::text, 4, '0');

  update public.invoices
     set status            = 'finalized',
         number            = v_number,
         finalized_at      = now(),
         seller_snapshot   = coalesce(p_seller_snapshot, seller_snapshot),
         spec_version      = coalesce(p_spec_version, spec_version),
         artifact_pdf_path = coalesce(p_artifact_pdf_path, artifact_pdf_path),
         artifact_xml_path = coalesce(p_artifact_xml_path, artifact_xml_path),
         -- Ab hier trägt die Zeile die Werte, die auch im Beleg stehen.
         total_net         = v_net,
         total_tax         = v_tax,
         total_gross       = v_gross,
         tax_breakdown     = v_break
   where id = p_invoice_id;

  return v_number;
end;
$$;

revoke execute on function
  public.finalize_invoice(uuid, jsonb, text, text, text, numeric, numeric, numeric, jsonb)
  from public, anon;
grant execute on function
  public.finalize_invoice(uuid, jsonb, text, text, text, numeric, numeric, numeric, jsonb)
  to authenticated;

-- ============================================================================
-- 6 — Positionsaustausch in einer Transaktion
-- ============================================================================
-- `updateDraft` löschte die Positionen und legte sie neu an — zwei getrennte
-- PostgREST-Aufrufe. Scheiterte der zweite, blieb ein Entwurf mit Summen und
-- ohne Positionen stehen. Für das Anlegen gab es eine Kompensation, für das
-- Bearbeiten nicht.
--
-- Bewusst **ohne** die Kopfdaten: Die müssten sonst Spalte für Spalte in SQL
-- gespiegelt werden, und jede neue Spalte hätte zwei Orte. Der verbleibende
-- Versatz (Kopf neu, Positionen alt) ist temporär, sichtbar und wird beim
-- nächsten Speichern korrigiert — und beim Finalisieren fängt ihn seit Abschnitt
-- 4 die Summenprüfung ab, statt einen falschen Beleg entstehen zu lassen.
--
-- SECURITY INVOKER (Default): Die Funktion braucht keine erhöhten Rechte, RLS
-- und der Immutability-Trigger greifen wie bei jedem anderen Zugriff.

create function public.replace_invoice_items(
  p_invoice_id uuid,
  p_items      jsonb
)
returns integer
language plpgsql
set search_path = ''
as $$
declare
  v_count int;
begin
  if jsonb_typeof(p_items) <> 'array' then
    raise exception 'p_items muss ein JSON-Array sein' using errcode = '22023';
  end if;

  delete from public.invoice_items where invoice_id = p_invoice_id;

  insert into public.invoice_items (
    invoice_id, position, description, quantity, unit_price,
    tax_rate, tax_category, unit_code, line_net
  )
  select p_invoice_id, item.position, item.description, item.quantity, item.unit_price,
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

revoke execute on function public.replace_invoice_items(uuid, jsonb) from public, anon;
grant execute on function public.replace_invoice_items(uuid, jsonb) to authenticated;

-- ============================================================================
-- 7 — TRUNCATE gehört keinem Client
-- ============================================================================
-- `fundament_hardening` §7 hat das für anon getan, für `authenticated` aber nur
-- die Tabellen erfasst, auf denen die App nicht schreibt. Auf `invoices` und
-- `invoice_items` blieb das volle Paket stehen — inklusive TRUNCATE.
--
-- Über PostgREST ist TRUNCATE heute nicht erreichbar. Das ist trotzdem kein
-- Grund, es stehen zu lassen: TRUNCATE ignoriert RLS vollständig und träfe alle
-- Mandanten auf einmal, und es umgeht den Immutability-Trigger.

revoke truncate on public.invoices, public.invoice_items from authenticated;
