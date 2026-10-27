import { createHash } from "node:crypto";

import { gateToken } from "@/lib/invoice/gate";
import { createClient } from "@/lib/supabase/server";

/**
 * Archivierung der finalisierten Artefakte in Supabase Storage.
 *
 * Der Upload laeuft ueber die **Session des Nutzers**, nicht ueber den
 * Service-Role-Key (`rules/security.md`): Die RLS-Policies auf
 * `storage.objects` sind damit im scharfen Einsatz und nicht nur Dekoration.
 * Ein Service-Role-Key im App-Pfad wuerde jede Mandantentrennung aushebeln,
 * sobald irgendwo ein Pfad falsch zusammengesetzt wird.
 *
 * Pfadschema — die Mandantentrennung haengt am ersten Segment, genau das
 * pruefen die Policies:
 *
 *   {organization_id}/{invoice_id}/zugferd.pdf
 *   {organization_id}/{invoice_id}/xrechnung.xml
 *
 * Bewusst **ohne** Rechnungsnummer: Der Pfad muss feststehen, bevor die Nummer
 * existiert — sie entsteht erst in `finalize_invoice`, und die Referenz wird
 * atomar mit ihr geschrieben (Immutability-Trigger laesst danach nichts mehr
 * zu). Der sprechende Dateiname beim Download kommt aus der Rechnungsnummer und
 * wird beim Ausliefern gesetzt (Spec 09).
 *
 * ## Warum jedes vorgefundene Objekt gegengeprueft wird
 *
 * Bis zum Review am 04.08.2026 galt ein „Objekt liegt schon da" pauschal als
 * Idempotenzfall. Das war eine Luecke: Die INSERT-Policy laesst jedes Mitglied
 * unter dem eigenen Mandanten schreiben, und wer den Pfad vorher belegt, haette
 * damit das Archiv bestimmt — ein nie geprueftes Dokument an der Stelle des
 * validierten, danach unveraenderbar. Die Policy verengt das seit
 * `spec07_artifact_path_hardening` auf festgeschriebene Rechnungen und zwei
 * erlaubte Dateinamen; hier kommt die zweite Schicht dazu: Ein vorhandenes
 * Objekt gilt nur dann als dasselbe, wenn es **byte-gleich** ist.
 *
 * Das kann diese Funktion verlangen, weil die Erzeugung byte-stabil ist
 * (Spec 06: fachliches Datum statt „jetzt", kein Zufall). Ein Unterschied ist
 * deshalb nie Rauschen, sondern immer ein Befund.
 */

export const ARTIFACT_BUCKET = "invoices";

export type ArtifactKind = "zugferd_pdf" | "xrechnung_xml";

/**
 * Welche Artefakte ein Ausgabepfad hinterlaesst (Spec 13, guidelines 019).
 *
 * Der Unterschied ist keine Optimierung, sondern eine Zusicherung: Fuer
 * `pdf_only` entsteht **kein** XML, also darf im Archiv auch keines liegen und
 * `artifact_xml_path` bleibt leer. Ein leerer Platzhalter waere die schlechteste
 * aller Antworten — ein Objekt, das behauptet, es gaebe eine maschinenlesbare
 * Fassung dieses Belegs.
 *
 * Die Liste steht hier und nicht beim Aufrufer, weil drei Stellen dieselbe
 * Antwort brauchen: Archivierung, Reparatur und die Frage, was ueberhaupt fehlt.
 */
export const ARTIFACTS_BY_OUTPUT_MODE = {
  erechnung: ["zugferd_pdf", "xrechnung_xml"],
  pdf_only: ["zugferd_pdf"],
} as const satisfies Record<string, readonly ArtifactKind[]>;

export function expectedArtifacts(outputMode: string): readonly ArtifactKind[] {
  return outputMode === "pdf_only"
    ? ARTIFACTS_BY_OUTPUT_MODE.pdf_only
    : ARTIFACTS_BY_OUTPUT_MODE.erechnung;
}

export type ArchivedArtifact = {
  kind: ArtifactKind;
  path: string;
  contentType: string;
  size: number;
  /**
   * `uploaded` — in diesem Lauf abgelegt.
   * `verified` — lag bereits byte-gleich vor (Idempotenz, nachgewiesen statt
   * angenommen).
   */
  state: "uploaded" | "verified";
};

/**
 * Im Archiv liegt etwas anderes, als dieser Beleg erzeugt.
 *
 * Eigene Klasse, weil der Aufrufer das anders behandeln muss als einen
 * Speicherfehler: Es ist kein Betriebsproblem, sondern ein Integritaetsbefund
 * an einem unveraenderbaren Datensatz.
 */
