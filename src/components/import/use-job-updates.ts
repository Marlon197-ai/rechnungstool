"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

import { createRealtimeClient } from "@/lib/supabase/realtime";

/**
 * Live-Status der Import-Jobs (Spec 11, guidelines 003).
 *
 * Der Hook lädt die Server Component neu, sobald sich an `import_jobs` etwas
 * ändert. Er transportiert **keine Daten** aus dem Realtime-Payload in die
 * Oberfläche — das ist Absicht:
 *
 *  - Die Seite hat ihre Daten schon server-seitig geholt, unter RLS und mit
 *    dem gleichen Mandantenfilter wie alles andere. Ein zweiter Datenpfad über
 *    den WebSocket wäre ein zweiter Ort, an dem sich die Sichtbarkeitsregeln
 *    unterscheiden könnten.
 *  - Realtime meldet hier nur „etwas hat sich bewegt". Was daraus folgt,
 *    entscheidet der Server beim Nachladen.
 *
 * **Der Fallback ist kein Gürtel-und-Hosenträger.** Das gespiegelte
 * Access-Token läuft ab (~1 h), und ein WebSocket kann abreißen, ohne dass es
 * jemand merkt. Solange ein Job läuft, wird deshalb zusätzlich in einem ruhigen
 * Takt nachgeladen. Fällt Realtime aus, verlängert sich die Reaktionszeit — sie
 * verschwindet nicht.
 */

/** Takt des Fallbacks, solange ein Job läuft. */
const FALLBACK_INTERVAL_MS = 5_000;

export function useJobUpdates({
  accessToken,
  organizationId,
  active,
}: {
  /** Kurzlebiges Access-Token, server-seitig gespiegelt. */
  accessToken: string | null;
  organizationId: string;
  /** Läuft gerade ein Job? Ohne das ruht der Fallback. */
  active: boolean;
}): void {
  const router = useRouter();

  useEffect(() => {
    if (!accessToken) return;

    const supabase = createRealtimeClient(accessToken);

    const channel = supabase
      .channel(`import-jobs-${organizationId}`)
      .on(
        "postgres_changes",
        {
          event: "*",
          schema: "public",
          table: "import_jobs",
          // Serverseitiger Filter — spart Ereignisse anderer Mandanten. Die
          // eigentliche Absicherung ist trotzdem die RLS: Realtime prüft jede
          // Änderung gegen den Nutzer im Token, dieser Filter ist nur der
          // grobe Vorschnitt.
          filter: `organization_id=eq.${organizationId}`,
        },
        () => router.refresh(),
      )
      .subscribe();

    return () => {
      void supabase.removeChannel(channel);
    };
  }, [accessToken, organizationId, router]);

  useEffect(() => {
    if (!active) return;

    const timer = setInterval(() => router.refresh(), FALLBACK_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [active, router]);
}
