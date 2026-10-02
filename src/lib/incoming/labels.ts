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
  kosit_schema_error: "Das Dokument verletzt das XML-Schema.",
};

export function findingText(code: string): string {
  const known = FINDING_TEXT[code];
  if (known) return known;

  const rule = /^kosit_(.+)$/.exec(code)?.[1];
  return rule ? `Regel ${rule.toUpperCase().replace(/_/g, "-")} der E-Rechnungs-Norm verletzt.` : code;
}
