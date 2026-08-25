"use server";

import { refresh } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { getActiveOrg } from "@/lib/tenant/active-org";
import {
  profilePatchSchema,
  violatesSmallBusinessRule,
  SMALL_BUSINESS_NOTE_REQUIRED,
  type ProfileFieldName,
} from "@/lib/profile/schema";
import type { ProfileFormState } from "@/lib/profile/state";

// Achtung: Aus einer "use server"-Datei darf ausschliesslich Async-Funktionen
// exportiert werden. Ein exportierter Wert wuerde zur Server-Referenz und beim
// Rendern aufgerufen ("Server Functions cannot be called during initial
// render") — der Initial-State liegt deshalb in state.ts.

/** Die Textfelder des Formulars. `is_small_business` fehlt bewusst: Der Schalter
 *  wird nicht als Text gelesen, sondern unten aus An-/Abwesenheit abgeleitet. */
const TEXT_FIELDS = [
  "legal_name",
  "address_line1",
  "address_line2",
  "postal_code",
  "city",
  "country_code",
  "vat_id",
  "tax_number",
  "seller_contact_name",
  "seller_contact_phone",
  "seller_contact_email",
  "invoice_prefix",
  "small_business_note",
] as const satisfies readonly ProfileFieldName[];

/**
 * Speichert die Verkaeufer-Stammdaten des aktiven Mandanten.
 *
 * Server Actions sind per POST direkt erreichbar, nicht nur ueber das Formular
 * (Next.js Data-Security-Guide) — deshalb wird hier unabhaengig von der UI
 * authentifiziert, der Mandant server-seitig aufgeloest und zusaetzlich zur RLS
 * explizit auf dessen `organization_id` gefiltert.
 */
export async function updateProfile(
  _prev: ProfileFormState,
  formData: FormData,
): Promise<ProfileFormState> {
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
        "Kein Mandant aktiv. Bitte die Seite neu laden — ohne Mandant lassen sich keine Stammdaten speichern.",
    };
  }

  // Nur die Felder einsammeln, die wirklich im Request standen.
  //
  // Ein fehlendes Feld heisst "unveraendert", nicht "geleert". Vorher schrieb
  // die Action immer die vollstaendige Zeile: Wer den Kleinunternehmer-Schalter
  // ausmachte, verlor damit seinen selbst formulierten §19-Hinweis, weil die
  // Textarea dann gar nicht mehr gerendert wird und der Wert als leer ankam.
  const raw: Partial<Record<ProfileFieldName, string>> = {};

  for (const name of TEXT_FIELDS) {
    const value = formData.get(name);
    // FormData kann File liefern; alles ausser String zaehlt als nicht erfasst.
    if (typeof value === "string") raw[name] = value;
  }

  const parsed = profilePatchSchema.safeParse({
    ...raw,
    // Der Schalter ist immer Teil des Formulars: Das Formular setzt den Wert
    // beim Absenden aus seinem State ("on"/"off"), nicht ueber ein Feld im DOM
    // (Begruendung in profile-form.tsx). Alles ausser "on" heisst hier "aus" —
    // nie "unveraendert".
    is_small_business: formData.get("is_small_business") === "on",
  });

  if (!parsed.success) {
    const fieldErrors: Partial<Record<ProfileFieldName, string>> = {};

    for (const issue of parsed.error.issues) {
      const key = issue.path[0];
      // Erste Meldung je Feld gewinnt — mehrere Hinweise am selben Feld sind
      // fuer den Nutzer nur Rauschen.
      if (typeof key === "string" && !(key in fieldErrors)) {
        fieldErrors[key as ProfileFieldName] = issue.message;
      }
    }

    return {
      status: "error",
      message: "Bitte die markierten Felder korrigieren.",
      fieldErrors,
      values: raw,
    };
  }

  // Der gespeicherte Stand — gebraucht fuer die §19-Regel, die sich auf die
  // Zeile bezieht und nicht auf den Request.
  const { data: current } = await supabase
    .from("profiles")
    .select("is_small_business, small_business_note")
    .eq("organization_id", activeOrg.id)
    .maybeSingle();

  if (!current) {
    return {
      status: "error",
      message:
        "Zu diesem Mandanten existiert kein Profil. Bitte die Seite neu laden.",
      values: raw,
    };
  }

  // Wie die Zeile nach dem Schreiben aussaehe. Nur so ist die Regel richtig:
  // Wer den Modus einschaltet, ohne einen Hinweis mitzuschicken, hat ihn
  // vielleicht laengst gespeichert — dann fehlt nichts.
  const effective = { ...current, ...parsed.data };

  if (violatesSmallBusinessRule(effective)) {
    return {
      status: "error",
      message: "Bitte die markierten Felder korrigieren.",
      fieldErrors: { small_business_note: SMALL_BUSINESS_NOTE_REQUIRED },
      values: raw,
    };
  }

  const { data, error } = await supabase
    .from("profiles")
    .update(parsed.data)
    .eq("organization_id", activeOrg.id)
    .select("organization_id")
    .maybeSingle();

  if (error) {
    return {
      status: "error",
      message:
        "Die Stammdaten konnten nicht gespeichert werden. Bitte erneut versuchen.",
      values: raw,
    };
  }

  if (!data) {
    // RLS haette einen fremden Mandanten ohnehin abgewiesen; hier bleibt der
    // Fall "Profilzeile fehlt" (z. B. Org ohne Bootstrap).
    return {
      status: "error",
      message:
        "Zu diesem Mandanten existiert kein Profil. Bitte die Seite neu laden.",
      values: raw,
    };
  }

  // Die Readiness-Anzeige rendert server-seitig — ohne Refresh zeigte sie nach
  // dem Speichern den alten Stand.
  refresh();

  return { status: "success", message: "Stammdaten gespeichert." };
}
