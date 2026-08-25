/**
 * Das Vokabular der beiden Ausgabeformate — ohne jede Abhaengigkeit.
 *
 * Bewusst getrennt von `export.ts`: Dieses Modul kennt weder Supabase noch
 * `next/headers` und darf deshalb auch in einer Client-Komponente stehen. Das
 * Download-Menue braucht die Labels, nicht den Storage — laegen beide in einer
 * Datei, zoege der Import den Server-Client mit in das Browser-Bundle (und der
 * Build bricht ab, wie beim ersten Anlauf geschehen).
 *
 * Dieselbe Trennung wie `lib/invoice/state.ts` gegenueber `actions.ts`.
 */

export type ArtifactFormat = "zugferd" | "xrechnung";

export const ARTIFACT_FORMATS = ["zugferd", "xrechnung"] as const;

export const FORMAT_LABEL: Record<ArtifactFormat, string> = {
  zugferd: "ZUGFeRD-PDF",
  xrechnung: "XRechnung-XML",
};

/**
 * Dasselbe Vokabular fuer die Speicher-Sicht (`ArtifactKind` aus `archive.ts`).
 *
 * Steht hier und nicht dort, weil das Finalisieren-Panel eine Client-Komponente
 * ist: `archive.ts` zieht den Supabase-Server-Client mit ins Bundle. Ohne diese
 * Zuordnung standen die technischen Bezeichner in der Oberflaeche — „Fehlende
 * Dokumente wurden wiederhergestellt (zugferd_pdf, xrechnung_xml)", gesehen im
 * Visual Verification Loop am 05.08.2026.
 */
export const ARTIFACT_KIND_LABEL: Record<string, string> = {
  zugferd_pdf: FORMAT_LABEL.zugferd,
  xrechnung_xml: FORMAT_LABEL.xrechnung,
};

/** Technischer Bezeichner -> Label; Unbekanntes bleibt, wie es ist. */
export function artifactKindLabel(kind: string): string {
  return ARTIFACT_KIND_LABEL[kind] ?? kind;
}

/**
 * Der Ausgabepfad in Worten (Spec 13, guidelines 019).
 *
 * Steht hier aus demselben Grund wie `ARTIFACT_KIND_LABEL`: Formular,
 * Finalisieren-Panel, Detailansicht und Download-Menue sind Client-Komponenten
 * und brauchen die Texte, aber weder Supabase noch zod. Ein Import aus
 * `draft/schema.ts` zoege die ganze Validierung ins Browser-Bundle.
 *
 * Die Formulierungen sind bewusst knapp und beschreiben die **Folge**, nicht
 * die Rechtslage: Spec 13 stellt ausdruecklich fest, dass die App nicht
 * entscheidet, ob der PDF-Pfad im Einzelfall zulaessig ist.
 */
export type OutputModeKey = "erechnung" | "pdf_only";

export const OUTPUT_MODE_LABEL: Record<OutputModeKey, string> = {
  erechnung: "E-Rechnung",
  pdf_only: "Sonstige Rechnung (nur PDF)",
};

export const OUTPUT_MODE_HINT: Record<OutputModeKey, string> = {
  erechnung:
    "ZUGFeRD-PDF mit eingebettetem XML und XRechnung-XML. Der Regelfall — im inländischen B2B ab 2028 durchgängig Pflicht.",
  pdf_only:
    "Nur das Beleg-PDF, ohne maschinenlesbares XML. Für Fälle ohne E-Rechnungspflicht, etwa Privatkunden. Ob das für diesen Empfänger zulässig ist, entscheiden Sie.",
};

export function isPdfOnly(outputMode: string): boolean {
  return outputMode === "pdf_only";
}

/** Technischer Wert -> Label; Unbekanntes faellt auf die E-Rechnung zurueck. */
export function outputModeLabel(outputMode: string): string {
  return OUTPUT_MODE_LABEL[isPdfOnly(outputMode) ? "pdf_only" : "erechnung"];
}

const FORMAT_EXTENSION: Record<ArtifactFormat, string> = {
  zugferd: "pdf",
  xrechnung: "xml",
};

/** Ein Query-Parameter ist externe Eingabe — hier wird er zu einem Typ. */
export function isArtifactFormat(value: unknown): value is ArtifactFormat {
  return typeof value === "string" && (ARTIFACT_FORMATS as readonly string[]).includes(value);
}

/**
 * Rechnungsnummer -> Dateiname.
 *
 * Die Nummer traegt ein pro Mandant konfigurierbares Praefix und ist damit
 * beeinflusst — sie geht nie ungefiltert in einen Dateinamen oder einen
 * `Content-Disposition`-Header. Alles ausserhalb der Allowlist wird ersetzt,
 * nicht entfernt: `RE/2026` und `RE-2026` sollen nicht beide zu `RE2026`
 * werden und im ZIP kollidieren.
 */
export function artifactFileName(number: string | null, format: ArtifactFormat): string {
  const base = (number ?? "rechnung").replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 80);
  return `${base === "" ? "rechnung" : base}.${FORMAT_EXTENSION[format]}`;
}

/** Dateiname des Sammel-Archivs: `rechnungen-2026-07-29.zip`. */
export function zipFileName(today: string): string {
  return `rechnungen-${today}.zip`;
}
