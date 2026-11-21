/**
 * Statusregeln der Angebote (Spec 23 B, guidelines 035 P. 10).
 *
 * Die Datenbank erzwingt sie (Trigger, RPCs); hier stehen sie ein zweites Mal
 * nur, damit die Oberflaeche keine Knoepfe anbietet, die dort scheitern.
 */
export type QuoteStatus = "draft" | "sent" | "accepted" | "declined" | "invoiced";

export const QUOTE_STATUSES: readonly QuoteStatus[] = [
  "draft",
  "sent",
  "accepted",
  "declined",
  "invoiced",
];

export function isQuoteStatus(value: unknown): value is QuoteStatus {
  return typeof value === "string" && (QUOTE_STATUSES as readonly string[]).includes(value);
}

/** Versenden: nur ein Entwurf. */
export function canIssue(status: QuoteStatus): boolean {
  return status === "draft";
}

/** Rechnung erstellen: Entwurf (Entscheidung A), versendet, angenommen — nie abgelehnt. */
export function canInvoice(status: QuoteStatus): boolean {
  return status === "draft" || status === "sent" || status === "accepted";
}

/** Angenommen/Abgelehnt: versendet oder schon entschieden (Entscheidung C). */
export function canDecide(status: QuoteStatus): boolean {
  return status === "sent" || status === "accepted" || status === "declined";
}

/** Neue Version: alles, was beim Kunden lag und nicht abgerechnet ist. */
export function canSupersede(status: QuoteStatus): boolean {
  return status === "sent" || status === "accepted" || status === "declined";
}

/** Abgelaufen: versendet, unbeantwortet, Frist vorbei. Nur Anzeige, kein Status. */
export function isExpired(status: QuoteStatus, validUntil: string, today: string): boolean {
  return status === "sent" && validUntil < today;
}
