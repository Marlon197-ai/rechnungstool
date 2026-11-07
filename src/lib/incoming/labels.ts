import type { IncomingFindingSeverity, IncomingFindingType, IncomingStatus } from "@/lib/incoming/schema";

/**
 * Anzeige-Texte der Eingangsseite (Spec 18). Steht hier und nicht in den
 * Komponenten, weil Liste, Detail und spaeter die Freigabe (Spec 20) dieselben
 * Woerter benutzen muessen.
 */

export const INCOMING_STATUS_LABEL: Record<IncomingStatus, string> = {
  received: "Eingegangen",
  extracted: "Eingelesen",
  checked: "Geprüft",
  needs_review: "Zu prüfen",
  approved: "Freigegeben",
  exported: "Exportiert",
  rejected: "Abgelehnt",
};

export const SOURCE_LABEL: Record<string, string> = {
  xrechnung_cii: "XRechnung (CII)",
  xrechnung_ubl: "XRechnung (UBL)",
  zugferd: "ZUGFeRD / Factur-X",
  pdf_llm: "PDF (Texterkennung)",
};

export const DOCUMENT_TYPE_LABEL: Record<number, string> = {
  380: "Rechnung",
  381: "Gutschrift",
  384: "Korrigierte Rechnung",
};

export const FINDING_TYPE_LABEL: Record<IncomingFindingType, string> = {
  duplicate: "Duplikat",
  missing_field: "Pflichtangabe",
  calc_mismatch: "Rechenprobe",
  po_mismatch: "Bestellabgleich",
  validation: "Formatprüfung",
  supplier_mismatch: "Lieferanten-Stammsatz",
};

export const SEVERITY_LABEL: Record<IncomingFindingSeverity, string> = {
  error: "Fehler",
  warning: "Warnung",
  info: "Hinweis",
};

/**
 * Klartext zu bekannten Codes. Unbekannte (z. B. jede KoSIT-Regel) zeigen den
 * Code selbst — er ist die Regel-ID aus der Norm und damit nachschlagbar.
 */
