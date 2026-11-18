import { redirect } from "next/navigation";

import { createClient } from "@/lib/supabase/server";
import { requireActiveOrg } from "@/lib/tenant/active-org";
import { todayIso } from "@/lib/invoice/format";
import { DEFAULT_VALIDITY_DAYS, addDaysIso, type FormQuoteInput } from "@/lib/quote/form";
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

export default async function NeuesAngebotPage() {
  const activeOrg = await requireActiveOrg();
  if (!activeOrg) return null;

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
        title="Neues Angebot"
        description="Entwurf anlegen. Frei änderbar, bis daraus eine Rechnung entsteht."
      />
      <QuoteForm profile={profile} initialValues={emptyInput()} />
    </div>
  );
}
