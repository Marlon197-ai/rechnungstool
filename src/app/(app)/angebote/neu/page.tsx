import { redirect } from "next/navigation";

import { createClient } from "@/lib/supabase/server";
import { requireActiveOrg } from "@/lib/tenant/active-org";
import { todayIso } from "@/lib/invoice/format";
import { isUuid } from "@/lib/invoice/selection";
import {
  DEFAULT_VALIDITY_DAYS,
  addDaysIso,
  storedQuoteToFormInput,
  type FormQuoteInput,
} from "@/lib/quote/form";
import { getQuote } from "@/lib/quote/queries";
import { canSupersede, isQuoteStatus } from "@/lib/quote/status";
import { PageHeader } from "@/components/page-header";
import { QuoteForm } from "@/components/quote/quote-form";

function emptyInput(): FormQuoteInput {
  const today = todayIso();
  return {
    issueDate: today,
    validUntil: addDaysIso(today, DEFAULT_VALIDITY_DAYS),
    buyerReference: "",
    intro: "",
    notes: "",
    buyerName: "",
    buyerAddressLine1: "",
    buyerAddressLine2: "",
    buyerPostalCode: "",
    buyerCity: "",
    buyerCountryCode: "DE",
    buyerVatId: "",
    buyerEmail: "",
    lines: [],
  };
}

export default async function NeuesAngebotPage({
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

  // Spec 23 B, „Neue Version“ (guidelines 035 P. 11): `?von=<id>` kopiert ein
  // versendetes Angebot als nummernlosen Entwurf. Datum und Frist starten neu.
  const { von } = await searchParams;
  let initialValues = emptyInput();
  let previous: { id: string; number: string } | undefined;

  if (von !== undefined) {
    const loaded = isUuid(von) ? await getQuote(von, activeOrg.id) : null;
    if (!loaded) redirect("/angebote");
    if (!isQuoteStatus(loaded.quote.status) || !canSupersede(loaded.quote.status)) {
      redirect(`/angebote/${loaded.quote.id}`);
    }
    const fresh = emptyInput();
    initialValues = {
      ...storedQuoteToFormInput(loaded.quote, loaded.items),
      issueDate: fresh.issueDate,
      validUntil: fresh.validUntil,
    };
    previous = { id: loaded.quote.id, number: loaded.quote.number ?? "" };
  }

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title={previous ? "Neue Version" : "Neues Angebot"}
        description={
          previous
            ? `Kopie von Angebot ${previous.number}. Das versendete Angebot bleibt unverändert; die neue Version bekommt beim Versenden eine eigene Nummer.`
            : "Entwurf anlegen. Frei änderbar bis zum Versenden."
        }
      />
      <QuoteForm
        profile={profile}
        initialValues={initialValues}
        supersedesQuoteId={previous?.id}
      />
    </div>
  );
}
