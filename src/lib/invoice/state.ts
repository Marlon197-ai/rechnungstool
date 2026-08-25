import type { FormInvoiceInput } from "@/lib/invoice/adapters/form";

/**
 * Zustand des Rechnungsformulars zwischen zwei Form Actions.
 *
 * Liegt bewusst *nicht* in `actions.ts`: Aus einer `"use server"`-Datei darf nur
 * Async-Funktionen exportiert werden. Ein exportierter Wert wird dort zur
 * Server-Referenz und beim Rendern aufgerufen ("Server Functions cannot be
 * called during initial render"). Der Fehler ist in Spec 04 einmal aufgetreten
 * und weder von `typecheck` noch `lint` noch `build` gefunden worden.
 */

/**
 * Fehlerschluessel. Kopffelder heissen wie im Formular, Positionsfehler tragen
 * ihren Index (`lines[0].quantity`), damit die UI direkt ans Feld verweisen kann.
 */
export type InvoiceFieldError = string;

export type InvoiceFormState = {
  status: "idle" | "success" | "error";
  message?: string;
  fieldErrors?: Record<InvoiceFieldError, string>;
  /**
   * Rohwerte zurueck ans Formular. React setzt ein Formular nach einer Form
   * Action automatisch zurueck — ohne das faellt nach einem Validierungsfehler
   * jede nicht kontrollierte Eingabe auf den gespeicherten Stand zurueck
   * (derselbe Bug wie in Spec 04).
   */
  values?: FormInvoiceInput;
  /** Nach `createDraft` die ID des angelegten Entwurfs — die UI navigiert dorthin. */
  invoiceId?: string;
};

export const initialInvoiceFormState: InvoiceFormState = { status: "idle" };
