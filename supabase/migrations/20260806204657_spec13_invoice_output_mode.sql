-- ============================================================================
-- Spec 13 — Ausgabepfad pro Rechnung (guidelines 011/019)
-- ============================================================================
-- ANGEWANDT am 06.08.2026 über den Supabase MCP (Version 20260806204657).
--
-- Es gibt zwei Ausgabepfade, und welcher gilt, ist eine Eigenschaft **des
-- Belegs** — nicht des Profils und nicht der Session:
--
--   `erechnung`  ZUGFeRD-PDF/A-3 mit eingebettetem CII plus XRechnung-XML,
--                Gate ist KoSIT (+ veraPDF für die PDF/A-Konformität).
--   `pdf_only`   PDF/A-3b **ohne** eingebettetes XML. Kein KoSIT — an seine
--                Stelle tritt ein gleichwertig hartes Gate aus veraPDF und dem
--                Pflichtangaben-Check nach § 14 UStG (019). Kein Pfad
--                finalisiert ohne Gate.
--
-- **`text` mit CHECK statt eines Enums** — anders als `invoice_status`. Der
-- Unterschied ist beabsichtigt: Der Statuswert steht in Funktionssignaturen
-- (`cancel_invoice`, Trigger) und profitiert von der Typprüfung; der
-- Ausgabepfad wird nur gelesen und verglichen. Ein Enum wäre hier eine
-- Migration mehr bei jeder künftigen Erweiterung, ohne Gegenwert.
--
-- **Kein Eingriff am Immutability-Trigger nötig.** `enforce_invoice_immutability`
-- vergleicht beim Übergang finalized -> cancelled die *ganze* Zeile über
-- `to_jsonb(new) - <die drei Storno-Felder>`, und jeder andere Übergang auf
-- einer festgeschriebenen Zeile ist ohnehin unzulässig. Eine neue Spalte ist
-- damit automatisch geschützt — dieselbe Eigenschaft, auf die sich schon
-- `private.invoice_fingerprint` verlässt (Spec 07, S5): Wer eine Spalte
-- hinzufügt, muss sich aktiv für den Ausschluss entscheiden, nicht für den
-- Einschluss.
--
-- Der Default trägt die bestehenden Zeilen: Alles, was vor dem 06.08.2026
-- entstanden ist, war eine E-Rechnung.

alter table public.invoices
  add column output_mode text not null default 'erechnung'
  constraint invoices_output_mode_check check (output_mode in ('erechnung', 'pdf_only'));

comment on column public.invoices.output_mode is
  'Spec 13 / guidelines 019: Ausgabepfad dieses Belegs. "erechnung" = ZUGFeRD-PDF + XRechnung-XML mit KoSIT-Gate, "pdf_only" = PDF/A-3b ohne eingebettetes XML mit veraPDF + Pflichtangaben-Check als gleichwertigem Gate. Pro Rechnung im Entwurf waehlbar, danach unveraenderbar wie jede andere Spalte.';
