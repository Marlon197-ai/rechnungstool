import { createClient } from "@/lib/supabase/server";
import { ARTIFACT_BUCKET } from "@/lib/invoice/archive";
import {
  extractionSchema,
  fieldConfidenceSchema,
  type ExtractionResult,
  type FieldConfidenceMap,
} from "@/lib/import/extraction";
import type { Tables } from "@/lib/supabase/types";

/**
 * Einen Import-Job zum Review laden (Spec 11).
 *
 * Das Modul beantwortet zwei Fragen, die beide server-seitig bleiben müssen:
 * **welcher Job** (RLS plus expliziter Mandantenfilter) und **wie kommt die
 * Quelldatei in den Browser**.
 */

export type ImportJobRow = Tables<"import_jobs">;

/**
 * Gültigkeit der signierten Quell-URL.
 *
 * Kurz, aber lang genug für ein Review: Die URL wird beim Rendern erzeugt und
 * sofort geladen. Zehn Minuten decken auch ein langsam ladendes PDF und einen
 * Reload ab, ohne dass ein weitergegebener Link lange nutzbar bliebe. Dieselbe
 * Größenordnung wie beim Download in Spec 09 — dort 60 s, hier länger, weil
 * der Viewer die Datei nicht einmal, sondern über die Sitzung hinweg braucht.
 */
export const SOURCE_URL_TTL_SECONDS = 600;

export type LoadedJob = {
  job: ImportJobRow;
  /** Nur bei `extracted` gesetzt — sonst gibt es nichts zu prüfen. */
  extraction: ExtractionResult | null;
  confidence: FieldConfidenceMap | null;
  /** Signierte URL der Quelldatei, oder `null`, wenn sie fehlt. */
  sourceUrl: string | null;
};

/**
 * Lädt Job, Extraktionsergebnis und eine signierte URL auf die Quelle.
 *
 * **Die Signatur entsteht aus der Session des Nutzers.** Supabase stellt eine
 * signierte URL nur aus, wenn die RLS den Zugriff auf das Objekt erlaubt —
 * die Mandantentrennung hängt damit an derselben Policy wie jeder andere
 * Zugriff und nicht an einer Prüfung in dieser Funktion. Ein fremder Job
 * liefert hier bereits `null`, weil die Zeile gar nicht erst gefunden wird.
 *
 * **Warum das Ergebnis zod-validiert wird**, obwohl es aus der eigenen
 * Datenbank kommt: Es stammt mittelbar aus einer hochgeladenen Datei und liegt
 * als `jsonb`. Ein Cast würde einen unvollständigen oder veralteten Datensatz
 * als geprüft durchreichen — und das Review baut auf genau dieser Struktur auf.
 */
export async function loadImportJob(
  jobId: string,
  organizationId: string,
): Promise<LoadedJob | null> {
  const supabase = await createClient();

  // Zusätzlich zur RLS explizit auf den Mandanten filtern (Defense in Depth).
  const { data: job } = await supabase
    .from("import_jobs")
    .select("*")
    .eq("id", jobId)
    .eq("organization_id", organizationId)
    // Eingangsbelege haben ihr eigenes Review (`/eingang`, guidelines 027).
    .eq("kind", "outgoing_draft")
    .maybeSingle();

  if (!job) return null;

  const parsedExtraction = extractionSchema.safeParse(job.extraction_result);
  const parsedConfidence = fieldConfidenceSchema.safeParse(job.field_confidence);

  let sourceUrl: string | null = null;

  if (job.source_path) {
    const { data } = await supabase.storage
      .from(ARTIFACT_BUCKET)
      .createSignedUrl(job.source_path, SOURCE_URL_TTL_SECONDS);

    sourceUrl = data?.signedUrl ?? null;
  }

  return {
    job,
    extraction: parsedExtraction.success ? parsedExtraction.data : null,
    confidence: parsedConfidence.success ? parsedConfidence.data : null,
    sourceUrl,
  };
}
