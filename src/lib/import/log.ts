/**
 * Metrik-Protokoll der Import-Pipeline.
 *
 * `rules/security.md`: „Import-Jobs metrisch mitloggen (Latenz, Token,
 * Erfolg/Fehler) — **ohne Dokumentinhalt**" und „Keine PII, keine Betraege,
 * keine Secrets in Logs."
 *
 * Diese Datei ist die einzige Stelle, an der die Pipeline etwas ausgibt — und
 * sie nimmt ein **geschlossenes** Feld-Set entgegen statt eines beliebigen
 * Objekts. Das ist der Punkt: Wer hier etwas Neues loggen will, muss den Typ
 * erweitern, und dabei faellt auf, wenn das neue Feld ein Name, ein Betrag
 * oder ein Dateiinhalt ist. Ein `log(msg, data: unknown)` haette diese
 * Bremse nicht.
 *
 * Der `original_filename` steht bewusst **nicht** drin: Rechnungsdateien
 * heissen regelmaessig nach dem Empfaenger.
 */

export type ImportLogEvent = {
  event:
    | "uploaded"
    | "upload_rejected"
    | "upload_failed"
    | "stage_started"
    | "stage_succeeded"
    | "stage_failed"
    | "claimed"
    | "claim_missed"
    | "folder_file"
    | "extraction_pass"
    | "extraction_retry";
  organizationId?: string;
  jobId?: string;
  fileType?: "pdf" | "markdown" | "xml";
  /** Groesse in Bytes — eine Zahl, kein Inhalt. */
  bytes?: number;
  durationMs?: number;
  /** Modellname und Token-Zaehler; beides ist Betrieb, nicht Inhalt. */
  model?: string;
  promptTokens?: number;
  responseTokens?: number;
  attempt?: number;
  /**
   * Klassifikation, nie der Originaltext einer Fehlermeldung — die kann eine
   * Zeile aus dem Dokument enthalten.
   */
  reason?:
    | "schema_invalid"
    | "template_mismatch"
    | "model_unreachable"
    /** Modell brach bei erreichbarem Dienst ab (Review PR38 M2). */
    | "model_failed"
    | "storage_unreadable"
    | "render_failed"
    | "retries_exhausted"
    | "path_unexpected";
  /**
   * Maschinenlesbarer Fehlercode der Eingangsseite (Spec 18), z. B.
   * `no_embedded_xml`. Dieselbe Form wie `import_jobs.error_code` — ein
   * Bezeichner, nie Dokumentinhalt.
   */
  errorCode?: string;
  /** Welche Richtung der Job bedient (guidelines 027). */
  kind?: "outgoing_draft" | "incoming_invoice";
  /**
   * Was das Modell gelesen hat: die Textebene des PDF oder die gerenderten
   * Seiten (guidelines 034). Ein Bezeichner, nie der Text selbst.
   */
  source?: "text" | "image";
  /** Anzahl entfernter Anweisungszeilen (Punkt 9) — eine Zahl, nie der Text. */
  instructionLinesRemoved?: number;
  /** Anzahl unsichtbarer Textstuecke, die nicht ans Modell gingen (Review PR38 M1) — eine Zahl, nie der Text. */
  hiddenPiecesRemoved?: number;
};

export function logImportEvent(entry: ImportLogEvent): void {
  // Eine Zeile JSON: in der Vercel-Konsole lesbar und maschinell auswertbar,
  // ohne dass ein Logging-Dienst dazwischen muss.
  console.info(JSON.stringify({ scope: "import", ...entry }));
}
