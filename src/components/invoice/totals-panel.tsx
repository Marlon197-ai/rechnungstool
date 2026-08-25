"use client";

import { formatEuro, formatRate } from "@/lib/invoice/format";
import { SMALL_BUSINESS_CATEGORY } from "@/lib/invoice/draft/schema";
import type { PreviewTotals } from "@/lib/invoice/preview";

/**
 * Live-Summen. Zeigt die Werte, die die Steuer-Engine liefert — sie werden hier
 * nur formatiert, nicht nachgerechnet und nicht nachgerundet.
 *
 * `tabular-nums` ist an jeder Betragszelle Pflicht (rules/design-system.md):
 * die Betraege stehen stellengerecht untereinander, das Komma springt nie.
 */
export function TotalsPanel({
  preview,
  smallBusiness,
}: {
  preview: PreviewTotals;
  smallBusiness: boolean;
}) {
  const { totals, skipped } = preview;

  return (
    <div className="border-border bg-surface-1 ring-elevated rounded-xl border p-5">
      <h2 className="text-sm font-medium">Summen</h2>

      <dl className="mt-4 flex flex-col gap-2.5 text-sm">
        <div className="flex items-baseline justify-between gap-4">
          <dt className="text-muted-foreground">Netto</dt>
          <dd className="tabular-nums">{formatEuro(totals.lineTotal)}</dd>
        </div>

        {/* Steueraufschluesselung je Gruppe (BG-23) — bei gemischten Saetzen
            steht jede Gruppe einzeln, nicht nur die Gesamtsteuer. */}
        {totals.groups.map((group) => (
          <div
            key={`${group.taxCategory}-${group.taxRate}`}
            className="flex items-baseline justify-between gap-4"
          >
            <dt className="text-muted-foreground">
              {/* Kategorie aus der Konstante, nicht als Literal: Die Umstellung
                  von `Z` auf `E` (guidelines 019a) hatte genau hier eine
                  Vergleichsstelle uebersehen — die §19-Zeile erschien dadurch
                  nie, stattdessen stand "Umsatzsteuer 0 % auf …" im Panel. */}
              {smallBusiness && group.taxCategory === SMALL_BUSINESS_CATEGORY ? (
                <>Umsatzsteuer <span className="text-xs">(§ 19 UStG)</span></>
              ) : (
                <>
                  Umsatzsteuer {formatRate(group.taxRate)}{" "}
                  <span className="text-xs">
                    auf <span className="tabular-nums">{formatEuro(group.taxableAmount)}</span>
                  </span>
                </>
              )}
            </dt>
            <dd className="tabular-nums">{formatEuro(group.taxAmount)}</dd>
          </div>
        ))}

        <div className="border-border mt-1 flex items-baseline justify-between gap-4 border-t pt-3">
          <dt className="font-medium">Gesamt</dt>
          <dd className="text-base font-semibold tabular-nums">
            {formatEuro(totals.grandTotal)}
          </dd>
        </div>
      </dl>

      {skipped.length > 0 && (
        <p className="text-muted-foreground mt-4 text-xs">
          {skipped.length === 1
            ? `Position ${skipped[0] + 1} ist noch unvollständig und zählt nicht mit.`
            : `${skipped.length} Positionen sind noch unvollständig und zählen nicht mit.`}
        </p>
      )}

      <p className="text-muted-foreground mt-4 text-xs">
        Vorschau. Maßgeblich ist die Berechnung beim Speichern auf dem Server.
      </p>
    </div>
  );
}
