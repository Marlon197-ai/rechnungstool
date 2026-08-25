import { z } from "zod";

/**
 * Der Loeschantrag (Spec 14).
 *
 * Das einzige Feld ist die Kenntnisnahme dessen, was **nicht** geloescht wird.
 * Sie ist kein Haekchen zur Zierde: Die Aufbewahrungspflicht ist die eine
 * Zusage, die der Nutzer nach dem Antrag nicht mehr aendern kann, und sie
 * gehoert deshalb aktiv bestaetigt statt ins Kleingedruckte.
 *
 * Kein Datum, keine Frist im Formular — `scheduled_for` setzt die Datenbank
 * (Trigger `trg_deletion_requests_integrity`), nicht der Client.
 */
export const deletionRequestSchema = z.object({
  acknowledged: z.literal("on", {
    message:
      "Bitte bestätigen, dass finalisierte Rechnungen aus gesetzlicher Pflicht gespeichert bleiben.",
  }),
});

/**
 * Der Widerruf.
 *
 * Die Id kommt aus dem Netz und wird geprueft, bevor sie in ein `.eq()` geht —
 * sonst antwortet Postgres mit `22P02` und der Nutzer liest "Bitte erneut
 * versuchen" fuer etwas, das kein Betriebsfehler ist.
 */
export const deletionCancelSchema = z.object({
  requestId: z.uuid({ message: "Der Antrag konnte nicht zugeordnet werden." }),
});
