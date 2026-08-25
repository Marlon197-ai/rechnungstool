"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { DELETION_STATUS_PATH } from "@/lib/account/grace";
import {
  deletionCancelSchema,
  deletionRequestSchema,
} from "@/lib/account/schemas";
import type { DeletionActionState } from "@/lib/account/state";

/**
 * Loeschantrag stellen (Spec 14, guidelines 020).
 *
 * Die Action schreibt **nur** `user_id`. Antragszeitpunkt, Faelligkeit und
 * Status kommen aus der Datenbank: Das Spaltenrecht laesst nichts anderes zu,
 * und der Trigger setzt die Termine ohnehin selbst. Eine uebernommene Sitzung
 * kann die Karenzfrist damit nicht verkuerzen — was hier stuende, waere egal.
 *
 * Server Actions sind per POST direkt erreichbar, nicht nur ueber das Formular
 * (Next.js Data-Security-Guide) — deshalb wird hier unabhaengig von der UI
 * authentifiziert.
 */
export async function requestAccountDeletion(
  _prev: DeletionActionState,
  formData: FormData,
): Promise<DeletionActionState> {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return {
      status: "error",
      message: "Nicht angemeldet. Bitte neu anmelden und erneut versuchen.",
    };
  }

  const parsed = deletionRequestSchema.safeParse({
    acknowledged: formData.get("acknowledged"),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: parsed.error.issues[0]?.message ?? "Ungültige Eingabe.",
    };
  }

  const { error } = await supabase
    .from("deletion_requests")
    .insert({ user_id: user.id });

  // 23505: Es gibt bereits einen offenen Antrag (Teilindex
  // `deletion_requests_open_uq`). Das ist kein Fehler, sondern genau die
  // zugesagte Idempotenz — ein zweiter Antrag erzeugt keine zweite Zeile und
  // verschiebt vor allem die Faelligkeit des ersten nicht nach hinten.
  if (error && error.code !== "23505") {
    return {
      status: "error",
      message:
        "Der Löschantrag konnte nicht gespeichert werden. Bitte erneut versuchen.",
    };
  }

  // Ohne `refresh()` bleibt die Shell auf ihrem alten Stand: Ein `redirect()`
  // in einer Server Action navigiert client-seitig, und der App Router
  // behaelt dabei das gemeinsame Layout — die Statusseite erschiene dann mit
  // einer Hauptnavigation, die der Proxy sofort wieder abweist. Beim harten
  // Neuladen war es richtig, im Klickpfad nicht (Visual Loop 13.08.2026).
  refresh();
  redirect(DELETION_STATUS_PATH);
}

/**
 * Widerruf bis zur Ausfuehrung (Spec 14).
 *
 * Erlaubt ist der Wechsel `pending -> cancelled`, mehr nicht: Policy und
 * Trigger lassen keinen anderen Uebergang zu, und `executed` ist aus einer
 * Nutzersitzung ueberhaupt nicht erreichbar.
 */
export async function cancelAccountDeletion(
  _prev: DeletionActionState,
  formData: FormData,
): Promise<DeletionActionState> {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return {
      status: "error",
      message: "Nicht angemeldet. Bitte neu anmelden und erneut versuchen.",
    };
  }

  const parsed = deletionCancelSchema.safeParse({
    requestId: formData.get("requestId"),
  });

  if (!parsed.success) {
    return {
      status: "error",
      message: parsed.error.issues[0]?.message ?? "Ungültige Eingabe.",
    };
  }

  const { data, error } = await supabase
    .from("deletion_requests")
    .update({ status: "cancelled" })
    .eq("id", parsed.data.requestId)
    .eq("user_id", user.id)
    .eq("status", "pending")
    .select("id");

  if (error) {
    return {
      status: "error",
      message:
        "Der Widerruf konnte nicht gespeichert werden. Bitte erneut versuchen.",
    };
  }

  // Keine Zeile heisst nicht "Fehler", sondern "nichts mehr zu widerrufen":
  // Der Antrag ist bereits ausgefuehrt oder war schon widerrufen. Beides ist
  // eine Aussage, keine Panne — die Statusseite zeigt danach den wahren Stand.
  if (!data || data.length === 0) {
    return {
      status: "error",
      message:
        "Zu diesem Konto ist kein offener Löschantrag mehr vorhanden. Bitte die Seite neu laden.",
    };
  }

  // Spiegelbildlich zum Antrag: Nach dem Widerruf muss die Navigation wieder
  // da sein, und auch das entscheidet die Shell, nicht die Seite.
  refresh();
  redirect("/dashboard");
}
