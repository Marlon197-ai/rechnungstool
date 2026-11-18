import Link from "next/link";
import { ArrowRight } from "lucide-react";

import { formatDate, formatEuro, formatRate } from "@/lib/invoice/format";
import type { LinkedInvoice } from "@/lib/quote/queries";
import type { Tables } from "@/lib/supabase/types";
import { Button } from "@/components/ui/button";
import { QuoteStatus } from "@/components/quote/quote-status";

/**
 * Schreibgeschuetzte Ansicht eines uebernommenen Angebots (Spec 23 A).
 *
 * Ein Angebot im Status `invoiced` ist auf DB-Ebene unveraenderbar — die
 * Seite zeigt deshalb keinen Editor, sondern den Inhalt und den Weg zur
 * Rechnung. Das Angebots-PDF kommt mit 23 B.
 */
export function QuoteDetail({
  quote,
  items,
  invoice,
}: {
  quote: Tables<"quotes">;
  items: Tables<"quote_items">[];
  invoice: LinkedInvoice | null;
}) {
  const address = [
    quote.buyer_address_line1,
    quote.buyer_address_line2,
    [quote.buyer_postal_code, quote.buyer_city].filter(Boolean).join(" "),
    quote.buyer_country_code !== "DE" ? quote.buyer_country_code : null,
  ].filter((part): part is string => Boolean(part));

  return (
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <div className="flex flex-col gap-5">
        <section className="border-border bg-surface-1 ring-elevated rounded-xl border p-5">
          <h2 className="text-sm font-medium">Empfänger</h2>
          <p className="mt-3 text-sm">{quote.buyer_name ?? "Ohne Empfänger"}</p>
          {address.map((line) => (
            <p key={line} className="text-muted-foreground text-sm">
              {line}
            </p>
          ))}
          {quote.intro ? (
            <p className="text-muted-foreground mt-4 text-sm whitespace-pre-line">{quote.intro}</p>
          ) : null}
        </section>

        <section className="border-border bg-surface-1 ring-elevated overflow-x-auto rounded-xl border">
          <div className="text-muted-foreground border-border bg-surface-2 grid min-w-max grid-cols-[2rem_minmax(10rem,1fr)_5rem_7rem_4rem_7rem] gap-x-3 border-b px-4 py-2 text-xs font-medium">
            <span>Pos.</span>
            <span>Beschreibung</span>
            <span className="text-right">Menge</span>
            <span className="text-right">Einzelpreis</span>
            <span className="text-right">USt.</span>
            <span className="text-right">Netto</span>
          </div>
          <ul className="divide-border min-w-max divide-y">
            {items.map((item) => (
              <li
                key={item.id}
                className="grid grid-cols-[2rem_minmax(10rem,1fr)_5rem_7rem_4rem_7rem] gap-x-3 px-4 py-2.5 text-sm"
              >
                <span className="text-muted-foreground tabular-nums">{item.position}</span>
                <span className="whitespace-pre-line">{item.description}</span>
                <span className="text-right tabular-nums">
                  {String(item.quantity).replace(".", ",")}
                </span>
                <span className="text-right tabular-nums">{formatEuro(String(item.unit_price))}</span>
                <span className="text-muted-foreground text-right tabular-nums">
                  {formatRate(String(item.tax_rate))}
                </span>
                <span className="text-right tabular-nums">{formatEuro(String(item.line_net))}</span>
              </li>
            ))}
          </ul>
        </section>

        {quote.notes ? (
          <section className="border-border bg-surface-1 ring-elevated rounded-xl border p-5">
            <h2 className="text-sm font-medium">Bemerkung</h2>
            <p className="text-muted-foreground mt-3 text-sm whitespace-pre-line">{quote.notes}</p>
          </section>
        ) : null}
      </div>

      <aside className="border-border bg-surface-1 ring-elevated flex flex-col gap-4 rounded-xl border p-5 lg:sticky lg:top-5">
        <div className="flex items-center justify-between gap-3">
          <QuoteStatus status={quote.status} />
          <span className="text-muted-foreground font-mono text-xs">{quote.number ?? "—"}</span>
        </div>

        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
          <dt className="text-muted-foreground">Angebotsdatum</dt>
          <dd className="text-right tabular-nums">{formatDate(quote.issue_date)}</dd>
          <dt className="text-muted-foreground">Gültig bis</dt>
          <dd className="text-right tabular-nums">{formatDate(quote.valid_until)}</dd>
          <dt className="text-muted-foreground">Netto</dt>
          <dd className="text-right tabular-nums">{formatEuro(String(quote.total_net))}</dd>
          <dt className="text-muted-foreground">Umsatzsteuer</dt>
          <dd className="text-right tabular-nums">{formatEuro(String(quote.total_tax))}</dd>
          <dt className="font-medium">Brutto</dt>
          <dd className="text-right font-medium tabular-nums">
            {formatEuro(String(quote.total_gross))}
          </dd>
        </dl>

        {invoice ? (
          <Button asChild variant="outline">
            <Link href={`/rechnungen/${invoice.id}`}>
              {invoice.number ? `Rechnung ${invoice.number}` : "Rechnungsentwurf öffnen"}
              <ArrowRight data-icon="inline-end" aria-hidden />
            </Link>
          </Button>
        ) : null}
      </aside>
    </div>
  );
}