export class ArtifactMismatchError extends Error {}

const ARTIFACT_FILE: Record<ArtifactKind, string> = {
  zugferd_pdf: "zugferd.pdf",
  xrechnung_xml: "xrechnung.xml",
};

export function artifactPath(
  organizationId: string,
  invoiceId: string,
  kind: ArtifactKind,
): string {
  return `${organizationId}/${invoiceId}/${ARTIFACT_FILE[kind]}`;
}

type SupabaseClient = Awaited<ReturnType<typeof createClient>>;

type UploadInput = {
  /**
   * Bewusst hereingereicht statt hier erzeugt: Der Aufrufer haelt bereits einen
   * an dieselbe Sitzung gebundenen Client, und zwei Clients pro Anfrage waeren
   * zwei Gelegenheiten, an unterschiedlichen Sitzungen zu haengen.
   */
  supabase: SupabaseClient;
  organizationId: string;
  invoiceId: string;
  pdf: Uint8Array;
  /**
   * `null` heisst „dieser Beleg hat kein XML" (Spec 13, `pdf_only`) — nicht
   * „das XML fehlt noch". Deshalb ein ausdrueckliches `null` statt eines
   * leeren Strings: Ein leerer String waere ein Dokument mit null Bytes, und
   * das ist etwas anderes als kein Dokument.
   */
  xml: string | null;
};

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Welche Artefakte dieser Rechnung **nicht** im Archiv liegen.
 *
 * Bewusst nur eine Anwesenheitspruefung und keine Byte-Gegenprobe: Die waere
 * nur zu haben, indem beide Dokumente neu erzeugt werden (drei JVM-Prozesse und
 * ein PDF-Bau), und das auf einem Aufruf, der im Normalfall ein No-op ist. Die
 * Gegenprobe passiert dort, wo tatsaechlich geschrieben wird —
 * `archiveArtifacts`.
 */
export async function missingArtifacts(
  supabase: SupabaseClient,
  organizationId: string,
  invoiceId: string,
  expected: readonly ArtifactKind[],
): Promise<ArtifactKind[]> {
  const { data, error } = await supabase.storage
    .from(ARTIFACT_BUCKET)
    .list(`${organizationId}/${invoiceId}`);

  // Ein Fehler beim Auflisten ist kein Beleg fuer Abwesenheit. Beides als
  // „fehlt" zu behandeln wuerde eine Reparatur ausloesen, die dann am Upload
  // scheitert — die Meldung waere dieselbe, der Weg dahin teurer und
  // irrefuehrender.
  if (error) throw new Error(`Das Archiv liess sich nicht lesen: ${error.message}`);

  const present = new Set((data ?? []).map((entry) => entry.name));

  // Gefragt wird nur nach dem, was dieser Beleg ueberhaupt hat: Fuer `pdf_only`
  // ist ein fehlendes XML kein Befund, sondern der Normalzustand. Ohne diesen
  // Parameter meldete die Reparatur bei jedem Aufruf ein fehlendes Artefakt und
  // versuchte, es herzustellen — dauerhaft.
  return expected.filter((kind) => !present.has(ARTIFACT_FILE[kind]));
}

/** Ein archiviertes Objekt als Bytes — oder `null`, wenn es nicht da ist. */
async function readArtifact(
  supabase: SupabaseClient,
  path: string,
): Promise<Uint8Array | null> {
  const { data, error } = await supabase.storage.from(ARTIFACT_BUCKET).download(path);
  if (error || !data) return null;
  return new Uint8Array(await data.arrayBuffer());
}

/**
 * Legt beide Artefakte ab und liefert ihre Pfade.
 *
 * **Idempotent, und zwar nachweislich.** Ein zweiter Aufruf mit denselben Daten
 * ist kein Fehler — aber „dieselben Daten" wird geprueft, nicht unterstellt.
 * Liegt an einem Pfad etwas anderes, bricht der Vorgang mit
 * `ArtifactMismatchError` ab, statt ein fremdes Dokument als das eigene
 * auszugeben.
 *
 * `upsert: false` bleibt: Ueberschreiben waere auf Dateiebene genau der Bruch,
 * den der Immutability-Trigger auf der Rechnungszeile verhindert. Deshalb gibt
 * es auf `storage.objects` auch keine UPDATE- und keine DELETE-Policy.
 */
