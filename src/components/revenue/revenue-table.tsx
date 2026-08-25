import { formatEuro } from "@/lib/invoice/format";
import { periodLabelLong, type Bucket } from "@/lib/revenue/period";
import type { RevenuePoint, RevenueTotals } from "@/lib/revenue/types";
import { cn } from "@/lib/utils";

/**
 * Die Zahlen zum Chart (Spec 12): Periode, Netto, USt, Brutto, Anzahl.
 *
 * Sie steht unter dem Chart, weil ein Balken eine Groessenordnung zeigt und
 * keine Zahl. Wer einen Betrag gegen die Buchhaltung stellt, braucht die Ziffer
 * — deshalb `tabular-nums` in jeder Betragsspalte.
 *
 * Die **Summenzeile kommt aus `revenue_totals`**, nicht aus einer Addition der
 * Zeilen darueber. Das ist keine Bequemlichkeit, sondern die Probe: Wenn die
 * Summe der Perioden nicht der Kennzahl entspraeche, faellt es genau hier auf,
 * statt dass zwei Ansichten stillschweigend verschiedene Wahrheiten zeigen
 * (018, `rules/invoicing.md`: kein Betrag wird nebenbei nachgerechnet).
 */
export function RevenueTable({
  points,
  bucket,
  totals,
}: {
  points: RevenuePoint[];
  bucket: Bucket;
  totals: RevenueTotals;
}) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className="text-sm font-medium">Umsatz je Periode</h2>

      <div className="border-border bg-surface-1 ring-elevated overflow-x-auto rounded-xl border">
        <table className="w-full min-w-max text-sm">
          <thead>
            <tr className="text-muted-foreground border-border bg-surface-2 border-b text-xs font-medium">
              <th scope="col" className="px-4 py-2 text-left font-medium">
                Periode
              </th>
              <Th>Netto</Th>
              <Th>USt</Th>
              <Th>Brutto</Th>
              <Th>Anzahl</Th>
            </tr>
          </thead>

          <tbody className="divide-border divide-y">
            {points.map((point) => (
              <tr key={point.periodStart} className="hover:bg-surface-2 transition-colors duration-100">
                <th scope="row" className="px-4 py-2 text-left font-normal whitespace-nowrap">
                  {periodLabelLong(point.periodStart, bucket)}
                </th>
                {/* Perioden ohne Rechnung bleiben stehen und werden gedaempft —
                    eine fehlende Zeile saehe aus wie eine Luecke in den Daten. */}
                <Td muted={point.count === 0}>{formatEuro(point.net)}</Td>
                <Td muted={point.count === 0}>{formatEuro(point.tax)}</Td>
                <Td muted={point.count === 0}>{formatEuro(point.gross)}</Td>
                <Td muted={point.count === 0}>{point.count}</Td>
              </tr>
            ))}
          </tbody>

          <tfoot>
            <tr className="border-border bg-surface-2 border-t font-medium">
              <th scope="row" className="px-4 py-2 text-left whitespace-nowrap">
                Summe
              </th>
              <Td>{formatEuro(totals.net)}</Td>
              <Td>{formatEuro(totals.tax)}</Td>
              <Td>{formatEuro(totals.gross)}</Td>
              <Td>{totals.count}</Td>
            </tr>
          </tfoot>
        </table>
      </div>
    </section>
  );
}

function Th({ children }: { children: React.ReactNode }) {
  return (
    <th scope="col" className="px-4 py-2 text-right font-medium">
      {children}
    </th>
  );
}

function Td({ children, muted }: { children: React.ReactNode; muted?: boolean }) {
  return (
    <td className={cn("px-4 py-2 text-right whitespace-nowrap tabular-nums", muted && "text-muted-foreground")}>
      {children}
    </td>
  );
}
