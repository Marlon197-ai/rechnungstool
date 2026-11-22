import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { hostname } from "node:os";

import { loadEnv } from "../scripts/load-env";
import type { Database } from "@/lib/supabase/types";

/**
 * Die Umgebung des Workers — und die eine Ausnahme, die er darstellt.
 *
 * `rules/security.md` verbietet den Service-Role-Key im **App-Pfad**. Der
 * Worker ist kein App-Pfad: Er ist ein eigenstaendiger Prozess, laeuft dort, wo
 * auch Ollama laeuft (guidelines 008), und hat keine Nutzersession, ueber die
 * eine RLS greifen koennte — er zieht Jobs ueber Mandantengrenzen hinweg.
 * Diese Ausnahme ist vom Nutzer am 29.07.2026 ausdruecklich bestaetigt worden
 * und in `rules/security.md` nachgetragen.
 *
 * Was daraus folgt, steht hier und nicht nur in der Spec:
 *
 *  - Der Key liegt **ausschliesslich** in der Worker-Umgebung. Er hat in
 *    `.env.local` der App nichts zu suchen und darf niemals mit einem
 *    `NEXT_PUBLIC_`-Praefix existieren — der landete im Browser-Bundle.
 *  - Weil die RLS den Worker nicht bremst, muss **er selbst** die
 *    Mandantentrennung einhalten: Jeder Schreibzugriff filtert zusaetzlich auf
 *    die `organization_id` des geclaimten Jobs (siehe `process.ts`).
 *  - Der Key wird nie geloggt und nie in eine Fehlermeldung geschrieben.
 */

export type WorkerEnv = {
  supabaseUrl: string;
  serviceRoleKey: string;
  /** Identifiziert diesen Prozess in `claimed_by`. */
  workerId: string;
  /** Lease-Dauer in Sekunden; danach ist ein Job wieder claimbar. */
  leaseSeconds: number;
  /** Abstand der Aufraeum-Runde (verpasste Events, abgelaufene Leases). */
  sweepIntervalMs: number;
  /** Rohwert von `INCOMING_FOLDERS` (Spec 25); geparst wird in `folders-config.ts`. */
  incomingFolders: string | undefined;
  /** Ob das Gate-Secret `incoming_checks` gesetzt ist; der Wert selbst bleibt in der Umgebung. */
  incomingGateSecretSet: boolean;
};

export function readWorkerEnv(): WorkerEnv {
  loadEnv(".env.worker");
  loadEnv(".env");

  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim();
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();

  if (!supabaseUrl) {
    throw new Error("NEXT_PUBLIC_SUPABASE_URL fehlt in der Worker-Umgebung.");
  }

  if (!serviceRoleKey) {
    // Der Hinweis nennt den Namen der Variablen, nie einen Wert.
    throw new Error(
      "SUPABASE_SERVICE_ROLE_KEY fehlt. Der Worker braucht ihn, weil er Jobs " +
        "ueber Mandantengrenzen zieht; er gehoert in .env.worker und nirgendwo sonst.",
    );
  }

  return {
    supabaseUrl,
    serviceRoleKey,
    workerId: process.env.WORKER_ID?.trim() || `${hostname()}-${process.pid}`,
    leaseSeconds: Number(process.env.WORKER_LEASE_SECONDS ?? 0) || 900,
    sweepIntervalMs: Number(process.env.WORKER_SWEEP_MS ?? 0) || 30_000,
    incomingFolders: process.env.INCOMING_FOLDERS,
    incomingGateSecretSet: Boolean(process.env.INCOMING_CHECKS_GATE_SECRET?.trim()),
  };
}

/**
 * Der Supabase-Client des Workers.
 *
 * `persistSession: false` und `autoRefreshToken: false`: Es gibt keine Session,
 * die zu halten waere — der Key *ist* die Identitaet. Ohne diese Optionen legt
 * der Client einen Refresh-Timer an, der den Prozess am Beenden hindert.
 */
export function createWorkerClient(env: WorkerEnv): SupabaseClient<Database> {
  return createClient<Database>(env.supabaseUrl, env.serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}
