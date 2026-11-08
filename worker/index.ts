import { logImportEvent } from "@/lib/import/log";
import { ollamaConfigFromEnv, ping } from "@/lib/llm/ollama-client";

import { createWorkerClient, readWorkerEnv } from "./env";
import { claimAndProcess } from "./process";

/**
 * Der lokale Extraktions-Worker (guidelines 008).
 *
 * Er laeuft dort, wo auch Ollama laeuft, und **zieht** seine Arbeit: keine
 * eingehende Verbindung, kein offener Port, kein Tunnel. Genau das macht
 * guidelines 005 („Endpoint nicht oeffentlich erreichbar") einhaltbar, und
 * nebenbei entfaellt jede Serverless-Timeout-Frage — kein Request wartet auf
 * die Extraktion.
 *
 * Zwei Wege hinein, und beide werden gebraucht:
 *
 *  1. **Realtime** meldet neue und wieder freigegebene Jobs in Sekunden.
 *     Realtime ist aber eine *Benachrichtigung*, keine Warteschlange: Ein
 *     Ereignis, das waehrend eines Verbindungsabbruchs faellt, ist weg.
 *  2. **Die Aufraeum-Runde** faehrt periodisch dieselbe Abfrage, die der
 *     Claim benutzt. Sie holt nach, was Realtime verpasst hat, arbeitet den
 *     Rueckstand vom Start ab und gibt abgelaufene Leases wieder frei.
 *
 * Der Worker verarbeitet **einen Job zur Zeit**. Das ist keine Vereinfachung,
 * sondern die Hardware: Ein Pass belegt die GPU vollstaendig, zwei parallele
 * Laeufe waeren zusammen langsamer als nacheinander.
 */

const env = readWorkerEnv();
const supabase = createWorkerClient(env);
const ollama = ollamaConfigFromEnv();

/** Serialisiert die Arbeit — nur ein Job gleichzeitig. */
let running: Promise<void> = Promise.resolve();
let stopping = false;

/**
 * Sperrfrist je Job nach einem zurueckgestellten Lauf (Review 29.08.2026,
 * Befund S3).
 *
 * Ohne sie trug der Worker eine Schleife in sich: Ist Ollama nicht erreichbar,
 * gibt `process.ts` den Job sofort frei — `status = 'uploaded'`. Das ist ein
 * UPDATE an einer Tabelle, die dieser Prozess selbst abonniert hat, also kommt
 * es als Realtime-Ereignis zurueck, `enqueue` laeuft erneut, claimt, laedt die
 * Datei, rendert alle Seiten und scheitert wieder am selben fehlenden Dienst.
 * Serialisiert, aber unbegrenzt — und jede Runde kostet einen Storage-Download
 * und ein vollstaendiges PDF-Rendering.
 *
 * Die Sperrfrist bricht genau diese Rueckkopplung, ohne den schnellen Weg
 * aufzugeben: Die sofortige Freigabe bleibt (ein wieder laufendes Ollama soll
 * den Job nicht 15 Minuten Lease lang liegen lassen), nur *dieser* Prozess
 * fasst ihn eine Minute nicht mehr an. Danach holt ihn die Aufraeum-Runde.
 */
const DEFER_COOLDOWN_MS = 60_000;

const deferredUntil = new Map<string, number>();

/** Ist der Job gerade gesperrt? Abgelaufene Eintraege raeumt die Frage gleich mit weg. */
function isCoolingDown(jobId: string, now = Date.now()): boolean {
  const until = deferredUntil.get(jobId);
  if (until === undefined) return false;
  if (now < until) return true;
  deferredUntil.delete(jobId);
  return false;
}

function enqueue(jobId: string): void {
  if (stopping || isCoolingDown(jobId)) return;

  running = running.then(async () => {
    if (stopping) return;

    try {
      const outcome = await claimAndProcess(supabase, env, ollama, jobId);

      // `deferred` heisst: Der Job ist unveraendert zu tun, aber der Grund
      // seines Scheiterns liegt nicht an ihm (Ollama weg, Schreibfehler). Ein
      // sofortiger zweiter Anlauf traefe denselben Zustand.
      if (outcome === "deferred") {
        deferredUntil.set(jobId, Date.now() + DEFER_COOLDOWN_MS);
      }
    } catch (error) {
      // Ein unerwarteter Fehler darf die Schlange nicht abreissen lassen. Die
      // Meldung kann Dokumentinhalt tragen, deshalb geht nur die Klasse ins
      // Log — nicht der Text.
      logImportEvent({ event: "stage_failed", jobId });
      console.error(`[worker] unerwarteter Fehler: ${(error as Error).name}`);
      // Auch hier eine Sperrfrist: Ein Fehler, den niemand erwartet hat, kommt
      // beim naechsten Anlauf mit hoher Wahrscheinlichkeit wieder.
      deferredUntil.set(jobId, Date.now() + DEFER_COOLDOWN_MS);
    }
  });
}