const FINDING_TEXT: Record<string, string> = {
  stored_differs_from_source: "Die gespeicherten Daten weichen von der Quelldatei ab — der Beleg ist nicht freigebbar.",
  validator_unavailable:
    "Der Prüfdienst (KoSIT) war nicht erreichbar. Die Formatprüfung lässt sich erneut anstoßen.",
  zugferd_profile_without_lines:
    "Das ZUGFeRD-Profil enthält keine Positionen (z. B. MINIMUM oder BASIC WL). Solche Belege sind keine Rechnung im Sinne des § 14 UStG; die Positionen müssen aus dem PDF gelesen werden.",
  service_period_incomplete:
    "Der Leistungszeitraum ist nur einseitig angegeben und wurde nicht übernommen.",
  service_period_dropped:
    "Neben dem Leistungsdatum war ein Leistungszeitraum angegeben; übernommen wurde das Leistungsdatum.",
  kosit_no_scenario: "Der Prüfdienst kennt dieses Dokumentformat nicht.",
  kosit_rejected: "Der Prüfdienst hat das Dokument abgelehnt.",
  llm_source_not_validated:
    "Der Beleg enthält keine strukturierten Rechnungsdaten. Die Werte wurden vom lokalen Modell aus dem PDF gelesen und im Review bestätigt; eine Formatprüfung (KoSIT) gibt es dafür nicht.",
  kosit_schema_error: "Das Dokument verletzt das XML-Schema.",

  // Spec 20 — Pflichtangaben (§ 14 Abs. 4 UStG, § 33 UStDV)
  missing_seller_name: "Name des Lieferanten fehlt.",
  missing_seller_address_line1: "Anschrift des Lieferanten (Straße) fehlt.",
  missing_seller_postal_code: "Postleitzahl des Lieferanten fehlt.",
  missing_seller_city: "Ort des Lieferanten fehlt.",
  missing_buyer_name: "Name des Rechnungsempfängers fehlt.",
  missing_buyer_address_line1: "Anschrift des Rechnungsempfängers (Straße) fehlt.",
  missing_buyer_postal_code: "Postleitzahl des Rechnungsempfängers fehlt.",
  missing_buyer_city: "Ort des Rechnungsempfängers fehlt.",
  missing_seller_tax_id: "Steuernummer oder USt-IdNr. des Lieferanten fehlt.",
  missing_issue_date: "Rechnungsdatum fehlt.",
  missing_invoice_number: "Rechnungsnummer fehlt.",
  missing_line_description: "Eine Position hat keine Bezeichnung.",
  missing_tax_breakdown: "Die Steueraufschlüsselung fehlt.",
  missing_exemption_note: "Der Hinweis auf die Steuerbefreiung fehlt.",
  missing_service_date: "Leistungsdatum oder Leistungszeitraum fehlt.",
  missing_line_quantity: "Eine Position hat keine Menge.",
  missing_line_tax_rate: "Eine Position hat keinen Steuersatz.",
  missing_lines: "Der Beleg hat keine Positionen.",
  missing_reverse_charge_note: "Der Hinweis „Steuerschuldnerschaft des Leistungsempfängers“ fehlt.",
  buyer_not_own_company: "Der Rechnungsempfänger ist nicht die eigene Firma laut Stammdaten.",

  // Spec 20 — Rechenprobe (EN 16931 BR-CO)
  calc_line_net: "Der Nettobetrag einer Position stimmt nicht mit Menge × Preis überein.",
  calc_line_total: "Die Summe der Positionen stimmt nicht.",
  calc_allowance_total: "Die Summe der Nachlässe stimmt nicht.",
  calc_charge_total: "Die Summe der Zuschläge stimmt nicht.",
  calc_tax_basis_total: "Die Nettosumme stimmt nicht.",
  calc_tax_group_basis: "Der Basisbetrag einer Steuergruppe stimmt nicht.",
  calc_tax_group_missing: "Für einen Steuersatz der Positionen fehlt die Steuergruppe.",
  calc_tax_amount: "Der Steuerbetrag einer Steuergruppe stimmt nicht.",
  calc_tax_amount_rounding: "Der Steuerbetrag einer Gruppe weicht im Cent-Bereich ab (Rundung).",
  calc_tax_total: "Die Steuersumme stimmt nicht.",
  calc_grand_total: "Der Bruttobetrag stimmt nicht.",
  calc_due_payable: "Der Zahlbetrag stimmt nicht.",

  // Spec 20 — Duplikate
  duplicate_external_number: "Derselbe Lieferant hat eine Rechnung mit dieser Nummer bereits geschickt.",
  duplicate_suspected: "Verdacht: gleicher Lieferant und Betrag in kurzem Abstand, aber andere Nummer.",
  duplicate_suspected_cross_supplier:
    "Verdacht: Ein Beleg mit derselben Nummer und demselben Betrag ist unter einem anderen Lieferanten erfasst — evtl. derselbe Lieferant mit anderen Merkmalen.",
  duplicate_check_not_possible: "Die Duplikatprüfung ist ohne Lieferantenschlüssel oder Rechnungsnummer nicht durchführbar.",
  duplicate_original_rejected: "Der Erstbeleg wurde abgelehnt. Dieser Beleg rückt nicht automatisch nach — bitte prüfen.",

  // Review Spec 17 (S1) — Abgleich mit dem Lieferanten-Stammsatz
  supplier_iban_changed: "Die Bankverbindung weicht von der bisher bekannten des Lieferanten ab. Vor der Zahlung bitte beim Lieferanten auf bekanntem Weg bestätigen lassen.",

  // Security-Review 06.11.2026 (M4) — Zahlungsumleitung über einen neuen Lieferanten
  supplier_bank_unconfirmed:
    "Mit dieser Bankverbindung wurde für diesen Lieferanten noch keine Rechnung freigegeben. Vor der ersten Zahlung bitte beim Lieferanten auf bekanntem Weg bestätigen lassen.",
  supplier_iban_other_supplier:
    "Dieselbe Bankverbindung ist bei einem anderen Lieferanten hinterlegt. Bitte prüfen, ob es derselbe Lieferant ist oder ob die Rechnung gefälscht sein könnte.",
  supplier_name_similar:
    "Ein anderer Lieferant mit fast gleicher Firmierung ist bereits erfasst. Bitte prüfen, ob es derselbe Lieferant ist — abweichende Steuernummer oder Namenszusätze sind ein typisches Muster gefälschter Rechnungen.",

  // Spec 21 — Bestellabgleich
  po_missing: "Zu dieser Rechnung gibt es keine Bestellung.",
  po_reference_unknown: "Die Bestellnummer auf der Rechnung ist unbekannt.",
  po_assigned_by_amount: "Bestellung über Lieferant und Summe vorgeschlagen — bitte bestätigen oder ändern.",
  po_ambiguous: "Mehrere Bestellungen kommen in Frage; keine wurde zugeordnet.",
  po_assigned_not_found: "Die manuell zugeordnete Bestellung existiert nicht mehr.",
  po_supplier_mismatch: "Die Bestellung gehört zu einem anderen Lieferanten.",
  po_supplier_unverified:
    "Der Lieferant der Bestellung lässt sich nicht eindeutig mit dem der Rechnung vergleichen (kein gemeinsames Steuermerkmal, Name abweichend) — bitte prüfen.",
  po_line_unmatched: "Diese Position ließ sich keiner Bestellposition zuordnen.",
  po_price_deviation: "Der Einzelpreis weicht über die Toleranz hinaus von der Bestellung ab.",
  po_over_invoiced: "Mehr berechnet als bestellt (inkl. bereits freigegebener Teilrechnungen).",
  po_line_quantity_missing: "Die Position hat keine Menge; der Mengenabgleich ist nicht möglich.",
};

