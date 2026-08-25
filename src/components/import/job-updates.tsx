"use client";

import { useJobUpdates } from "@/components/import/use-job-updates";

/**
 * Rendert nichts — hält die Seite aktuell.
 *
 * Eine eigene Komponente statt eines Hooks in der Seite, weil die Seiten
 * Server Components sind. So bleibt der Client-Anteil auf genau diese Zeile
 * beschränkt (`rules/code-conventions.md`: `"use client"` so weit unten im Baum
 * wie möglich), und das gespiegelte Access-Token erreicht nur diese eine
 * Komponente statt des ganzen Seitenbaums.
 */
export function JobUpdates({
  accessToken,
  organizationId,
  active,
}: {
  accessToken: string | null;
  organizationId: string;
  active: boolean;
}) {
  useJobUpdates({ accessToken, organizationId, active });
  return null;
}
