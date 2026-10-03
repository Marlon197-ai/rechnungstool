import { INCOMING_STATUSES, type IncomingStatus } from "@/lib/incoming/schema";

/** Filter der Liste (Spec 20): Status und „hat Fehlerbefunde". */
export type IncomingListFilter = { status: IncomingStatus | null; withErrors: boolean };

/** Query-Parameter → Filter. Unbekannte Werte fallen auf „alle" zurueck, statt zu werfen. */
export function parseIncomingFilter(params: Record<string, string | string[] | undefined>): IncomingListFilter {
  const first = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);
  const status = first(params.status);
  return {
    status: INCOMING_STATUSES.includes(status as IncomingStatus) ? (status as IncomingStatus) : null,
    withErrors: first(params.fehler) === "1",
  };
}
