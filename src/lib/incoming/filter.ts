import { INCOMING_STATUSES, type IncomingStatus } from "@/lib/incoming/schema";

/**
 * Filter der Liste (Spec 20/25): Status, „hat Fehlerbefunde" und „wartet auf
 * Prüfung" (geprüft oder zu prüfen, noch nicht freigegeben oder abgelehnt).
 */
export type IncomingListFilter = { status: IncomingStatus | null; withErrors: boolean; waiting: boolean };

/** Stati, in denen ein Beleg auf den Menschen wartet. */
export const WAITING_STATUSES = ["checked", "needs_review"] as const satisfies readonly IncomingStatus[];

/** Query-Parameter → Filter. Unbekannte Werte fallen auf „alle" zurueck, statt zu werfen. */
export function parseIncomingFilter(params: Record<string, string | string[] | undefined>): IncomingListFilter {
  const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
  const status = first(params.status);
  return {
    status: INCOMING_STATUSES.includes(status as IncomingStatus) ? (status as IncomingStatus) : null,
    withErrors: first(params.fehler) === "1",
    waiting: first(params.wartet) === "1",
  };
}
