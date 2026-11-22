import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { createClient } from "@/lib/supabase/server";
import { requireActiveOrg } from "@/lib/tenant/active-org";
import { draftToFormInput, getDraft, getRelatedInvoice } from "@/lib/invoice/queries";
import { formatDate, formatEuro } from "@/lib/invoice/format";
import { stornoGuard } from "@/lib/invoice/storno-flow";
import { PageHeader } from "@/components/page-header";
import { InvoiceForm } from "@/components/invoice/invoice-form";
import { invoiceStatusInfo } from "@/components/invoice/invoice-status";
import { InvoiceDetail } from "@/components/invoice/invoice-detail";
import { DownloadMenu } from "@/components/invoice/download-menu";
import { Button } from "@/components/ui/button";
import { QuoteBacklink } from "@/components/quote/quote-backlink";
import { DispatchLog } from "@/components/mail/dispatch-log";
import { SendMailDialog } from "@/components/mail/send-mail-dialog";
import { loadInvoiceMailDraft } from "@/lib/mail/document";
import { getMailSettings, listDispatch } from "@/lib/mail/queries";

export default async function RechnungPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;

  const activeOrg = await requireActiveOrg();
  if (!activeOrg) return null;

  const draft = await getDraft(id, activeOrg.id);
  if (!draft) notFound();

  const supabase = await createClient();
  const { data: profile } = await supabase
    .from("profiles")
    .select("*")
    .eq("organization_id", activeOrg.id)
    .maybeSingle();

  if (!profile) redirect("/stammdaten");

  // Finalisierte und stornierte Rechnungen sind unveraenderbar (GoBD, auf
  // DB-Ebene erzwungen) — statt des Editors zeigt diese Route dann die
  // schreibgeschuetzte Detailansicht (Spec 09). Der Statuszweig sitzt hier und
  // nicht in einer zweiten Route: Eine Rechnung hat eine Adresse, und welche
  // Ansicht sie traegt, entscheidet ihr Zustand.
  if (draft.invoice.status !== "draft") {
    const invoice = draft.invoice;
    const status = invoiceStatusInfo(invoice);
    const related = await getRelatedInvoice(invoice, activeOrg.id);
    const canCancel = stornoGuard(invoice).ok;

    // Spec 24: Mail-Entwurf nur fuer festgeschriebene, nicht stornierte Belege
    // (Rechnung oder Stornobeleg, Entscheidung C). Der Entwurf ist zugleich
    // die Vorschau im Dialog.
    const [mailDraft, mailSettings, dispatch] = await Promise.all([
      invoice.status === "finalized"
        ? loadInvoiceMailDraft(invoice.id, activeOrg.id, "zugferd")
        : Promise.resolve(null),
      getMailSettings(activeOrg.id),
      listDispatch("invoice", invoice.id, activeOrg.id),
    ]);

    return (
      <div className="flex flex-col gap-5">
        <PageHeader
          title={invoice.number ?? "Rechnung"}
          description={
            status.kind === "cancelled"
              ? `${formatDate(invoice.issue_date)} · ${formatEuro(String(invoice.total_gross))} · storniert, unveränderbar`
              : status.kind === "storno"
                ? `${formatDate(invoice.issue_date)} · ${formatEuro(String(invoice.total_gross))} · Gegenbeleg, unveränderbar`
                : `${formatDate(invoice.issue_date)} · ${formatEuro(String(invoice.total_gross))} · festgeschrieben, unveränderbar`
          }
          action={
            <div className="flex flex-wrap items-center gap-2">
              {mailDraft ? (
                <SendMailDialog
                  kind="invoice"
                  documentId={invoice.id}
                  preview={{
                    to: mailDraft.to,
                    subject: mailDraft.subject,
                    body: mailDraft.body,
                    recipientFromImport: mailDraft.recipientFromImport,
                  }}
                  defaultWay={mailSettings?.default_way === "eml" ? "eml" : "mailto"}
                  formats={invoice.output_mode === "pdf_only" ? ["zugferd"] : ["zugferd", "xrechnung"]}
                />
              ) : null}
              <DownloadMenu
                invoiceId={invoice.id}
                outputMode={invoice.output_mode}
                disabled={invoice.artifact_pdf_path === null}
              />
              {canCancel ? (
                <Button asChild variant="outline">
                  <Link href={`/rechnungen/${invoice.id}/stornieren`}>Stornieren</Link>
                </Button>
              ) : null}
            </div>
          }
        />

        <QuoteBacklink quoteId={invoice.quote_id} organizationId={activeOrg.id} />

        <InvoiceDetail invoice={invoice} items={draft.items} related={related} />

        {mailDraft || dispatch.length > 0 ? (
          <DispatchLog
            kind="invoice"
            documentId={invoice.id}
            entries={dispatch}
            canConfirm={invoice.status === "finalized"}
          />
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Entwurf bearbeiten"
        description={`Angelegt am ${formatDate(draft.invoice.created_at.slice(0, 10))}. Noch ohne Rechnungsnummer.`}
        action={
          <Button asChild>
            <Link href={`/rechnungen/${draft.invoice.id}/finalisieren`}>
              Prüfen und finalisieren
            </Link>
          </Button>
        }
      />

      <QuoteBacklink quoteId={draft.invoice.quote_id} organizationId={activeOrg.id} />

      {/* Readiness- und Pflichtangaben-Banner stehen im Formular (Spec 13) —
          beide haengen an Werten, die dort gerade bearbeitet werden. */}
      <InvoiceForm
        profile={profile}
        initialValues={draftToFormInput(draft)}
        invoiceId={draft.invoice.id}
      />
    </div>
  );
}
