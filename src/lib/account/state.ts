/**
 * State fuer `useActionState` in Lösch-Dialog und Statusseite.
 *
 * Eigene Datei und nicht in actions.ts: Aus einem "use server"-Modul darf nur
 * Async-Funktionen exportiert werden — ein exportierter Wert wuerde dort zur
 * Server-Referenz und beim Rendern aufgerufen.
 */
export type DeletionActionState = {
  status: "idle" | "error";
  message?: string;
};

export const initialDeletionActionState: DeletionActionState = { status: "idle" };