/**
 * Die Menge, die dieser Worker bearbeiten darf.
 *
 * Dieselbe Bedingung wie in `claim_import_job` — bewusst doppelt: Hier
 * entscheidet sie, *wonach gesucht* wird, dort entscheidet sie **atomar**, wer
 * den Job bekommt. Ein Treffer hier ist eine Vermutung, kein Anspruch.
 *
 * Seit Spec 19 gehoeren beide Arten dazu (guidelines 027) — die Eingangsseite
 * aber nur mit `worker_route = 'full'`. Ohne Route weist der Claim den Job
 * ohnehin ab; ohne den Filter hier fragte der Worker bei jedem Durchlauf
 * erneut nach Jobs, die er nie bekommt (darunter jede XRechnung).
 */
async function sweep(): Promise<void> {
  // Abgelaufene Sperrfristen wegraeumen. `isCoolingDown` tut das nur fuer Jobs,
  // nach denen noch einmal gefragt wird — ein Job, der nie wiederkommt, bliebe
  // sonst als Eintrag in einem langlebigen Prozess stehen.
  const now = Date.now();
  for (const [jobId, until] of deferredUntil) {
    if (now >= until) deferredUntil.delete(jobId);
  }

  const staleBefore = new Date(Date.now() - env.leaseSeconds * 1000).toISOString();

  const { data, error } = await supabase
    .from("import_jobs")
    .select("id")
    .eq("file_type", "pdf")
    // Zwei `or`-Filter verknuepft PostgREST mit UND.
    .or("kind.eq.outgoing_draft,and(kind.eq.incoming_invoice,worker_route.eq.full)")
    .or(`status.eq.uploaded,and(status.eq.extracting,claimed_at.lt.${staleBefore})`)
    .order("created_at", { ascending: true })
    .limit(20);

  if (error || !data) return;

  for (const job of data) {
    enqueue(job.id);
  }
}

type JobEvent = {
  id?: string;
  status?: string;
  file_type?: string | null;
  kind?: string | null;
  worker_route?: string | null;
};

/** Dieselbe Menge wie in `sweep` und `claim_import_job`, fuer ein Realtime-Ereignis. */
function isWorkerJob(job: JobEvent): boolean {
  if (job.file_type !== "pdf") return false;
  return (
    job.kind === "outgoing_draft" ||
    (job.kind === "incoming_invoice" && job.worker_route === "full")
  );
}

async function main(): Promise<void> {
  console.log(`[worker] ${env.workerId} startet`);

  // Startcheck: Ohne Modell ist der Worker nutzlos, und das soll er beim Start
  // sagen und nicht erst beim ersten Job — sonst faellt es dem Nutzer als
  // haengender Import auf.
  if (!(await ping(ollama))) {
    console.error(
      `[worker] Ollama unter ${ollama.baseUrl} nicht erreichbar. ` +
        `Laeuft "ollama serve"? Der Worker wartet und versucht es weiter.`,
    );
  } else {
    console.log(
      `[worker] Ollama erreichbar, Bildmodell ${ollama.model}, Textmodell ${ollama.textModel ?? ollama.model}`,
    );
  }

  const channel = supabase
    .channel("import-jobs-worker")
    .on(
      "postgres_changes",
      { event: "INSERT", schema: "public", table: "import_jobs" },
      (payload) => {
        // Ein neuer Eingangs-Job hat nie eine Route (der Guard verbietet sie
        // beim Anlegen) — er kommt ueber das UPDATE, das sie setzt.
        const job = payload.new as JobEvent;
        if (isWorkerJob(job) && job.id) {
          enqueue(job.id);
        }
      },
    )
    .on(
      "postgres_changes",
      { event: "UPDATE", schema: "public", table: "import_jobs" },
      (payload) => {
        // Nur `uploaded` ist interessant — ein Retry, ein freigegebener Job
        // oder (Eingangsseite) die gerade gesetzte Route. Auf jedes UPDATE zu
        // reagieren hiesse, auf die eigenen Schreibzugriffe zu reagieren.
        const job = payload.new as JobEvent;
        if (isWorkerJob(job) && job.status === "uploaded" && job.id) {
          enqueue(job.id);
        }
      },
    )
    .subscribe((status) => {
      console.log(`[worker] Realtime: ${status}`);
    });

  await sweep();
  const timer = setInterval(() => void sweep(), env.sweepIntervalMs);

  const shutdown = async (): Promise<void> => {
    if (stopping) return;
    stopping = true;

    console.log("[worker] beendet sich, laufender Job wird abgewartet");
    clearInterval(timer);
    await running;
    await supabase.removeChannel(channel);
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}

main().catch((error: unknown) => {
  console.error(`[worker] Start fehlgeschlagen: ${(error as Error).message}`);
  process.exit(1);
});
