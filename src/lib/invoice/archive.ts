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
 *
 * ## Bestaetigte Pruefsumme (Review A-M1, 23.11.2026)
 *
 * Die Reservierung oeffnet den Pfad fuer die **reservierende Person** —
 * auch fuer deren eigenen Upload am Server vorbei. Deshalb gilt ein Objekt im
 * Archiv erst dann als die Rechnung, wenn seine Pruefsumme **bestaetigt** ist
 * (`invoice_artifact_confirmations`, nur ueber das Gate). Bestaetigt wird nur,
 * was zu einer Reservierung des Servers passt. Ein fremdes Objekt wird
 * markiert (`quarantine_invoice_artifact`), entfernt und durch das erzeugte
 * ersetzt; die Datenbank laesst das nur fuer Objekte zu, die in einem
 * Reservierungsfenster entstanden sind — der Altbestand bleibt unberuehrbar.
 * Ausgeliefert wird nur Bestaetigtes (`ensureArtifact` in `finalize.ts`).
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
   * `repaired` — lag als fremdes Objekt vor und wurde ersetzt (Review A-M1).
   */
  state: "uploaded" | "verified" | "repaired";
  /** Die bestaetigte Pruefsumme (Review A-M1). */
  sha256: string;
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
  /** Nur diese Artefakte (Review A-M1: Pruefung je Artefakt). Ohne: alle. */
  kinds?: readonly ArtifactKind[];
};

export function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

/**
 * Review A-M1: ein Ereignis rund um die Integritaet des Archivs. Nur Codes und
 * Kennungen — nie Pfade mit Inhalt, nie Dokumentbytes.
 */
export function logArtifactEvent(entry: {
  code:
    | "artifact_confirmed"
    | "artifact_quarantined"
    | "artifact_repaired"
    | "artifact_mismatch_blocked"
    | "artifact_legacy_mismatch"
    | "artifact_integrity_failed";
  organizationId: string;
  invoiceId: string;
  kind: ArtifactKind;
}): void {
  console.info(JSON.stringify({ scope: "artifact", ...entry }));
}

// ---------------------------------------------------------------------------
// Review A-M1: Entscheidung, Referenz, Bestaetigung
// ---------------------------------------------------------------------------

export type ArtifactDecision =
  | { action: "confirm"; sha256: string }
  | { action: "regenerate" }
  | { action: "archive" }
  | { action: "block_legacy" };

/**
 * Was mit einem (noch nicht bestaetigten) Archiv-Objekt geschieht.
 *
 * - Passt es zu einer Reservierung des Servers, ist es dessen Dokument →
 *   bestaetigen, ohne neu zu erzeugen.
 * - Sonst braucht es die Neuerzeugung (`regeneratedHash`). Danach:
 *   - Altbestand (keine Reservierung) mit abweichendem Objekt → **sperren**.
 *     Eine Abweichung kann dort auch ein geaenderter Generator sein; das
 *     Original wird nie automatisch ersetzt (GoBD).
 *   - alles andere → `archiveArtifacts` (ablegen, gegenpruefen, fremdes Objekt
 *     ersetzen, bestaetigen).
 */
export function decideArtifact(input: {
  storedHash: string | null;
  refs: readonly string[];
  regeneratedHash?: string;
}): ArtifactDecision {
  const { storedHash, refs, regeneratedHash } = input;
  if (storedHash && refs.includes(storedHash)) return { action: "confirm", sha256: storedHash };
  if (regeneratedHash === undefined) return { action: "regenerate" };
  if (refs.length === 0 && storedHash && storedHash !== regeneratedHash) return { action: "block_legacy" };
  return { action: "archive" };
}

/** Die bestaetigte Pruefsumme eines Artefakts — oder `null`. */
export async function confirmedArtifactHash(
  supabase: SupabaseClient,
  invoiceId: string,
  kind: ArtifactKind,
): Promise<string | null> {
  const { data, error } = await supabase
    .from("invoice_artifact_confirmations")
    .select("sha256")
    .eq("invoice_id", invoiceId)
    .eq("kind", kind)
    .maybeSingle();
  if (error) throw new Error("Die Archiv-Bestaetigung liess sich nicht lesen.");
  return data?.sha256 ?? null;
}

/** Die Pruefsummen, die der Server je fuer dieses Artefakt reserviert hat. */
export async function artifactReferenceHashes(
  supabase: SupabaseClient,
  invoiceId: string,
  kind: ArtifactKind,
): Promise<string[]> {
  const { data, error } = await supabase.rpc("invoice_artifact_reference_hashes", {
    p_invoice_id: invoiceId,
    p_kind: kind,
  });
  if (error) throw new Error("Die Archiv-Referenz liess sich nicht lesen.");
  return data ?? [];
}

async function confirmArtifact(
  supabase: SupabaseClient,
  invoiceId: string,
  kind: ArtifactKind,
  sha256: string,
): Promise<void> {
  const { error } = await supabase.rpc("confirm_invoice_artifact", {
    p_invoice_id: invoiceId,
    p_kind: kind,
    p_sha256: sha256,
    p_gate_token: gateToken(),
  });
  if (error) throw new Error(`Artefakt konnte nicht bestaetigt werden: ${error.message}`);
}

/**
 * Bestaetigt ein Objekt, das zu einer Reservierung passt (Review A-M1). Fuer
 * Aufrufer ausserhalb von `archiveArtifacts` — dort, wo das Objekt schon
 * nachweislich vom Server stammt.
 */
export async function confirmMatchingArtifact(
  supabase: SupabaseClient,
  organizationId: string,
  invoiceId: string,
  kind: ArtifactKind,
  sha256: string,
): Promise<void> {
  await confirmArtifact(supabase, invoiceId, kind, sha256);
  logArtifactEvent({ code: "artifact_confirmed", organizationId, invoiceId, kind });
}


