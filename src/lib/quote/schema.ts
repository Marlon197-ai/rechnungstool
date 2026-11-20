import { z } from "zod";

import {
  LIMITS,
  boundedIsoDate,
  boundedText,
  checkDraftLines,
  draftBuyerSchema,
  draftLinesSchema,
  draftSmallBusinessSchema,
  issueDateSchema,
} from "@/lib/invoice/draft/schema";

/**
 * `QuoteDraft` — normalisierte Zwischenform eines Angebots (Spec 23 A,
 * guidelines 035).
 *
 * Ein eigenes Modell, aber aus **denselben Bausteinen** wie `InvoiceDraft`:
 * Kaeufer, Positionen und § 19-Zustand sind dieselben Schemas. Damit nimmt
 * `calculateTotals` einen Angebotsentwurf ohne Umweg an, und ein Angebot kann
 * bei gleichen Positionen keine anderen Summen ergeben als die Rechnung, die
 * daraus entsteht.
 *
 * Wie beim Rechnungsentwurf: **keine Summen** im Draft. Nummer und Status
 * gehoeren der Datenbank (Trigger), nicht dem Formular.
 *
 * Kein Verkaeufer im Draft: Er wird erst fuer das Angebots-PDF gebraucht
 * (23 B) und dann wie beim Rechnungsentwurf live aus dem Profil gelesen.
 */
export const quoteDraftSchema = z
  .object({
    currency: z.literal("EUR"),
    /** Angebotsdatum. Gleicher Rahmen wie BT-2 — daraus folgt das Jahr der Nummer. */
    issueDate: issueDateSchema,
    /** Bindefrist. Pflicht: Ein Angebot ohne Frist bindet unbegrenzt. */
    validUntil: boundedIsoDate,
    buyerReference: boundedText(LIMITS.buyerReference, "Leitweg-ID / Käuferreferenz"),
    intro: boundedText(LIMITS.notes, "Einleitung"),
    notes: boundedText(LIMITS.notes, "Bemerkung"),
    // Gleiches Schema wie an der Rechnung, nur die Meldung spricht vom Angebot.
    buyer: draftBuyerSchema.extend({
      name: z
        .string()
        .min(1, "Name des Angebotsempfängers fehlt")
        .max(LIMITS.name, `Name ist zu lang (max. ${LIMITS.name} Zeichen)`),
    }),
    lines: draftLinesSchema,
    smallBusiness: draftSmallBusinessSchema,
  })
  .superRefine((draft, ctx) => {
    // ISO-Datum vergleicht sich lexikografisch korrekt.
    if (draft.validUntil < draft.issueDate) {
      ctx.addIssue({
        code: "custom",
        path: ["validUntil"],
        message: "Gültig bis darf nicht vor dem Angebotsdatum liegen",
      });
    }
    checkDraftLines({ documentType: 380, lines: draft.lines }, ctx);
  });

export type QuoteDraft = z.infer<typeof quoteDraftSchema>;
