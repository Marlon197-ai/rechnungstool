import { cache } from "react";
import type { User } from "@supabase/supabase-js";
import { createClient } from "@/lib/supabase/server";

/**
 * Der verifizierte Nutzer der laufenden Anfrage.
 *
 * `supabase.auth.getUser()` fragt jedes Mal den Auth-Server — es liest nicht
 * nur das Cookie. Ohne Deduplizierung kostet ein Seitenaufruf deshalb so viele
 * Roundtrips, wie ihn Stellen brauchen: Layout, Seite und jede Server Action
 * fragen sonst einzeln nach demselben Nutzer.
 *
 * `cache()` aus React haelt das Ergebnis fuer die Dauer **einer** Anfrage fest.
 * Das ist kein Caching ueber Anfragen hinweg und keine Abschwaechung der
 * Pruefung: Innerhalb einer Anfrage kann sich die Sitzung nicht aendern, und
 * ueber Anfragen hinweg wird unveraendert jedes Mal verifiziert.
 */
export const getSessionUser = cache(async (): Promise<User | null> => {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  return user;
});