/** Ein archiviertes Objekt als Bytes — oder `null`, wenn es nicht da ist. */
export async function readArtifact(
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
  kinds,
}: UploadInput): Promise<ArchivedArtifact[]> {
  const all: Array<{ kind: ArtifactKind; body: Uint8Array; contentType: string }> = [
    { kind: "zugferd_pdf", body: pdf, contentType: "application/pdf" },
  ];

  // Spec 13: Ohne XML wird genau **eine** Datei archiviert. Kein leerer
  // Platzhalter, kein Objekt mit null Bytes — was es nicht gibt, bekommt auch
  // keinen Pfad im Storage.
  if (xml !== null) {
    all.push({
      kind: "xrechnung_xml",
      body: new TextEncoder().encode(xml),
      contentType: "application/xml",
    });
  }

  const targets = kinds ? all.filter((target) => kinds.includes(target.kind)) : all;
  const archived: ArchivedArtifact[] = [];

  for (const target of targets) {
    const path = artifactPath(organizationId, invoiceId, target.kind);

    const expectedHash = digest(target.body);
    let state: ArchivedArtifact["state"] | "foreign" = await placeArtifact(supabase, path, invoiceId, target);

    if (state === "foreign") {
      // Review A-M1: Ein fremdes Objekt liegt am Pfad. Die Datenbank prueft,
      // ob es markiert werden darf (nicht bestaetigt, nicht vom Server
      // erzeugt, in einem Reservierungsfenster entstanden); erst dann oeffnet
      // sie das Loeschen — fuer 10 Minuten und nur dieser Sitzung.
      const stored = await readArtifact(supabase, path);
      const observed = stored ? digest(stored) : null;
      const { error: flagError } = observed
        ? await supabase.rpc("quarantine_invoice_artifact", {
            p_invoice_id: invoiceId,
            p_kind: target.kind,
            p_observed_sha256: observed,
            p_gate_token: gateToken(),
          })
        : { error: { message: "Objekt nicht lesbar" } };

      if (flagError) {
        logArtifactEvent({ code: "artifact_mismatch_blocked", organizationId, invoiceId, kind: target.kind });
        throw new ArtifactMismatchError(
          `Im Archiv liegt unter ${path} ein anderes Dokument als das erzeugte ` +
            `(erwartet sha256 ${expectedHash}, vorgefunden ${observed ?? "unlesbar"}). ` +
            `Es lässt sich nicht automatisch ersetzen; der Vorgang wurde abgebrochen.`,
        );
      }
      logArtifactEvent({ code: "artifact_quarantined", organizationId, invoiceId, kind: target.kind });

      await supabase.storage.from(ARTIFACT_BUCKET).remove([path]);

      // Genau ein zweiter Versuch: Schiebt jemand sofort wieder unter, bleibt
      // es beim Abbruch — ohne Bestaetigung wird das Objekt nie ausgeliefert.
      const second = await placeArtifact(supabase, path, invoiceId, target);
      if (second === "foreign") {
        logArtifactEvent({ code: "artifact_mismatch_blocked", organizationId, invoiceId, kind: target.kind });
        throw new ArtifactMismatchError(
          `Im Archiv liegt unter ${path} erneut ein anderes Dokument als das erzeugte. ` +
            `Der Vorgang wurde abgebrochen; das Dokument wird nicht ausgeliefert.`,
        );
      }
      state = "repaired";
      logArtifactEvent({ code: "artifact_repaired", organizationId, invoiceId, kind: target.kind });
    }

    await confirmArtifact(supabase, invoiceId, target.kind, expectedHash);

    archived.push({
      kind: target.kind,
      path,
      contentType: target.contentType,
      size: target.body.byteLength,
      state,
      sha256: expectedHash,
    });
  }

  return archived;
}

/**
 * Reservieren, ablegen, bei vorhandenem Objekt gegenpruefen.
 * `foreign` heisst: Am Pfad liegt ein anderes Dokument.
 */
async function placeArtifact(
  supabase: SupabaseClient,
  path: string,
  invoiceId: string,
  target: { kind: ArtifactKind; body: Uint8Array; contentType: string },
): Promise<"uploaded" | "verified" | "foreign"> {
  // Review B4: Die Storage-Policy nimmt ein Artefakt nur mit frischer
  // Reservierung derselben Person an, und die setzt allein dieser Serverpfad
  // (Gate). Der erwartete Hash geht mit — er ist die Referenz, gegen die das
  // Archiv spaeter gehalten wird (Review A-M1).
  const expectedHash = digest(target.body);
  const { error: reserveError } = await supabase.rpc("reserve_invoice_artifact_upload", {
    p_invoice_id: invoiceId,
    p_kind: target.kind,
    p_sha256: expectedHash,
    p_gate_token: gateToken(),
  });
  if (reserveError) {
    throw new Error(`Artefakt ${path} konnte nicht reserviert werden: ${reserveError.message}`);
  }

  const { error } = await supabase.storage.from(ARTIFACT_BUCKET).upload(path, target.body, {
    contentType: target.contentType,
    upsert: false,
  });
  if (!error) return "uploaded";

  // Es gibt genau einen harmlosen Grund, aus dem ein Upload scheitert: Das
  // Objekt liegt schon da. Ob das der Fall ist, wird nachgesehen statt aus
  // der Fehlermeldung gelesen — der Inhalt des Buckets ist die Tatsache.
  const stored = await readArtifact(supabase, path);
  if (!stored) {
    throw new Error(`Artefakt ${path} konnte nicht archiviert werden: ${error.message}`);
  }
  return digest(stored) === expectedHash ? "verified" : "foreign";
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
