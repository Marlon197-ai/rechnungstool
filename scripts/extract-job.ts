/**
 * Verarbeitet einen wartenden PDF-Job — mit der Session eines Nutzers.
 *
 *   npx tsx scripts/extract-job.ts <job-id> <email>
 *
 * **Was das ist und was nicht.** Es ist genau die Arbeit, die der Worker tut
 * (Storage-Pull → Seitenbilder → Ollama → zod → Confidence → zurückschreiben),
 * aber **ohne** Claim, Lease und Realtime — und unter der RLS eines echten
 * Nutzers statt mit dem Service-Role-Key. Damit ist es **kein** Ersatz für den
 * Worker-Nachweis (guidelines 008): Wer prüfen will, ob der Worker läuft, muss
 * den Worker laufen lassen.
 *
 * Wofür es da ist: Das Review (Spec 11) braucht einen Job mit echten
 * Markierungen — `pass_mismatch` samt zweitem Kandidaten entsteht nur im
 * LLM-Pfad. Diese Daten von Hand zu erfinden hieße, das Confirm-Gate gegen
 * ausgedachte Eingaben zu prüfen statt gegen die, die im Betrieb auftreten.
 *
 * Voraussetzung: `ollama serve` läuft.
 */

import { createServerClient } from "@supabase/ssr";

import { loadEnv, requireE2EPassword } from "./load-env";
import { AUTH_COOKIE_OPTIONS } from "@/lib/supabase/cookie-options";
import { ARTIFACT_BUCKET } from "@/lib/invoice/archive";
import { extractInvoice, extractOptionsFromEnv } from "@/lib/llm/extract";
import { ollamaConfigFromEnv, ping } from "@/lib/llm/ollama-client";
import { renderPdfPages } from "../worker/render";

loadEnv();

const [, , jobId, email] = process.argv;
const PASSWORD = requireE2EPassword();

async function main(): Promise<void> {
  if (!jobId || !email) {
    console.error("Aufruf: npx tsx scripts/extract-job.ts <job-id> <email>");
    process.exitCode = 1;
    return;
  }

  const jar = new Map<string, string>();
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      cookieOptions: AUTH_COOKIE_OPTIONS,
      cookies: {
        getAll: () => [...jar].map(([name, value]) => ({ name, value })),
        setAll: (list) => list.forEach(({ name, value }) => jar.set(name, value)),
      },
    },
  );

  const { error: authError } = await supabase.auth.signInWithPassword({
    email,
    password: PASSWORD,
  });
  if (authError) throw new Error(`Anmeldung fehlgeschlagen: ${authError.message}`);

  const { data: job } = await supabase
    .from("import_jobs")
    .select("id, organization_id, source_path, status, file_type")
    .eq("id", jobId)
    .maybeSingle();

  if (!job) throw new Error("Job nicht gefunden (oder kein Zugriff).");
  if (job.file_type !== "pdf") throw new Error(`Job ist ${job.file_type}, nicht pdf.`);
  if (!job.source_path) throw new Error("Job hat keine Quelldatei.");

  const config = ollamaConfigFromEnv();
  if (!(await ping(config))) throw new Error(`Ollama unter ${config.baseUrl} nicht erreichbar.`);

  console.log(`Job ${job.id} · Modell ${config.model}`);

  await supabase.from("import_jobs").update({ status: "extracting" }).eq("id", job.id);

  const { data: file, error: downloadError } = await supabase.storage
    .from(ARTIFACT_BUCKET)
    .download(job.source_path);

  if (downloadError || !file) throw new Error("Quelldatei nicht lesbar.");

  const images = await renderPdfPages(new Uint8Array(await file.arrayBuffer()));
  console.log(`${images.length} Seite(n) gerendert, Extraktion läuft …`);

  const outcome = await extractInvoice(config, images, extractOptionsFromEnv(), (event) =>
    console.log(`  Pass ${event.pass}, Versuch ${event.attempt + 1}`),
  );

  if (!outcome.ok) {
    await supabase
      .from("import_jobs")
      .update({
        status: "failed",
        error_text: "Aus diesem Dokument liessen sich keine verwertbaren Daten lesen.",
      })
      .eq("id", job.id);

    console.error(`Extraktion gescheitert: ${outcome.reason}`);
    process.exitCode = 1;
    return;
  }

  const { error: writeError } = await supabase
    .from("import_jobs")
    .update({
      status: "extracted",
      extraction_result: outcome.result,
      field_confidence: outcome.confidence,
      error_text: null,
    })
    .eq("id", job.id)
    .eq("organization_id", job.organization_id);

  if (writeError) throw new Error(`Rückschreiben fehlgeschlagen: ${writeError.message}`);

  const marked = Object.entries(outcome.confidence).filter(([, e]) => e.level === "unsure");
  const withAlternative = marked.filter(([, e]) => typeof e.alternative === "string");

  console.log(
    `\nFertig: ${outcome.metrics.passes} Pässe, ` +
      `${Math.round(outcome.metrics.durationMs / 1000)} s, ` +
      `${marked.length} Felder markiert, davon ${withAlternative.length} mit zweitem Kandidaten.`,
  );

  for (const [field, entry] of withAlternative.slice(0, 8)) {
    console.log(`  ${field}: Kandidat "${entry.alternative}"`);
  }
}

main().catch((error: unknown) => {
  console.error(`\nAbbruch: ${(error as Error).message}\n`);
  process.exitCode = 1;
});
