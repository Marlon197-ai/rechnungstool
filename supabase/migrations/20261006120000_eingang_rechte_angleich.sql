-- Eingangsseite (Spec 17–22): Tabellenrechte ausdruecklich setzen
--
-- Befund beim Einspielen auf der Entwicklungsinstanz (06.10.2026): Die
-- Standardrechte fuer neue Tabellen (`pg_default_acl`, Rolle `postgres`)
-- unterscheiden sich zwischen gehosteter Instanz und lokalem Stack/CI.
--
--   gehostet:  anon, authenticated = arwdDxtm  (alle Rechte)
--   lokal/CI:  anon, authenticated = Dxtm      (TRUNCATE, REFERENCES, TRIGGER, MAINTAIN)
--
-- Die Migrationen der Eingangsseite vergeben Rechte, entziehen aber nicht
-- ueberall vorher, was die Voreinstellung schon gegeben hat. Folge auf der
-- Instanz: `authenticated` durfte u. a. DELETE auf `purchase_order_tolerances`
-- und `datev_settings` (die Policies `for all` liessen es durch) und
-- INSERT/UPDATE/DELETE auf `datev_exports`, `datev_export_items`,
-- `incoming_invoice_po_matches`, `purchase_order_tolerance_log`,
-- `purchase_order_sync_runs` (dort hielt die RLS). Lokal blieb auf
-- `incoming_invoice_manual_bookings` TRUNCATE/REFERENCES/TRIGGER stehen.
--
-- Dieselbe Lehre wie `20260825203000_spec15_table_grants_baseline`: Ein
-- Rechtemodell, das von einer Plattformvoreinstellung abhaengt, ist keines.
-- Deshalb hier fuer jede Tabelle: erst alles entziehen, dann genau das
-- vergeben, was die Specs vorsehen. Der Stand ist der, den die Migrationen
-- lokal ergeben — bis auf `incoming_invoice_manual_bookings` (nur SELECT und
-- INSERT). `service_role` bleibt unberuehrt. Test: `17e-rechte-eingang`.
--
-- `revoke ... on table` entzieht auch Spaltenrechte; das Spaltenrecht auf
-- `incoming_invoices` (Review Spec 18, D1a) wird deshalb neu vergeben.

revoke all on
  public.suppliers,
  public.incoming_invoices,
  public.incoming_invoice_lines,
  public.incoming_invoice_findings,
  public.incoming_invoice_po_matches,
  public.purchase_orders,
  public.purchase_order_lines,
  public.purchase_order_tolerances,
  public.purchase_order_tolerance_log,
  public.purchase_order_sync_runs,
  public.datev_settings,
  public.supplier_accounts,
  public.incoming_invoice_accounts,
  public.datev_exports,
  public.datev_export_items,
  public.datev_accounting_log,
  public.incoming_invoice_manual_bookings,
  public.datev_export_uploads
from anon, authenticated;

-- Stammdaten und Kontierung: pflegbar (RLS, Karenzsperre, Guards).
grant select, insert, update, delete on public.suppliers                 to authenticated;
grant select, insert, update, delete on public.supplier_accounts         to authenticated;
grant select, insert, update, delete on public.incoming_invoice_accounts to authenticated;

-- Beleg: Inhalt schreibt nur der Serverpfad (Review Spec 18, D1a). Die App
-- setzt Zustand und Entscheidung; Verwerfen vor der ersten Pruefung (Spec 17, S3).
grant select, delete on public.incoming_invoices to authenticated;
grant update (status, rejection_reason, rejection_note, purchase_order_id, po_assignment)
  on public.incoming_invoices to authenticated;

grant select on public.incoming_invoice_lines to authenticated;

-- Befunde: anlegen (Spec 18) und Warnung quittieren (Spec 20); loeschen nur der Prueflauf.
grant select, insert, update on public.incoming_invoice_findings to authenticated;

-- Bestellungen: nur der Sync schreibt (Review Spec 21, H2).
grant select on public.purchase_orders             to authenticated;
grant select on public.purchase_order_lines        to authenticated;
grant select on public.incoming_invoice_po_matches to authenticated;

-- Toleranzen: setzen und aendern, nicht loeschen — ein Loeschen schriebe kein Protokoll.
grant select, insert, update on public.purchase_order_tolerances to authenticated;
grant select on public.purchase_order_tolerance_log to authenticated;
grant select, insert on public.purchase_order_sync_runs to authenticated;

-- DATEV-Einstellungen: setzen und aendern, nicht loeschen.
grant select, insert, update on public.datev_settings to authenticated;

-- Laeufe, Protokoll, Reservierungen: nur lesen; geschrieben wird ueber RPC/Trigger.
grant select on public.datev_exports        to authenticated;
grant select on public.datev_export_items   to authenticated;
grant select on public.datev_accounting_log to authenticated;
grant select on public.datev_export_uploads to authenticated;

-- Buchung ausserhalb des Exports: nur aufzeichnen (Review Spec 22, L4).
grant select, insert on public.incoming_invoice_manual_bookings to authenticated;
