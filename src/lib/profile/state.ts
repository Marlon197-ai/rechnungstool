import type { ProfileFieldName } from "@/lib/profile/schema";

/**
 * State fuer useActionState im Stammdaten-Formular.
 *
 * Bewusst eine eigene Datei und nicht in actions.ts: aus einem "use server"-
 * Modul darf nur Async-Funktionen exportiert werden. Ein exportierter Wert
 * wird dort zur Server-Referenz und beim Rendern aufgerufen.
 */
export type ProfileFormState = {
  status: "idle" | "success" | "error";
  /** Formularweite Meldung (Erfolg oder Fehler ohne Feldbezug). */
  message?: string;
  /** Server-seitige Validierungsfehler, jeweils am betroffenen Feld. */
  fieldErrors?: Partial<Record<ProfileFieldName, string>>;
  /**
   * Die eingereichten Rohwerte, nur im Fehlerfall gesetzt.
   *
   * React setzt ein Formular nach einer Form Action automatisch zurueck.
   * Ohne diesen Rueckweg fielen die nicht kontrollierten Felder auf den
   * gespeicherten Stand zurueck — die Eingaben des Nutzers waeren nach einem
   * einzigen Validierungsfehler verloren, und die Fehlermeldung zeigte auf
   * einen Wert, der gar nicht mehr im Feld steht.
   */
  values?: Partial<Record<ProfileFieldName, string>>;
};

export const initialProfileFormState: ProfileFormState = { status: "idle" };
