import { createClient } from "@/lib/supabase/server";
import type { Tables } from "@/lib/supabase/types";
import { getActiveOrg } from "@/lib/tenant/active-org";

/**
 * Gemeinsamer Einstieg der Form Actions fuer Belege (Rechnung, Angebot).
 *
 * Liegt bewusst *nicht* in einer `"use server"`-Datei: Jeder Export dort wird
 * zur per POST aufrufbaren Server-Funktion. Diese Helfer sind interne
 * Bausteine, keine Endpunkte.
 *
 * Der Mandant wird server-seitig aufgeloest, nie aus dem Formular genommen;
 * jede Abfrage danach filtert zusaetzlich zur RLS explizit auf ihn
 * (Defense in Depth).
 */

export type FormContext = {
  supabase: Awaited<ReturnType<typeof createClient>>;
  organizationId: string;
  profile: Tables<"profiles">;
};

export type FormContextError = { status: "error"; message: string };

/** Authentifizierung + Mandant + Profil in einem Schritt. */
export async function resolveFormContext(): Promise<FormContext | FormContextError> {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return {
      status: "error",
      message: "Nicht angemeldet. Bitte neu anmelden und erneut speichern.",
    };
  }

  const activeOrg = await getActiveOrg();

  if (!activeOrg) {
    return {
      status: "error",
      message:
        "Kein Mandant aktiv. Bitte die Seite neu laden — ohne Mandant lässt sich kein Beleg anlegen.",
    };
  }

  const { data: profile, error } = await supabase
    .from("profiles")
    .select("*")
    .eq("organization_id", activeOrg.id)
    .maybeSingle();

  if (error || !profile) {
    return {
      status: "error",
      message: "Zu diesem Mandanten existiert kein Profil. Bitte die Seite neu laden.",
    };
  }

  return { supabase, organizationId: activeOrg.id, profile };
}

export function isContextError(
  value: FormContext | FormContextError,
): value is FormContextError {
  return "status" in value;
}

/**
 * zod-Pfad -> Formularfeldname. `["lines", 0, "quantity"]` wird zu
 * `"lines[0].quantity"`, `["buyer", "name"]` zu `"buyerName"`.
 */
export function fieldNameFromPath(path: readonly PropertyKey[]): string | null {
  if (path.length === 0) return null;

  const [head, ...rest] = path;

  if (head === "lines") {
    const [index, field] = rest;
    if (typeof index === "number" && typeof field === "string") {
      return `lines[${index}].${field}`;
    }
    return "lines";
  }

  if (head === "buyer" && typeof rest[0] === "string") {
    return `buyer${rest[0][0].toUpperCase()}${rest[0].slice(1)}`;
  }

  return typeof head === "string" ? head : null;
}