export function findingText(code: string): string {
  const known = FINDING_TEXT[code];
  if (known) return known;

  const rule = /^kosit_(.+)$/.exec(code)?.[1];
  return rule ? `Regel ${rule.toUpperCase().replace(/_/g, "-")} der E-Rechnungs-Norm verletzt.` : code;
}

/**
 * Ablehnungsgruende — die feste Liste aus Spec 20, deckungsgleich mit dem
 * Enum `incoming_rejection_reason`. „Sonstiges" verlangt eine Erlaeuterung
 * (DB-CHECK `incoming_invoices_rejection_other_explained`).
 */
export const REJECTION_REASONS = [
  "duplicate",
  "not_addressed_to_us",
  "incorrect_content",
  "missing_mandatory_data",
  "not_ordered",
  "other",
] as const;

export type RejectionReason = (typeof REJECTION_REASONS)[number];

export const REJECTION_REASON_LABEL: Record<RejectionReason, string> = {
  duplicate: "Duplikat — der Beleg ist bereits erfasst",
  not_addressed_to_us: "Nicht an uns gerichtet",
  incorrect_content: "Inhalt fehlerhaft (Beträge, Positionen, Angaben)",
  missing_mandatory_data: "Pflichtangaben fehlen — Korrektur angefordert",
  not_ordered: "Nicht bestellt oder nicht erhalten",
  other: "Sonstiges (Erläuterung erforderlich)",
};

// ---------------------------------------------------------------------------
// Bestellabgleich (Spec 21)
// ---------------------------------------------------------------------------

export const PURCHASE_ORDER_STATUS_LABEL: Record<"open" | "partially_invoiced" | "closed", string> = {
  open: "Offen",
  partially_invoiced: "Teilweise berechnet",
  closed: "Vollständig berechnet",
};

export const PO_MATCH_STATUS_LABEL: Record<"matched" | "partial" | "mismatch" | "no_po", string> = {
  matched: "Passt zur Bestellung",
  partial: "Teilweise zugeordnet",
  mismatch: "Abweichung zur Bestellung",
  no_po: "Keine Bestellung",
};

export const MATCHED_BY_LABEL: Record<string, string> = {
  order_line_reference: "Bestellposition",
  article_number: "Artikelnummer",
  description: "Beschreibung",
};

/** Fehlercodes des Bestellimports (Zeile/Feld/Code, nie Zellinhalt). */
export const SYNC_PROBLEM_TEXT: Record<string, string> = {
  invalid_number: "keine gültige Zahl",
  invalid_date: "kein gültiges Datum",
  inconsistent_header: "Kopfangabe weicht innerhalb der Bestellung ab",
  wrong_column_count: "falsche Spaltenanzahl",
  missing: "fehlt",
  too_long: "zu lang",
  invalid_format: "ungültiges Format",
  invalid: "ungültig",
  order_line_in_use: "Position ist bereits einer Rechnung zugeordnet und kann nicht entfallen",
  order_not_saved: "Bestellung konnte nicht gespeichert werden",
};

// ---------------------------------------------------------------------------
// DATEV-Export (Spec 22)
// ---------------------------------------------------------------------------

/** Warum ein freigegebener Beleg nicht in den Export kommt. */
export const DATEV_EXCLUSION_TEXT: Record<string, string> = {
  issue_date_missing: "Rechnungsdatum fehlt",
  accounts_missing: "Kontierung fehlt (Kreditoren- oder Aufwandskonto)",
  source_missing: "Quelldatei fehlt",
  tax_breakdown_incomplete: "Steueraufschlüsselung unvollständig",
  grand_total_missing: "Bruttobetrag fehlt",
  amount_mismatch: "Nachgerechnete Buchung passt nicht zum Bruttobetrag — bitte manuell buchen",
  zero_amount: "Beleg ohne Betrag",
  tax_key_unknown: "Kein abgestimmter Steuerschlüssel für Steuerkategorie und -satz",
  not_found: "Beleg ist nicht (mehr) freigegeben",
  source_mismatch: "Die Belegdatei weicht vom geprüften Original ab",
  package_too_large: "Das Paket wäre zu groß — bitte weniger Belege auswählen",
};

/** Review Spec 22 (L4): Gruende fuer eine Buchung ausserhalb des Exports. */
export const MANUAL_BOOKING_REASONS = ["booked_manually", "booked_in_other_system"] as const;
export type ManualBookingReason = (typeof MANUAL_BOOKING_REASONS)[number];
export const MANUAL_BOOKING_REASON_LABEL: Record<ManualBookingReason, string> = {
  booked_manually: "Von Hand gebucht (z. B. durch die Steuerkanzlei)",
  booked_in_other_system: "In einem anderen System gebucht",
};
