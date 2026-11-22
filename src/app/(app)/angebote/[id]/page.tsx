import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { createClient } from "@/lib/supabase/server";
import { requireActiveOrg } from "@/lib/tenant/active-org";
import { formatDate, formatEuro, todayIso } from "@/lib/invoice/format";
import { isUuid } from "@/lib/invoice/selection";
import { storedQuoteToFormInput } from "@/lib/quote/form";
import { getQuote } from "@/lib/quote/queries";
import { isExpired, isQuoteStatus, type QuoteStatus } from "@/lib/quote/status";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/page-header";
import { IssueQuoteButton, QuoteActions } from "@/components/quote/quote-actions";
import { QuoteDetail } from "@/components/quote/quote-detail";
import { DispatchLog } from "@/components/mail/dispatch-log";
import { SendMailDialog } from "@/components/mail/send-mail-dialog";
import { loadQuoteMailDraft } from "@/lib/mail/document";
import { getMailSettings, listDispatch } from "@/lib/mail/queries";
import { QuoteForm } from "@/components/quote/quote-form";

/**
 * Ein Angebot hat eine Adresse; welche Ansicht sie traegt, entscheidet sein
 * Zustand (wie bei Rechnungen): Entwurf -> Editor mit „Versenden“ und
 * „Rechnung erstellen“; ab versendet -> schreibgeschuetzte Ansicht mit den
 * Aktionen des Status (Spec 23 B).
 */
function describe(status: QuoteStatus, validUntil: string, today: string): string {
  switch (status) {
    case "sent":
      return isExpired(status, validUntil, today)
        ? "Versendet, Frist abgelaufen — unveränderbar"
        : "Versendet, Antwort offen — unveränderbar";
    case "accepted":
      return "Vom Kunden angenommen — unveränderbar";
    case "declined":
      return "Vom Kunden abgelehnt — unveränderbar";
    case "invoiced":
      return "In eine Rechnung übernommen — unveränderbar";
    default:
      return "";
  }
}
export default async function AngebotPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!isUuid(id)) notFound();

  const activeOrg = await requireActiveOrg();
  if (!activeOrg) return null;

  const loaded = await getQuote(id, activeOrg.id);
  if (!loaded) notFound();

  const { quote, items, invoice, predecessor, successors } = loaded;
  const title = quote.number ? `Angebot ${quote.number}` : "Angebot";
  const status: QuoteStatus = isQuoteStatus(quote.status) ? quote.status : "draft";

  if (status !== "draft") {
    // Spec 24: Mail-Entwurf nur mit abgelegtem PDF.
    const [mailDraft, mailSettings, dispatch] = await Promise.all([
      quote.pdf_sha256 ? loadQuoteMailDraft(quote.id, activeOrg.id) : Promise.resolve(null),
      getMailSettings(activeOrg.id),
      listDispatch("quote", quote.id, activeOrg.id),
    ]);

    return (
      <div className="flex flex-col gap-5">
        <PageHeader
          title={title}
          description={`${formatDate(quote.issue_date)} · ${formatEuro(String(quote.total_gross))} · ${describe(status, quote.valid_until, todayIso())}`}
        />
        <QuoteDetail
          quote={quote}
          items={items}
          invoice={invoice}
          predecessor={predecessor}
          successors={successors}
          actions={
            <>
              {mailDraft ? (
                <SendMailDialog
                  kind="quote"
                  documentId={quote.id}
                  preview={{
                    to: mailDraft.to,
                    subject: mailDraft.subject,
                    body: mailDraft.body,
                    recipientFromImport: mailDraft.recipientFromImport,
                  }}
                  defaultWay={mailSettings?.default_way === "eml" ? "eml" : "mailto"}
                />
              ) : null}
              <QuoteActions
                quoteId={quote.id}
                status={status}
                pdfReady={quote.pdf_sha256 !== null}
                pdfMissing={quote.pdf_path !== null && quote.pdf_sha256 === null}
              />
            </>
          }
        />

        {mailDraft || dispatch.length > 0 ? (
          <DispatchLog kind="quote" documentId={quote.id} entries={dispatch} canConfirm={mailDraft !== null} />
        ) : null}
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
            ? `Nummer vergeben, Rechnung verworfen oder storniert — erneut bearbeitbar und übernehmbar.`
            : `Angelegt am ${formatDate(quote.created_at.slice(0, 10))}. Noch ohne Angebotsnummer.`
        }
        action={
          <div className="flex flex-wrap items-center gap-2">
            <IssueQuoteButton quoteId={quote.id} hasNumber={quote.number !== null} />
            <Button asChild>
              <Link href={`/rechnungen/neu?angebot=${quote.id}`}>Rechnung erstellen</Link>
            </Button>
          </div>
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
