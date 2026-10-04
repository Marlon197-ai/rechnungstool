/**
 * Protokoll des DATEV-Exports (Spec 22). Wie `src/lib/import/log.ts` ein
 * **geschlossenes** Feld-Set: Lauf-ID, Anzahl, Dauer, Fehlercode. Keine
 * Betraege, keine Lieferanten, keine Kontonummern — wer hier ein Feld
 * ergaenzen will, muss den Typ erweitern, und dabei faellt es auf.
 */
export type DatevLogEvent = {
  event: "export_started" | "export_succeeded" | "export_failed" | "packages_removed";
  organizationId: string;
  exportId?: string;
  invoiceCount?: number;
  durationMs?: number;
  /** Anzahl geloeschter Pakete (verwaist oder aus einem gescheiterten Lauf). */
  fileCount?: number;
  /** Maschinenlesbarer Code, nie ein Meldungstext (der kann Belegdaten tragen). */
  errorCode?: string;
};

export function logDatevEvent(entry: DatevLogEvent): void {
  console.info(JSON.stringify({ scope: "datev_export", ...entry }));
}
