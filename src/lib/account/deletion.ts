import { cache } from "react";
import { getSessionUser } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";

/** Der offene Loeschantrag, so viel wie die Oberflaeche davon braucht. */
export type PendingDeletion = {
  id: string;
  requestedAt: string;
  scheduledFor: string;
};

/**
 * Der offene Loeschantrag des angemeldeten Nutzers — oder `null`.
 *
 * `cache()`: Shell und Seite fragen beide danach, und beide sollen dieselbe
 * Antwort sehen. Ueber Anfragen hinweg wird nichts gehalten.
 *
 * Zusaetzlich zur RLS explizit auf `user_id` gefiltert (Defense in Depth,
 * Next.js Data-Security-Guide). Eine fremde Zeile kaeme hier gar nicht an.
 */
export const getPendingDeletion = cache(async (): Promise<PendingDeletion | null> => {
  const user = await getSessionUser();
  if (!user) return null;

  const supabase = await createClient();

  const { data } = await supabase
    .from("deletion_requests")
    .select("id, requested_at, scheduled_for")
    .eq("user_id", user.id)
    .eq("status", "pending")
    .maybeSingle();

  if (!data) return null;

  return {
    id: data.id,
    requestedAt: data.requested_at,
    scheduledFor: data.scheduled_for,
  };
});
