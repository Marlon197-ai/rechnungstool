import Link from "next/link";

import { draftSellerSchema } from "@/lib/invoice/draft/schema";
import { isPdfOnly, outputModeLabel } from "@/lib/invoice/artifacts";
import { formatDate, formatEuro, formatRate } from "@/lib/invoice/format";
import { taxGroupsFromRow } from "@/lib/invoice/rows";
import type { RelatedInvoice } from "@/lib/invoice/queries";
import type { Tables } from "@/lib/supabase/types";
import { DocumentSheet } from "@/components/document-sheet";
import { InvoiceStatus, invoiceStatusInfo } from "@/components/invoice/invoice-status";
import { cn } from "@/lib/utils";

/**
 * Die schreibgeschuetzte Detailansicht einer festgeschriebenen Rechnung
 * (Spec 09).
 *
 * Links der **archivierte** Beleg als helles Blatt, rechts, was das Blatt
 * nicht zeigt: Status, Storno-Verknuepfung, die Steueraufschluesselung als
 * Tabelle und der Verkaeufer-Snapshot. Das Blatt ist das Dokument, die Spalte
 * daneben ist die Akte dazu.
 *
 * **Alles hier stammt aus der gespeicherten Zeile**, nichts wird neu berechnet
 * oder neu erzeugt. Ab dem Finalisieren gilt ausschliesslich, was archiviert
 * wurde (Spec 07) — eine Ansicht, die nachrechnet, koennte eine andere Zahl
 * zeigen als der Beleg, den der Empfaenger hat.
 */