export async function archiveArtifacts({
  supabase,
  organizationId,
  invoiceId,
  pdf,
  xml,
}: UploadInput): Promise<ArchivedArtifact[]> {
  const targets: Array<{ kind: ArtifactKind; body: Uint8Array; contentType: string }> = [
    { kind: "zugferd_pdf", body: pdf, contentType: "application/pdf" },
  ];

  // Spec 13: Ohne XML wird genau **eine** Datei archiviert. Kein leerer
  // Platzhalter, kein Objekt mit null Bytes — was es nicht gibt, bekommt auch
  // keinen Pfad im Storage.
  if (xml !== null) {
    targets.push({
      kind: "xrechnung_xml",
      body: new TextEncoder().encode(xml),
      contentType: "application/xml",
    });
  }

  const archived: ArchivedArtifact[] = [];

  for (const target of targets) {
    const path = artifactPath(organizationId, invoiceId, target.kind);

    // Review B4: Die Storage-Policy nimmt ein Artefakt nur mit frischer
    // Reservierung derselben Person an, und die setzt allein dieser Serverpfad
    // (Gate). Vorher konnte jedes Mitglied den Archivpfad einer
    // festgeschriebenen Rechnung belegen, solange dort noch nichts lag. Der
    // erwartete Hash geht mit, damit ein untergeschobenes Objekt nachweisbar
    // bleibt.
    const { error: reserveError } = await supabase.rpc("reserve_invoice_artifact_upload", {
      p_invoice_id: invoiceId,
      p_kind: target.kind,
      p_sha256: digest(target.body),
      p_gate_token: gateToken(),
    });
    if (reserveError) {
      throw new Error(`Artefakt ${path} konnte nicht reserviert werden: ${reserveError.message}`);
    }

    const { error } = await supabase.storage.from(ARTIFACT_BUCKET).upload(path, target.body, {
      contentType: target.contentType,
      upsert: false,
    });

    let state: ArchivedArtifact["state"] = "uploaded";

    if (error) {
      // Es gibt genau einen harmlosen Grund, aus dem ein Upload scheitert: Das
      // Objekt liegt schon da. Ob das der Fall ist, wird nachgesehen statt aus
      // der Fehlermeldung gelesen — der Text ist ein Implementierungsdetail des
      // Dienstes, der Inhalt des Buckets ist die Tatsache.
      const stored = await readArtifact(supabase, path);
      if (!stored) {
        throw new Error(`Artefakt ${path} konnte nicht archiviert werden: ${error.message}`);
      }

      const expectedHash = digest(target.body);
      const storedHash = digest(stored);

      if (storedHash !== expectedHash) {
        throw new ArtifactMismatchError(
          `Im Archiv liegt unter ${path} ein anderes Dokument als das erzeugte ` +
            `(erwartet sha256 ${expectedHash}, vorgefunden ${storedHash}). ` +
            `Das Objekt wird nicht überschrieben; der Vorgang wurde abgebrochen.`,
        );
      }

      state = "verified";
    }

    archived.push({
      kind: target.kind,
      path,
      contentType: target.contentType,
      size: target.body.byteLength,
      state,
    });
  }

  return archived;
}

/**
 * Zeitlich begrenzter Lesezugriff auf ein archiviertes Artefakt.
 *
 * Der Bucket ist privat; ohne signierte URL kaeme man nur mit dem JWT im Header
 * heran, was ein `<embed src>` im Browser nicht kann. Die Gueltigkeit ist kurz
 * gehalten — die URL ist ein Zugriff, kein Besitz.
 *
 * Die Signatur entsteht **server-seitig aus der Session des Nutzers**: Storage
 * gibt sie nur aus, wenn die `select`-Policy auf `storage.objects` fuer diesen
 * Pfad greift (`rules/security.md`). Ein Service-Role-Key waere hier der Fehler
 * — er wuerde jede Signatur ausstellen, auch die auf einen fremden Mandanten.
 *
 * `downloadName` setzt `response-content-disposition: attachment`. Ohne ihn
 * oeffnet der Browser das PDF inline (Vorschau), mit ihm laedt er es unter
 * sprechendem Namen herunter — derselbe Pfad, zwei Absichten.
 */
export async function signedArtifactUrl(
  path: string,
  expiresInSeconds = 300,
  downloadName?: string,
): Promise<string | null> {
  const supabase = await createClient();

  const { data, error } = await supabase.storage
    .from(ARTIFACT_BUCKET)
    .createSignedUrl(path, expiresInSeconds, downloadName ? { download: downloadName } : undefined);

  return error || !data ? null : data.signedUrl;
}
