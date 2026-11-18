import Link from "next/link";
import { FileSignature } from "lucide-react";

import { requireActiveOrg } from "@/lib/tenant/active-org";
import { QUOTE_LIST_LIMIT, listQuotes } from "@/lib/quote/queries";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { QuoteTable } from "@/components/quote/quote-table";

/**
 * Angebotsliste (Spec 23 A). Server Component; Filter und Status-Chips kommen
 * mit 23 B.
 */
export default async function AngebotePage() {
  const activeOrg = await requireActiveOrg();
  if (!activeOrg) return null;

  const rows = await listQuotes(activeOrg.id);

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="Angebote"
        description="Einmal schreiben, per Klick zur Rechnung. Die Nummer entsteht mit der Rechnung."
        action={
          <Button asChild>
            <Link href="/angebote/neu">Neues Angebot</Link>
          </Button>
        }
      />

      {rows.length === 0 ? (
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
      ) : (
        <>
          <QuoteTable rows={rows} />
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
