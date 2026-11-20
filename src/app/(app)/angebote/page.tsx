import Link from "next/link";
import { FileSignature, SearchX } from "lucide-react";

import { todayIso } from "@/lib/invoice/format";
import { requireActiveOrg } from "@/lib/tenant/active-org";
import { QUOTE_LIST_LIMIT, listQuotes } from "@/lib/quote/queries";
import { isQuoteStatus } from "@/lib/quote/status";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { QuoteTable } from "@/components/quote/quote-table";
import { QuoteToolbar } from "@/components/quote/quote-toolbar";
import { quoteStatusLabel } from "@/components/quote/quote-status";

/**
 * Angebotsliste (Spec 23 A/B). Server Component; der Status-Filter steht in
 * der URL (`?status=…`), ein unbekannter Wert zaehlt als „Alle“.
 */
export default async function AngebotePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const activeOrg = await requireActiveOrg();
  if (!activeOrg) return null;

  const { status: rawStatus } = await searchParams;
  const status = isQuoteStatus(rawStatus) ? rawStatus : null;

  const rows = await listQuotes(activeOrg.id, status);

  // Frischer Mandant: kein Filter, keine Angebote — dann gibt es auch nichts
  // zu filtern, nur den naechsten Schritt.
  if (rows.length === 0 && status === null) {
    return (
      <div className="flex flex-col gap-4">
        <Header />
        <EmptyState
          icon={FileSignature}
          title="Noch keine Angebote"
          description="Lege ein Angebot an. Aus einem Angebot wird später per Klick ein Rechnungsentwurf — Empfänger und Positionen musst du nicht noch einmal eingeben."
          action={
            <Button asChild>
              <Link href="/angebote/neu">Erstes Angebot anlegen</Link>
            </Button>
          }
        />
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      <Header />
      <QuoteToolbar status={status} />

      {rows.length === 0 ? (
        <EmptyState
          icon={SearchX}
          title={`Keine Angebote im Status „${quoteStatusLabel(status ?? "draft")}“`}
          description="Der Filter blendet alle anderen Angebote aus."
          action={
            <Button asChild variant="outline">
              <Link href="/angebote">Alle Angebote zeigen</Link>
            </Button>
          }
        />
      ) : (
        <>
          <QuoteTable rows={rows} today={todayIso()} />
          {rows.length === QUOTE_LIST_LIMIT ? (
            <p className="text-muted-foreground text-xs">
              Angezeigt werden die neuesten {QUOTE_LIST_LIMIT} Angebote.
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}

function Header() {
  return (
    <PageHeader
      title="Angebote"
      description="Einmal schreiben, versenden, per Klick zur Rechnung. Die Nummer entsteht beim Versenden oder mit der Rechnung."
      action={
        <Button asChild>
          <Link href="/angebote/neu">Neues Angebot</Link>
        </Button>
      }
    />
  );
}
