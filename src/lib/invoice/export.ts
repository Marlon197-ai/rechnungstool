import JSZip from "jszip";

import {
  ARTIFACT_BUCKET,
  artifactReferenceHashes,
  confirmMatchingArtifact,
  decideArtifact,
  digest,
  logArtifactEvent,
  type ArtifactKind,
} from "@/lib/invoice/archive";
import {
  ARTIFACT_FORMATS,
  artifactFileName,
  FORMAT_LABEL,
  type ArtifactFormat,
} from "@/lib/invoice/artifacts";
import { createClient } from "@/lib/supabase/server";

/**
 * Ausliefern der archivierten Artefakte (Spec 09). **Server-only** —
 * `createClient` liest Cookies. Das reine Format-Vokabular steht in
 * `artifacts.ts` und ist von dort auch im Browser benutzbar.
 *
 * Zwei Wege, ein Bestand:
 *
 *  - **Einzeln** ueber eine kurzlebige Signed URL — der Browser laedt direkt
 *    bei Storage, die Bytes laufen nicht durch die App.
 *  - **Als ZIP** ueber diesen Prozess, weil ein Archiv aus mehreren Objekten
 *    nun einmal an einer Stelle zusammengesetzt werden muss.
 *
 * Beide Wege benutzen die **Session des Nutzers**, nicht den Service-Role-Key
 * (`rules/security.md`): Die RLS auf `storage.objects` entscheidet, was
 * herauskommt. Ein vergessener Pfadfilter ist damit kein Datenleck, sondern ein
 * leeres Ergebnis.
 */

/**
 * Obergrenze fuer eine Sammel-Anforderung.
 *
 * Die Auswahl passiert je Seite, und eine Seite hat `PAGE_SIZE` Zeilen — die
 * Grenze ist also grosszuegig und trotzdem eine Grenze. Sie steht hier, damit
 * ein handgeschriebener POST nicht den ganzen Mandanten in einen Request zieht.
 */
export const MAX_EXPORT_ROWS = 200;

/** Eine Rechnung, so wie der Export sie braucht. */
export type ExportTarget = {
  id: string;
  number: string | null;
  issueDate: string;
  pdfPath: string | null;
  xmlPath: string | null;
  /** Spec 13: `pdf_only` hat kein XML — und zwar bewusst, nicht versehentlich. */
  outputMode: string;
};

export function artifactPathFor(target: ExportTarget, format: ArtifactFormat): string | null {
  return format === "zugferd" ? target.pdfPath : target.xmlPath;
}

/**
 * Fuehrt dieser Beleg das Format ueberhaupt?
 *
 * Der Unterschied zu „der Pfad ist leer" ist der ganze Punkt (Spec 13): Ein
 * fehlendes XML an einer `pdf_only`-Rechnung ist kein Ausfall, ueber den der
 * Nutzer unterrichtet werden muesste, sondern die Eigenschaft, die er selbst
 * gewaehlt hat. Ein „übersprungen"-Vermerk waere hier eine Fehlmeldung.
 */
export function carriesFormat(target: ExportTarget, format: ArtifactFormat): boolean {
  return format !== "xrechnung" || target.outputMode !== "pdf_only";
}

/**
 * Das gepackte Archiv.
 *
 * `skipped` ist kein Nebenprodukt, sondern Teil des Ergebnisses: Wenn ein
 * Artefakt nicht lesbar ist, soll der Nutzer ein Archiv mit dem Rest bekommen
 * **und** erfahren, was fehlt — ein stillschweigend unvollstaendiges ZIP waere
 * die schlechtere Antwort.
 */
export type InvoiceZip = {
  bytes: Uint8Array;
  fileCount: number;
  skipped: string[];
};

/**
 * Baut ein ZIP mit den Formaten, die die jeweilige Rechnung fuehrt — beide bei
 * einer E-Rechnung, nur das PDF bei `pdf_only` (Spec 13).
 *
 * Die Bytes kommen unveraendert aus dem Storage — nicht neu erzeugt. Ab dem
 * Finalisieren gilt ausschliesslich, was archiviert wurde (Spec 07); ein
 * frisch erzeugtes Dokument waere ein anderes Dokument, auch wenn es
 * byte-gleich waere.
 *
 * Review A-M1: In das ZIP kommt nur, was nachweislich die Rechnung ist — die
 * bestaetigte Pruefsumme, oder (noch unbestaetigt) eine Pruefsumme aus einer
 * Reservierung des Servers, die dabei bestaetigt wird. Neu erzeugt wird hier
 * bewusst nicht: bis zu `MAX_EXPORT_ROWS` Belege je Anfrage. Alles andere
 * steht unter `skipped`; der Einzelabruf prueft und repariert es.
 */
