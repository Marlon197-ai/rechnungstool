import { cn } from "@/lib/utils";
import { PoAssignForm } from "@/components/incoming/po-assign-form";
import { formatDate, formatEuro } from "@/lib/invoice/format";
import { findingText, MATCHED_BY_LABEL, PO_MATCH_STATUS_LABEL } from "@/lib/incoming/labels";
import type { getMatchView } from "@/lib/incoming/po-queries";
import type { IncomingDetail } from "@/lib/incoming/queries";

type MatchView = Awaited<ReturnType<typeof getMatchView>>;

/**
 * Abgleich-Ansicht (Spec 21): jede Rechnungsposition neben ihrer
 * Bestellposition, Abweichungen hervorgehoben. Was abweicht, entscheidet nicht
 * diese Ansicht, sondern die Befunde des Abgleichs (`po_mismatch`, Feldpfad
 * `lines.N…`) — hier wird nur angezeigt.
 */
export function PoMatchSection({
  invoice,
  view,
  editable,
}: {
  invoice: IncomingDetail;
  view: MatchView;
  editable: boolean;
}) {
  const poLines = new Map((view.order?.purchase_order_lines ?? []).map((line) => [line.id, line]));
  const matchByLine = new Map(view.matches.map((match) => [match.incoming_invoice_line_id, match]));
  const poFindings = invoice.findings.filter((finding) => finding.finding_type === "po_mismatch");
  const lineFindings = (index: number) =>
    poFindings.filter((finding) => finding.field_path === `lines.${index}` || finding.field_path?.startsWith(`lines.${index}.`));

  const options = view.assignable.map((order) => ({
    id: order.id,
    label: `${order.order_number}${order.supplier_name ? ` · ${order.supplier_name}` : ""}${order.order_date ? ` · ${formatDate(order.order_date)}` : ""}`,
  }));

  return (
    <section className="border-border bg-surface-1 ring-elevated flex flex-col gap-4 rounded-xl border p-5" aria-labelledby="po-heading">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 id="po-heading" className="text-sm font-medium">
          Bestellabgleich
        </h2>
        <span className={cn("text-sm", invoice.po_match_status === "mismatch" ? "text-destructive" : "text-muted-foreground")}>
          {invoice.po_match_status ? PO_MATCH_STATUS_LABEL[invoice.po_match_status] : invoice.document_type === 381 ? "Gutschriften werden nicht abgeglichen" : "Noch nicht abgeglichen"}
          {invoice.po_assignment === "manual" ? " · manuell zugeordnet" : ""}
        </span>
      </div>

      {view.order ? (
        <p className="text-sm">
          Bestellung <span className="font-medium">{view.order.order_number}</span>
          {view.order.order_date ? ` vom ${formatDate(view.order.order_date)}` : ""}
          {view.order.supplier_name ? ` · ${view.order.supplier_name}` : ""}
        </p>
      ) : null}

      {view.order && invoice.lines.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[52rem] text-sm">
            <thead className="text-muted-foreground border-border border-b text-left">
              <tr>
                <th className="py-2 pr-3 font-medium">Rechnungsposition</th>
                <th className="py-2 pr-3 text-right font-medium">Menge</th>
                <th className="py-2 pr-3 text-right font-medium">Preis</th>
                <th className="border-border border-l py-2 pr-3 pl-3 font-medium">Bestellposition</th>
                <th className="py-2 pr-3 text-right font-medium">Menge</th>
                <th className="py-2 pr-3 text-right font-medium">Preis</th>
                <th className="py-2 font-medium">Erkannt über</th>
              </tr>
            </thead>
            <tbody>
              {invoice.lines.map((line, index) => {
                const match = matchByLine.get(line.id);
                const poLine = match ? poLines.get(match.purchase_order_line_id) : undefined;
                const findings = lineFindings(index);
                const priceOff = findings.some((finding) => finding.code === "po_price_deviation");
                const quantityOff = findings.some((finding) => finding.code === "po_over_invoiced");
                return (
                  <tr key={line.id} className={cn("border-border/60 border-b last:border-0 align-top", findings.length > 0 && "bg-destructive/[0.04]")}>
                    <td className="py-2 pr-3">
                      <span className="text-muted-foreground tabular-nums">{line.position}.</span> {line.description}
                      {findings.map((finding) => (
                        <p key={finding.id} className={cn("text-xs", finding.severity === "error" ? "text-destructive" : "text-muted-foreground")}>
                          {findingText(finding.code)}
                        </p>
                      ))}
                    </td>
                    <td className={cn("py-2 pr-3 text-right tabular-nums", quantityOff && "text-destructive font-medium")}>
                      {line.quantity === null ? "—" : String(line.quantity).replace(".", ",")}
                    </td>
                    <td className={cn("py-2 pr-3 text-right tabular-nums", priceOff && "text-destructive font-medium")}>
                      {line.unit_price === null ? "—" : formatEuro(String(line.unit_price))}
                      {line.price_base_quantity !== null && line.price_base_quantity !== 1 ? ` / ${String(line.price_base_quantity).replace(".", ",")}` : ""}
                    </td>
                    {poLine ? (
                      <>
                        <td className="border-border border-l py-2 pr-3 pl-3">
                          <span className="text-muted-foreground tabular-nums">{poLine.line_number}.</span> {poLine.description}
                          {poLine.article_number ? <span className="text-muted-foreground"> · {poLine.article_number}</span> : null}
                        </td>
                        <td className="py-2 pr-3 text-right tabular-nums">{poLine.quantity.replace(".", ",")}</td>
                        <td className="py-2 pr-3 text-right tabular-nums">{formatEuro(poLine.unit_price)}</td>
                        <td className="text-muted-foreground py-2">{MATCHED_BY_LABEL[match?.matched_by ?? ""] ?? "—"}</td>
                      </>
                    ) : (
                      <td colSpan={4} className="border-border text-muted-foreground border-l py-2 pl-3">
                        nicht zugeordnet
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {editable && <PoAssignForm invoiceId={invoice.id} currentId={invoice.purchase_order_id} options={options} />}
    </section>
  );
}
