import Link from "next/link";
import { FileText, SearchX } from "lucide-react";

import { requireActiveOrg } from "@/lib/tenant/active-org";
import { hasAnyInvoice, listInvoicePage } from "@/lib/invoice/queries";
import { sentInvoiceIds } from "@/lib/mail/queries";
import { getRevenueTotals } from "@/lib/revenue/queries";
import { parseInvoiceFilter } from "@/lib/invoice/filters";
import { formatDate } from "@/lib/invoice/format";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { InvoiceMetrics } from "@/components/invoice/invoice-metrics";
import { InvoicePagination } from "@/components/invoice/invoice-pagination";
import { InvoiceTable } from "@/components/invoice/invoice-table";
import { InvoiceToolbar } from "@/components/invoice/invoice-toolbar";

/**
 * Die zentrale Arbeitsflaeche (Spec 09, guidelines 017).
 *
 * Server Component: Filter, Abfrage und Kennzahlen laufen server-seitig. Damit
 * bleibt die Abfrage hinter der RLS, und die Liste zeigt auch ohne JavaScript
 * ihren Inhalt. Interaktiv sind nur die Toolbar und die Zeilenauswahl — beide
 * so tief im Baum wie moeglich (`rules/code-conventions.md`).
 *
 * Der Filter kommt aus den Query-Parametern und nicht aus React-State. Der
 * Grund steht in `lib/invoice/filters.ts`; kurz: Ein Filter im Client kaeme nie
 * beim Server an, und Spec 12 muss denselben Zustand lesen koennen.
 */
export default async function RechnungenPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const activeOrg = await requireActiveOrg();
  if (!activeOrg) return null;

  const filter = parseInvoiceFilter(await searchParams);

  // Drei Abfragen, die nichts voneinander wissen — parallel statt nacheinander.
  const [page, totals, hasAny] = await Promise.all([
    listInvoicePage(activeOrg.id, filter),
    // Der aktive Filter geht mit: Die Kopfzeile muss dieselbe Menge zaehlen,
    // die darunter in der Tabelle steht (018).
    getRevenueTotals(activeOrg.id, filter, {
      statuses: filter.statuses,
      search: filter.search,
    }),
    hasAnyInvoice(activeOrg.id),
  ]);

  // Spec 24 (Entscheidung B): Hinweis „versendet“ fuer die sichtbare Seite.
  const sentIds = await sentInvoiceIds(
    activeOrg.id,
    page.rows.map((row) => row.id),
  );

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        title="Rechnungen"
        description="Entwürfe, finalisierte und stornierte Rechnungen an einer Stelle."
        action={
          <Button asChild>
            <Link href="/rechnungen/neu">Neue Rechnung</Link>
          </Button>
        }
      />

      {hasAny ? (
        <>
          <InvoiceMetrics totals={totals} filter={filter} />
          <InvoiceToolbar filter={filter} />
        </>
      ) : null}

      {/* Zwei Leerzustaende, nicht einer: Wer noch nie eine Rechnung
          geschrieben hat, braucht einen anderen Satz als wer gerade das
          falsche Jahr im Filter stehen hat (`rules/design-system.md`). */}
      {!hasAny ? (
        <EmptyState
          icon={FileText}
          title="Noch keine Rechnungen"
          description="Lege den ersten Entwurf an. Eine Rechnungsnummer wird erst beim Finalisieren vergeben — Entwürfe kannst du frei ändern und verwerfen."
          action={
            <Button asChild>
              <Link href="/rechnungen/neu">Erste Rechnung erstellen</Link>
            </Button>
          }
        />
      ) : page.rows.length === 0 ? (
        <EmptyState
          icon={SearchX}
          title="Keine Rechnung im aktiven Filter"
          description={`Im Zeitraum ${formatDate(filter.from)} bis ${formatDate(filter.to)} passt keine Rechnung zu dieser Auswahl. Weite den Zeitraum aus oder setze den Filter zurück.`}
          action={
            <Button asChild variant="outline">
              <Link href="/rechnungen">Filter zurücksetzen</Link>
            </Button>
          }
        />
      ) : (
        <>
          <InvoiceTable rows={page.rows} sentIds={[...sentIds]} />
          <InvoicePagination
            filter={filter}
            page={page.page}
            pageCount={page.pageCount}
            total={page.total}
          />
        </>
      )}
    </div>
  );
}