export async function buildInvoiceZip(targets: ExportTarget[], organizationId: string): Promise<InvoiceZip> {
  const supabase = await createClient();
  const zip = new JSZip();

  const { data: confirmationRows, error: confirmationError } = await supabase
    .from("invoice_artifact_confirmations")
    .select("invoice_id, kind, sha256")
    .in(
      "invoice_id",
      targets.map((target) => target.id),
    );
  if (confirmationError) throw new Error("Die Archiv-Bestaetigungen liessen sich nicht lesen.");
  const confirmed = new Map(
    (confirmationRows ?? []).map((row) => [`${row.invoice_id}/${row.kind}`, row.sha256] as const),
  );

  const used = new Set<string>();
  const skipped: string[] = [];
  let fileCount = 0;

  for (const target of targets) {
    for (const format of ARTIFACT_FORMATS) {
      // Fuer eine PDF-only-Rechnung enthaelt das Archiv nur das PDF (Spec 13).
      // Das steht nicht unter `skipped`: Es wurde nichts uebersprungen.
      if (!carriesFormat(target, format)) continue;

      const path = artifactPathFor(target, format);

      if (!path) {
        skipped.push(`${target.number ?? target.id} (${FORMAT_LABEL[format]})`);
        continue;
      }

      const { data, error } = await supabase.storage.from(ARTIFACT_BUCKET).download(path);

      if (error || !data) {
        skipped.push(`${target.number ?? target.id} (${FORMAT_LABEL[format]})`);
        continue;
      }

      const bytes = new Uint8Array(await data.arrayBuffer());
      const kind: ArtifactKind = format === "zugferd" ? "zugferd_pdf" : "xrechnung_xml";
      const verdict = await verifyForZip(supabase, organizationId, target.id, kind, digest(bytes), confirmed);
      if (!verdict) {
        skipped.push(`${target.number ?? target.id} (${FORMAT_LABEL[format]})`);
        continue;
      }

      zip.file(uniqueName(used, artifactFileName(target.number, format)), bytes, {
        // Festes Datum statt `new Date()`: Dieselbe Auswahl soll dasselbe
        // Archiv ergeben. Das Ausstellungsdatum ist dabei der fachlich
        // richtige Zeitstempel — denselben traegt das PDF selbst (Spec 06,
        // Byte-Stabilitaet).
        date: new Date(`${target.issueDate}T00:00:00Z`),
      });

      fileCount += 1;
    }
  }

  const bytes = await zip.generateAsync({ type: "uint8array" });

  return { bytes, fileCount, skipped };
}

/**
 * Review A-M1: Darf dieses Objekt in das ZIP? Nur bei bestaetigter oder
 * reservierungsgleicher Pruefsumme. Keine Neuerzeugung (siehe oben).
 */
async function verifyForZip(
  supabase: Awaited<ReturnType<typeof createClient>>,
  organizationId: string,
  invoiceId: string,
  kind: ArtifactKind,
  observed: string,
  confirmed: ReadonlyMap<string, string>,
): Promise<boolean> {
  const confirmedHash = confirmed.get(`${invoiceId}/${kind}`);
  if (confirmedHash) {
    if (confirmedHash === observed) return true;
    logArtifactEvent({ code: "artifact_mismatch_blocked", organizationId, invoiceId, kind });
    return false;
  }

  const decision = decideArtifact({
    storedHash: observed,
    refs: await artifactReferenceHashes(supabase, invoiceId, kind),
  });
  if (decision.action !== "confirm") return false;

  await confirmMatchingArtifact(supabase, organizationId, invoiceId, kind, decision.sha256);
  return true;
}

/**
 * Haelt Dateinamen im Archiv eindeutig.
 *
 * Rechnungsnummern sind pro Mandant eindeutig, die *sanitisierte* Fassung ist
 * es nicht zwingend. Ein zweiter gleicher Name wuerde im ZIP den ersten
 * ueberschreiben — genau das darf bei Belegen nicht passieren.
 */
function uniqueName(used: Set<string>, name: string): string {
  if (!used.has(name)) {
    used.add(name);
    return name;
  }

  const dot = name.lastIndexOf(".");
  const base = dot === -1 ? name : name.slice(0, dot);
  const extension = dot === -1 ? "" : name.slice(dot);

  let counter = 2;
  let candidate = `${base}-${counter}${extension}`;
  while (used.has(candidate)) {
    counter += 1;
    candidate = `${base}-${counter}${extension}`;
  }

  used.add(candidate);
  return candidate;
}
