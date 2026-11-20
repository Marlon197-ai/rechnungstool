import { redirect } from "next/navigation";

import { createClient } from "@/lib/supabase/server";
import { requireActiveOrg } from "@/lib/tenant/active-org";
import type { FormInvoiceInput } from "@/lib/invoice/adapters/form";
import { quoteToInvoiceFormInput } from "@/lib/invoice/adapters/quote";
import { formatDate, todayIso } from "@/lib/invoice/format";
import { isUuid } from "@/lib/invoice/selection";
import { getQuote } from "@/lib/quote/queries";
import { canInvoice, isQuoteStatus } from "@/lib/quote/status";
import { PageHeader } from "@/components/page-header";
import { InvoiceForm } from "@/components/invoice/invoice-form";

function emptyInput(): FormInvoiceInput {
  return {
    issueDate: todayIso(),
    serviceDate: "",
    buyerReference: "",
    notes: "",
    buyerName: "",
    buyerAddressLine1: "",
    buyerAddressLine2: "",
    buyerPostalCode: "",
    buyerCity: "",
    buyerCountryCode: "DE",
    buyerVatId: "",
    buyerEmail: "",
    // Spec 13 / guidelines 019: Die E-Rechnung ist der Regelfall, der PDF-Pfad
    // die bewusste Ausnahme — also vorbelegt, nicht abgefragt.
    outputMode: "erechnung",
    lines: [],
  };
}

export default async function NeueRechnungPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const activeOrg = await requireActiveOrg();
  if (!activeOrg) return null;

  const supabase = await createClient();
  const { data: profile } = await supabase
    .from("profiles")
    .select("*")
    .eq("organization_id", activeOrg.id)
    .maybeSingle();

  if (!profile) redirect("/stammdaten");

  // Spec 23 A/B: `?angebot=<id>` befuellt das Formular aus einem Angebot vor.
  // Uebernehmbar sind Entwurf, versendet und angenommen (guidelines 035
  // P. 7/10), nie abgelehnt; ist das Angebot schon in eine Rechnung
  // uebernommen, fuehrt der Weg dorthin statt zu einem zweiten Formular.
  const { angebot } = await searchParams;
  let initialValues = emptyInput();
  let fromQuote: { id: string; label: string } | undefined;

  if (angebot !== undefined) {
    const loaded = isUuid(angebot) ? await getQuote(angebot, activeOrg.id) : null;
    if (!loaded) redirect("/angebote");
    if (loaded.invoice) redirect(`/rechnungen/${loaded.invoice.id}`);
    if (!isQuoteStatus(loaded.quote.status) || !canInvoice(loaded.quote.status)) {
      redirect(`/angebote/${loaded.quote.id}`);
    }

    initialValues = quoteToInvoiceFormInput(loaded.quote, loaded.items, todayIso());
    fromQuote = {
      id: loaded.quote.id,
      label: loaded.quote.number
        ? `Angebot ${loaded.quote.number}`
        : `dem Angebot vom ${formatDate(loaded.quote.issue_date)}`,
    };
  }

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Neue Rechnung"
        description="Entwurf anlegen. Die Rechnungsnummer wird erst beim Finalisieren vergeben — ein verworfener Entwurf reißt keine Lücke."
      />

      {/* Der Readiness-Banner steht seit Spec 13 im Formular: Welche
          Verkaeuferangaben Pflicht sind, haengt am gewaehlten Ausgabepfad, und
          den waehlt der Nutzer dort. */}
      <InvoiceForm profile={profile} initialValues={initialValues} fromQuote={fromQuote} />
    </div>
  );
}