export function InvoiceDetail({
  invoice,
  items,
  related,
}: {
  invoice: Tables<"invoices">;
  items: Tables<"invoice_items">[];
  related: RelatedInvoice | null;
}) {
  const status = invoiceStatusInfo(invoice);
  const groups = taxGroupsFromRow(invoice.tax_breakdown);
  const pdfOnly = isPdfOnly(invoice.output_mode);

  // Der Snapshot ist `jsonb` und damit `unknown`, bis er validiert ist — auch
  // wenn er aus der eigenen Tabelle kommt. Faellt er durch, bleibt der Rest der
  // Ansicht nutzbar; der Verkaeufer steht ohnehin im Beleg daneben.
  const sellerParsed = draftSellerSchema.safeParse(invoice.seller_snapshot);
  const seller = sellerParsed.success ? sellerParsed.data : null;

  return (
    <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_22rem]">
      {invoice.artifact_pdf_path ? (
        <DocumentSheet className="max-w-none p-0">
          <object
            data={`/api/invoices/${invoice.id}/preview#toolbar=0&navpanes=0`}
            type="application/pdf"
            className="h-[46rem] w-full rounded-lg"
            aria-label={`Rechnung ${invoice.number ?? ""}`}
          >
            <p className="p-8 text-sm">
              Die PDF-Vorschau lässt sich in diesem Browser nicht einbetten.{" "}
              <a
                className="underline"
                href={`/api/invoices/${invoice.id}/download?format=zugferd`}
              >
                Dokument herunterladen
              </a>
            </p>
          </object>
        </DocumentSheet>
      ) : (
        <div className="border-border bg-surface-1 ring-elevated text-muted-foreground flex items-center justify-center rounded-xl border p-10 text-sm">
          Zu dieser Rechnung liegt kein archiviertes Dokument vor.
        </div>
      )}

      <aside className="flex flex-col gap-4">
        <Section title="Beleg">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <InvoiceStatus invoice={invoice} />
            <span
              className={cn(
                "text-sm font-medium tabular-nums",
                status.struck && "text-muted-foreground line-through",
              )}
            >
              {formatEuro(String(invoice.total_gross))}
            </span>
          </div>

          <dl className="mt-3 flex flex-col gap-1.5">
            <Row label="Nummer">
              <span className="font-mono text-xs">{invoice.number ?? "—"}</span>
            </Row>
            <Row label="Rechnungsdatum">{formatDate(invoice.issue_date)}</Row>
            {invoice.service_date ? (
              <Row label="Leistungsdatum">{formatDate(invoice.service_date)}</Row>
            ) : null}
            {invoice.finalized_at ? (
              <Row label="Festgeschrieben">{formatDate(invoice.finalized_at.slice(0, 10))}</Row>
            ) : null}
            {invoice.cancelled_at ? (
              <Row label="Storniert am">{formatDate(invoice.cancelled_at.slice(0, 10))}</Row>
            ) : null}
            <Row label="Belegart">
              {invoice.document_type === 384 ? "384 · Storno" : "380 · Rechnung"}
            </Row>
            {/* Der Ausgabepfad gehoert zum Beleg wie die Belegart (Spec 13) —
                er entscheidet mit, was archiviert wurde und was der Empfaenger
                bekommen hat. Deshalb steht er in der Akte und nicht als
                Hinweis am Download-Knopf. */}
            <Row label="Ausgabe">{outputModeLabel(invoice.output_mode)}</Row>
            {invoice.buyer_reference ? (
              <Row label="Leitweg-ID / Käuferreferenz">
                <span className="font-mono text-xs">{invoice.buyer_reference}</span>
              </Row>
            ) : null}
          </dl>

          {pdfOnly ? (
            <p className="border-border text-muted-foreground mt-3 border-t pt-3 text-xs">
              Zu diesem Beleg gibt es <span className="text-foreground">kein XML</span> — er
              wurde als sonstige Rechnung ausgestellt. Archiviert ist genau das PDF; geprüft
              wurde es mit veraPDF und dem Pflichtangaben-Check nach § 14 UStG statt mit KoSIT.
            </p>
          ) : null}

          {related ? (
            <p className="border-border mt-3 border-t pt-3 text-sm">
              <span className="text-muted-foreground">
                {status.kind === "storno" ? "Storniert Rechnung " : "Storniert durch "}
              </span>
              <Link
                href={`/rechnungen/${related.id}`}
                className="text-primary underline underline-offset-2"
              >
                {related.number ?? "Beleg"}
              </Link>
              <span className="text-muted-foreground"> vom {formatDate(related.issueDate)}</span>
            </p>
          ) : null}
        </Section>

        <Section title="Empfänger">
          <address className="text-muted-foreground text-sm not-italic">
            <span className="text-foreground block">{invoice.buyer_name ?? "Ohne Empfänger"}</span>
            {invoice.buyer_address_line1 ? <span className="block">{invoice.buyer_address_line1}</span> : null}
            {invoice.buyer_address_line2 ? <span className="block">{invoice.buyer_address_line2}</span> : null}
            {invoice.buyer_postal_code || invoice.buyer_city ? (
              <span className="block">
                {[invoice.buyer_postal_code, invoice.buyer_city].filter(Boolean).join(" ")}
              </span>
            ) : null}
            <span className="block">{invoice.buyer_country_code}</span>
            {invoice.buyer_vat_id ? (
              <span className="mt-1 block">USt-IdNr. {invoice.buyer_vat_id}</span>
            ) : null}
            {invoice.buyer_email ? <span className="block">{invoice.buyer_email}</span> : null}
          </address>
        </Section>

        <Section title="Beträge">
          <dl className="flex flex-col gap-1.5">
            <Row label="Netto">
              <Amount value={invoice.total_net} struck={status.struck} />
            </Row>
            <Row label="Umsatzsteuer">
              <Amount value={invoice.total_tax} struck={status.struck} />
            </Row>
            <Row label="Brutto" strong>
              <Amount value={invoice.total_gross} struck={status.struck} />
            </Row>
          </dl>

          {groups.length > 0 ? (
            <table className="mt-3 w-full text-xs">
              <caption className="text-muted-foreground mb-1.5 text-left text-xs">
                Steueraufschlüsselung je Gruppe
              </caption>
              <thead className="text-muted-foreground">
                <tr>
                  <th className="text-left font-medium">Satz</th>
                  <th className="text-right font-medium">Basis</th>
                  <th className="text-right font-medium">Steuer</th>
                </tr>
              </thead>
              <tbody>
                {groups.map((group) => (
                  <tr key={`${group.taxCategory}-${group.taxRate}`}>
                    <td className="py-0.5">
                      {formatRate(group.taxRate)}
                      <span className="text-muted-foreground ml-1">{group.taxCategory}</span>
                    </td>
                    <td className="py-0.5 text-right tabular-nums">
                      {formatEuro(group.taxableAmount)}
                    </td>
                    <td className="py-0.5 text-right tabular-nums">
                      {formatEuro(group.taxAmount)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : null}

          {groups.some((group) => group.exemptionReason) ? (
            <ul className="text-muted-foreground mt-2 flex flex-col gap-1 text-xs">
              {groups
                .filter((group) => group.exemptionReason)
                .map((group) => (
                  <li key={`reason-${group.taxCategory}-${group.taxRate}`}>
                    {group.exemptionReason}
                  </li>
                ))}
            </ul>
          ) : null}

          <p className="text-muted-foreground mt-2 text-xs">
            {items.length === 1 ? "1 Position" : `${items.length} Positionen`}
          </p>
        </Section>

        {seller ? (
          <Section title="Verkäufer (Snapshot)">
            <address className="text-muted-foreground text-sm not-italic">
              <span className="text-foreground block">{seller.legalName ?? "—"}</span>
              {seller.addressLine1 ? <span className="block">{seller.addressLine1}</span> : null}
              {seller.addressLine2 ? <span className="block">{seller.addressLine2}</span> : null}
              {seller.postalCode || seller.city ? (
                <span className="block">
                  {[seller.postalCode, seller.city].filter(Boolean).join(" ")}
                </span>
              ) : null}
              <span className="block">{seller.countryCode}</span>
              {seller.vatId ? <span className="mt-1 block">USt-IdNr. {seller.vatId}</span> : null}
              {seller.taxNumber ? <span className="block">St.-Nr. {seller.taxNumber}</span> : null}
            </address>
            <p className="text-muted-foreground mt-2 text-xs">
              Eingefroren beim Festschreiben. Spätere Änderungen an den Stammdaten berühren diesen
              Beleg nicht.
            </p>
          </Section>
        ) : null}

        {invoice.notes ? (
          <Section title="Hinweis auf dem Beleg">
            <p className="text-muted-foreground text-sm">{invoice.notes}</p>
          </Section>
        ) : null}
      </aside>
    </div>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="border-border bg-surface-1 ring-elevated rounded-xl border p-4">
      <h2 className="mb-2 text-sm font-medium">{title}</h2>
      {children}
    </section>
  );
}

function Row({
  label,
  strong,
  children,
}: {
  label: string;
  strong?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className={cn("text-sm", strong && "font-medium")}>{children}</dd>
    </div>
  );
}

function Amount({ value, struck }: { value: number | string; struck: boolean }) {
  return (
    <span className={cn("tabular-nums", struck && "text-muted-foreground line-through")}>
      {formatEuro(String(value))}
    </span>
  );
}
