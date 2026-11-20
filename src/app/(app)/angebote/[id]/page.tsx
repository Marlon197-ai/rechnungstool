import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { createClient } from "@/lib/supabase/server";
import { requireActiveOrg } from "@/lib/tenant/active-org";
import { formatDate, formatEuro } from "@/lib/invoice/format";
import { isUuid } from "@/lib/invoice/selection";
import { storedQuoteToFormInput } from "@/lib/quote/form";
import { getQuote } from "@/lib/quote/queries";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/page-header";
import { QuoteDetail } from "@/components/quote/quote-detail";
import { QuoteForm } from "@/components/quote/quote-form";

/**
 * Ein Angebot hat eine Adresse; welche Ansicht sie traegt, entscheidet sein
 * Zustand (wie bei Rechnungen): Entwurf -> Editor mit „Rechnung erstellen“,
 * uebernommen -> schreibgeschuetzte Ansicht mit Weg zur Rechnung.
 */
export default async function AngebotPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) notFound();

  const activeOrg = await requireActiveOrg();
  if (!activeOrg) return null;

  const loaded = await getQuote(id, activeOrg.id);
  if (!loaded) notFound();

  const { quote, items, invoice } = loaded;
  const title = quote.number ? `Angebot ${quote.number}` : "Angebot";

  if (quote.status !== "draft") {
    return (
      <div className="flex flex-col gap-5">
        <PageHeader
          title={title}
          description={`${formatDate(quote.issue_date)} · ${formatEuro(String(quote.total_gross))} · in eine Rechnung übernommen, unveränderbar`}
        />
        <QuoteDetail quote={quote} items={items} invoice={invoice} />
      </div>
    );
  }

  const supabase = await createClient();
  const { data: profile } = await supabase
    .from("profiles")
    .select("*")
    .eq("organization_id", activeOrg.id)
    .maybeSingle();

  if (!profile) redirect("/stammdaten");

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={title}
        description={
          quote.number
            ? `Nummer vergeben, Rechnung verworfen oder storniert — erneut übernehmbar.`
            : `Angelegt am ${formatDate(quote.created_at.slice(0, 10))}. Noch ohne Angebotsnummer.`
        }
        action={
          <Button asChild>
            <Link href={`/rechnungen/neu?angebot=${quote.id}`}>Rechnung erstellen</Link>
          </Button>
        }
      />

      <QuoteForm
        profile={profile}
        initialValues={storedQuoteToFormInput(quote, items)}
        quoteId={quote.id}
        deletable={quote.number === null}
      />
    </div>
  );
}
