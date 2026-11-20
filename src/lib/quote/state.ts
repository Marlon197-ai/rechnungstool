import type { FormQuoteInput } from "@/lib/quote/form";

/**
 * Zustand des Angebotsformulars zwischen zwei Form Actions.
 *
 * Nicht in `actions.ts`: Aus einer `"use server"`-Datei duerfen nur
 * Async-Funktionen exportiert werden (siehe `src/lib/invoice/state.ts`).
 */
export type QuoteFormState = {
  status: "idle" | "success" | "error";
  message?: string;
  fieldErrors?: Record<string, string>;
  /** Rohwerte zurueck ans Formular, damit nach einem Fehler nichts verloren geht. */
  values?: FormQuoteInput;
};

export const initialQuoteFormState: QuoteFormState = { status: "idle" };
