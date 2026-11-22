/**
 * Zustaende der Versand-Aktionen (Spec 24). Nicht in `actions.ts`: Aus einer
 * `"use server"`-Datei duerfen nur Async-Funktionen exportiert werden.
 */
export type MailSettingsState = {
  status: "idle" | "success" | "error";
  message?: string;
  fieldErrors?: Record<string, string>;
  values?: Record<string, string>;
};

export const initialMailSettingsState: MailSettingsState = { status: "idle" };

export type MailtoResult =
  | { status: "ok"; href: string; truncated: boolean; downloadHref: string }
  | { status: "error"; message: string };
