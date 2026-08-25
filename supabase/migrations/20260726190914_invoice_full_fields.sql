-- Spec 05 — volles Feldset für Rechnungsentwürfe
--
-- Angewandt am 26.07.2026 über den Supabase MCP (Version 20260726190914).
--
-- Spec 01 hat nur die Trigger-relevanten Betragsspalten angelegt. Hier kommt
-- dazu, was ein EN-16931-Beleg fachlich braucht: der Käufer, der Freitext, die
-- Steueraufschlüsselung pro Gruppe und die (noch leere) Snapshot-Spalte für den
-- Verkäufer, die erst Spec 07 beim Finalisieren füllt.
--
-- Nullable-Entscheidung: Die Käuferfelder sind bewusst nullable. Ein Entwurf
-- ist frei editierbar und darf unvollständig sein — die Import-Pipeline (Spec
-- 10/11) legt Entwürfe aus einer LLM-Extraktion an, bei der genau diese Felder
-- fehlen können und im Review nachgetragen werden. Die Vollständigkeit ist eine
-- Eigenschaft der *finalisierten* Rechnung, nicht der Entwurfszeile; das harte
-- Gate steht in Spec 07. Dieselbe Begründung wie bei profiles in Spec 04.
--
-- Der Immutability-Trigger aus Spec 01/Hardening arbeitet zeilenweise über
-- to_jsonb(new)/to_jsonb(old) und deckt neue Spalten damit ohne Anpassung ab.

-- ----------------------------------------------------------------------------
-- 1 — Käufer (BG-7 / BG-8) als Spalten
-- ----------------------------------------------------------------------------

alter table public.invoices
  add column buyer_name          text,
  add column buyer_address_line1 text,
  add column buyer_address_line2 text,
  add column buyer_postal_code   text,
  add column buyer_city          text,
  add column buyer_country_code  char(2) not null default 'DE',
  add column buyer_vat_id        text,
  add column buyer_email         text;

comment on column public.invoices.buyer_name          is 'BT-44 Name des Erwerbers';
comment on column public.invoices.buyer_address_line1 is 'BT-50 Anschrift Zeile 1';
comment on column public.invoices.buyer_address_line2 is 'BT-51 Anschrift Zeile 2';
comment on column public.invoices.buyer_postal_code   is 'BT-53 Postleitzahl (XRechnung BR-DE-9)';
comment on column public.invoices.buyer_city          is 'BT-52 Ort (XRechnung BR-DE-8)';
comment on column public.invoices.buyer_country_code  is 'BT-55 Laendercode des Erwerbers';
comment on column public.invoices.buyer_vat_id        is 'BT-48 USt-IdNr. des Erwerbers';
comment on column public.invoices.buyer_email         is 'BT-58 E-Mail des Erwerbers (XRechnung-Zusatzpflicht)';

-- ----------------------------------------------------------------------------
-- 2 — Freitext, Verkaeufer-Snapshot, Steueraufschluesselung
-- ----------------------------------------------------------------------------

alter table public.invoices
  add column notes text,
  add column seller_snapshot jsonb,
  add column tax_breakdown jsonb not null default '[]'::jsonb;

comment on column public.invoices.notes is
  'BT-22 Bemerkung zur Rechnung (Freitext)';
comment on column public.invoices.seller_snapshot is
  'Spec 07: eingefrorene Verkaeuferdaten beim Finalisieren. Der Entwurf liest den Verkaeufer live aus profiles — deshalb hier nullable.';
comment on column public.invoices.tax_breakdown is
  'BG-23 Steueraufschluesselung je Gruppe: [{"taxCategory","taxRate","taxableAmount","taxAmount"}]. Deterministisch server-seitig berechnet (src/lib/invoice/tax), nie vom Client uebernommen.';

-- tax_breakdown ist eine Liste von Gruppen, kein Objekt. Ohne diesen Check
-- koennte ein Client dort beliebiges JSON ablegen.
alter table public.invoices
  add constraint invoices_tax_breakdown_is_array
  check (jsonb_typeof(tax_breakdown) = 'array');

-- ----------------------------------------------------------------------------
-- 3 — Positionen: Steuerkategorie und Mengeneinheit
-- ----------------------------------------------------------------------------
--
-- Die Codeliste stammt aus der KoSIT-Konfiguration selbst (BR-DE-16 in
-- resources/xrechnung/3.0.2/xsl/XRechnung-CII-validation.xsl), nicht aus dem
-- Gedaechtnis. Sie ist bewusst weiter als der MVP-Bedarf (S/Z), damit Reverse
-- Charge (AE) und innergemeinschaftliche Lieferung (K) spaeter ohne Migration
-- dazukommen.

alter table public.invoice_items
  add column tax_category text not null default 'S',
  add column unit_code    text not null default 'C62';

alter table public.invoice_items
  add constraint invoice_items_tax_category_valid
  check (tax_category in ('S', 'Z', 'E', 'AE', 'K', 'G', 'L', 'M'));

-- UN/ECE Rec 20: 1-3 alphanumerische Zeichen, Grossbuchstaben.
alter table public.invoice_items
  add constraint invoice_items_unit_code_format
  check (unit_code ~ '^[A-Z0-9]{1,3}$');

comment on column public.invoice_items.tax_category is
  'BT-151 Umsatzsteuerkategorie (UNTDID 5305). MVP nutzt S (Regelsatz) und Z (Kleinunternehmer, 0%).';
comment on column public.invoice_items.unit_code is
  'BT-130 Einheit der berechneten Menge (UN/ECE Rec 20). Default C62 = one/piece.';

-- ----------------------------------------------------------------------------
-- 4 — EUR-only ist eine MVP-Entscheidung und gehoert in die DB
-- ----------------------------------------------------------------------------
-- rules/invoicing.md: "Waehrung im MVP ausschliesslich EUR." Bisher stand das
-- nur als Default in der Spalte — ein Client konnte jede andere Waehrung
-- schreiben, ohne dass Engine oder Generator darauf ausgelegt sind.

alter table public.invoices
  add constraint invoices_currency_eur
  check (currency = 'EUR');
