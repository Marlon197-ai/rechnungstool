import { redirect } from "next/navigation";

import { createClient } from "@/lib/supabase/server";
import { requireActiveOrg } from "@/lib/tenant/active-org";
import type { FormInvoiceInput } from "@/lib/invoice/adapters/form";
import { todayIso } from "@/lib/invoice/format";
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

export default async function NeueRechnungPage() {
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
        title="Neue Rechnung"
        description="Entwurf anlegen. Die Rechnungsnummer wird erst beim Finalisieren vergeben — ein verworfener Entwurf reißt keine Lücke."
      />

      {/* Der Readiness-Banner steht seit Spec 13 im Formular: Welche
          Verkaeuferangaben Pflicht sind, haengt am gewaehlten Ausgabepfad, und
          den waehlt der Nutzer dort. */}
      <InvoiceForm profile={profile} initialValues={emptyInput()} />
    </div>
  );
}
