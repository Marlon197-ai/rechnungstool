"use server";

import { refresh } from "next/cache";

import { getSessionUser } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { getActiveOrg } from "@/lib/tenant/active-org";
import { validateIncomingInvoice } from "@/lib/incoming/stage";
import { checkRateLimit, INCOMING_VALIDATE_LIMIT } from "@/lib/rate-limit";

export type IncomingActionState = { status: "idle" | "success" | "error"; message: string | null };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * KoSIT-Pruefung erneut anstossen (Spec 18) — z. B. nachdem der Container
 * nicht erreichbar war (`validator_unavailable`). Der Beleg wird nicht neu
 * gespeichert; nur die `validation`-Befunde werden ersetzt.
 */
export async function revalidateIncomingInvoice(
  _prev: IncomingActionState,
  formData: FormData,
): Promise<IncomingActionState> {
  const user = await getSessionUser();
  const activeOrg = await getActiveOrg();
  if (!user || !activeOrg) {
    return { status: "error", message: "Nicht angemeldet. Bitte neu anmelden und erneut versuchen." };
  }

  const invoiceId = formData.get("invoiceId");
  if (typeof invoiceId !== "string" || !UUID.test(invoiceId)) {
    return { status: "error", message: "Kein Beleg ausgewählt." };
  }

  const limit = checkRateLimit(`incoming-validate:${user.id}`, INCOMING_VALIDATE_LIMIT);
  if (!limit.allowed) {
    return {
      status: "error",
      message: `Zu viele Prüfläufe in kurzer Folge. Bitte in ${limit.retryAfterSeconds} Sekunden erneut versuchen.`,
    };
  }

  const supabase = await createClient();
  const result = await validateIncomingInvoice(supabase, invoiceId, activeOrg.id);

  if (result.error) return { status: "error", message: result.error };

  refresh();
  return { status: "success", message: "Die Prüfung wurde erneut ausgeführt." };
}
