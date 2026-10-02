/**
 * Was eine hochgeladene Datei ist, und wo sie hinkommt.
 *
 * Reines, framework-freies Modul: kein Supabase, kein `next/*`. Es beantwortet
 * drei Fragen, die alle **vor** dem ersten Schreibzugriff geklaert sein
 * muessen — und ist deshalb ohne laufende App pruefbar.
 *
 *   1. Ist das ueberhaupt eine erlaubte Datei? (`detectFileType`)
 *   2. Wie heisst sie, ohne dass der Name etwas anrichtet? (`sanitizeFilename`)
 *   3. Wohin gehoert sie? (`sourcePath`)
 *
 * `rules/security.md`: „Allowlist: nur PDF und Markdown. Pruefung server-seitig,
 * nicht nur ueber die Dateiendung."
 */

import type { Database } from "@/lib/supabase/types";

export type ImportFileType = Database["public"]["Enums"]["import_file_type"];

/**
 * Obergrenze fuer eine Quelldatei.
 *
 * Bewusst unter dem Bucket-Limit von 25 MiB (Spec 07): Ein Upload soll an
 * dieser Stelle mit einer verstaendlichen Meldung scheitern und nicht erst bei
 * Storage mit einem Transportfehler. Eine Rechnung, die groesser ist, ist keine
 * Rechnung mehr — sie ist ein Scan-Stapel, und der ist ausdruecklich nicht im
 * MVP (Backlog: Batch-Import).
 */
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

export const FILE_TYPE_LABEL: Record<ImportFileType, string> = {
  pdf: "PDF",
  markdown: "Markdown",
  xml: "XML",
};

/**
 * Signaturen, die wir *benennen* koennen, wenn jemand sie hochlaedt.
 *
 * Sie sind **nicht** die Sicherheitspruefung — die steht weiter unten und ist
 * eine Allowlist. Diese Liste existiert nur, damit die Fehlermeldung „Das
 * sieht nach einem Word-Dokument aus" statt „Unbekanntes Format" sagen kann.
 * Eine Deny-Liste als Schutz waere der klassische Fehler: Sie ist immer
 * unvollstaendig.
 */
const KNOWN_BINARY: Array<{ bytes: number[]; label: string }> = [
  { bytes: [0x50, 0x4b, 0x03, 0x04], label: "ZIP-basiertes Format (z. B. .docx oder .xlsx)" },
  { bytes: [0xd0, 0xcf, 0x11, 0xe0], label: "aeltere Office-Datei (.doc/.xls)" },
  { bytes: [0x4d, 0x5a], label: "ausfuehrbare Windows-Datei (.exe)" },
  { bytes: [0x7f, 0x45, 0x4c, 0x46], label: "ausfuehrbare Linux-Datei (ELF)" },
  { bytes: [0x89, 0x50, 0x4e, 0x47], label: "PNG-Bild" },
  { bytes: [0xff, 0xd8, 0xff], label: "JPEG-Bild" },
  { bytes: [0x1f, 0x8b], label: "gzip-Archiv" },
];

/** `%PDF-` — laut PDF-Spezifikation die ersten fuenf Bytes der Datei. */
const PDF_MAGIC = [0x25, 0x50, 0x44, 0x46, 0x2d];

export type DetectionResult =
  | { ok: true; fileType: ImportFileType }
  | { ok: false; reason: string };

function startsWith(bytes: Uint8Array, prefix: number[]): boolean {
  if (bytes.length < prefix.length) return false;
  return prefix.every((byte, index) => bytes[index] === byte);
}

/**
 * Bestimmt den Dateityp **am Inhalt**.
 *
 * PDF ist an seiner Signatur erkennbar. Markdown ist es nicht — Markdown ist
 * Text, und Text hat keine Signatur. Die Pruefung ist deshalb notgedrungen
 * asymmetrisch, und genau das ist hier die ehrliche Formulierung:
 *
 *   - PDF  → `%PDF-` an Position 0.
 *   - Markdown → decodierbar als UTF-8 **und** frei von Steuerzeichen ausser
 *     Tab/CR/LF. Ein NUL-Byte schliesst jede Binaerdatei aus, und praktisch
 *     jedes Binaerformat traegt eines in den ersten Kilobytes.
 *
 * Die Dateiendung geht in diese Entscheidung **nicht** ein. Sie ist der Teil
 * der Eingabe, den ein Angreifer am billigsten faelscht.
 */
export function detectFileType(bytes: Uint8Array): DetectionResult {
  if (bytes.length === 0) {
    return { ok: false, reason: "Die Datei ist leer." };
  }

  if (bytes.byteLength > MAX_UPLOAD_BYTES) {
    return {
      ok: false,
      reason: `Die Datei ist groesser als ${Math.floor(MAX_UPLOAD_BYTES / (1024 * 1024))} MB.`,
    };
  }

  if (startsWith(bytes, PDF_MAGIC)) {
    return { ok: true, fileType: "pdf" };
  }

  const known = KNOWN_BINARY.find((candidate) => startsWith(bytes, candidate.bytes));
  if (known) {
    return {
      ok: false,
      reason: `Das sieht nach einem anderen Format aus (${known.label}). Erlaubt sind nur PDF und Markdown.`,
    };
  }

  if (!isPlausibleText(bytes)) {
    return {
      ok: false,
      reason: "Das ist weder ein PDF noch eine Textdatei. Erlaubt sind nur PDF und Markdown.",
    };
  }

  return { ok: true, fileType: "markdown" };
}

/**
 * Text im Sinne dieser Allowlist: gueltiges UTF-8 ohne Steuerzeichen.
 *
 * `TextDecoder` mit `fatal: true` wirft bei ungueltigen Sequenzen — das ist
 * hier die eigentliche Pruefung und nicht ein Nebeneffekt. Anschliessend
 * bleiben nur noch die Steuerzeichen, die in einer Textdatei nichts zu suchen
 * haben; ein NUL-Byte allein erledigt schon fast jedes Binaerformat.
 */
function isPlausibleText(bytes: Uint8Array): boolean {
  let text: string;

  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return false;
  }

  return !/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(text);
}

/**
 * Dateiname -> anzeigbarer, ungefaehrlicher Name.
 *
 * Der Name kommt aus dem Multipart-Body und ist damit frei waehlbar. Er wird
 * an zwei Stellen gefaehrlich: als Pfadbestandteil (`../../`) und in einem
 * `Content-Disposition`-Header (Zeilenumbruch). Beides erledigt die Allowlist
 * unten, die — wie in `artifacts.ts` — **ersetzt statt entfernt**, damit zwei
 * verschiedene Namen nicht zufaellig derselbe werden.
 *
 * Der sanitisierte Name landet trotzdem nicht im Storage-Pfad; dort steht ein
 * fester Name (siehe `sourcePath`). Er ist reine Anzeige.
 */
export function sanitizeFilename(raw: string | null | undefined): string {
  const segments = (raw ?? "").split(/[/\\]/);

  const base = (segments[segments.length - 1] ?? "")
    .replace(/[^A-Za-z0-9._-]/g, "-")
    .replace(/^\.+/, "-")
    .slice(0, 120);

  return base === "" || base === "-" ? "quelldatei" : base;
}

const SOURCE_FILE: Record<ImportFileType, string> = {
  pdf: "quelle.pdf",
  markdown: "quelle.md",
  // Spec 18: XRechnung (CII/UBL) als reines XML. Die Storage-Policy
  // `invoice_import_sources_insert` kennt genau diese drei Namen.
  xml: "quelle.xml",
};

export const SOURCE_CONTENT_TYPE: Record<ImportFileType, string> = {
  pdf: "application/pdf",
  markdown: "text/markdown",
  xml: "application/xml",
};

/**
 * Storage-Pfad der Quelldatei:
 *
 *   {organization_id}/imports/{job_id}/quelle.pdf
 *
 * Drei Eigenschaften, alle beabsichtigt:
 *
 *  - **Erstes Segment ist die `organization_id`** — damit greifen die Policies
 *    aus Spec 07 (`private.is_member_path`) unveraendert, und es entsteht keine
 *    zweite Zugriffsflaeche neben der, die schon geprueft ist.
 *  - **Der Dateiname ist fest**, nicht der hochgeladene. Ein vom Nutzer
 *    beeinflusster String kommt damit gar nicht erst in die Naehe eines Pfads.
 *  - **Die `job_id` trennt zwei Uploads**, auch wenn beide gleich heissen.
 */
export function sourcePath(
  organizationId: string,
  jobId: string,
  fileType: ImportFileType,
): string {
  return `${organizationId}/imports/${jobId}/${SOURCE_FILE[fileType]}`;
}

/**
 * Ist das der Pfad, den dieser Job haben darf? (Review 29.08.2026, Befund S1)
 *
 * `source_path` ist eine **Spalte, die der Nutzer schreiben kann**: Die Policy
 * `import_jobs_all` gibt jedem Mitglied volles Schreibrecht auf die Jobs seines
 * Mandanten, PostgREST ist direkt erreichbar, und der Uebergangs-Trigger prueft
 * nur den Status. Der Worker faehrt mit dem Service-Role-Key und wird von
 * keiner Storage-Policy gebremst — er wuerde also jeden Pfad laden, der in der
 * Zeile steht, auch den eines fremden Mandanten.
 *
 * Deshalb wird der Pfad nicht benutzt, sondern **nachgerechnet**: Er ergibt
 * sich vollstaendig aus `organization_id`, `id` und `file_type` und ist damit
 * keine Eingabe, sondern eine Ableitung. Ein Vergleich statt einer Pruefung —
 * es gibt nichts zu erlauben, es gibt nur einen einzigen richtigen Wert.
 *
 * Die zweite Haelfte steht in der Datenbank (Migration `spec10_source_path_guard`):
 * Code allein reicht hier nicht, weil PostgREST an ihm vorbeigeht.
 */
export function isExpectedSourcePath(job: {
  id: string;
  organization_id: string;
  file_type: ImportFileType | null;
  source_path: string | null;
}): boolean {
  if (!job.source_path || !job.file_type) return false;
  return job.source_path === sourcePath(job.organization_id, job.id, job.file_type);
}
