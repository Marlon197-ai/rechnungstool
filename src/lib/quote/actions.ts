"use server";

import { redirect } from "next/navigation";

import { isUuid } from "@/lib/invoice/selection";
import { MAX_AMOUNT, isAmountInRange, toDecimal } from "@/lib/invoice/money";
import { calculateTotals, type InvoiceTotals } from "@/lib/invoice/tax/engine";
import { formDataToQuoteInput, quoteFormToDraft, type FormQuoteInput } from "@/lib/quote/form";
import { quoteItemRows, quoteRow } from "@/lib/quote/rows";
import { quoteDraftSchema, type QuoteDraft } from "@/lib/quote/schema";
import type { QuoteFormState } from "@/lib/quote/state";
import type { Tables } from "@/lib/supabase/types";
import {
  fieldNameFromPath,
  isContextError,
  resolveFormContext,
} from "@/lib/tenant/form-context";

/**
 * Persistenz der Angebotsentwuerfe (Spec 23 A).
 *
 * Dieselben Regeln wie bei Rechnungen (`src/lib/invoice/actions.ts`):
 *  1. **Der Server rechnet neu** — Summen aus dem Client werden nicht gelesen.
 *  2. **Der Mandant kommt vom Server**, jede Abfrage filtert zusaetzlich zur
 *     RLS explizit auf ihn.
 *
 * Status und Nummer schreibt keine dieser Aktionen — das tun ausschliesslich
 * die Trigger bei der Uebernahme in die Rechnung (guidelines 035).
 */

function buildQuote(
  input: FormQuoteInput,
  profile: Tables<"profiles">,
): { draft: QuoteDraft; totals: InvoiceTotals } | QuoteFormState {
  const parsed = quoteDraftSchema.safeParse(quoteFormToDraft(input, profile));

  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};
    for (const issue of parsed.error.issues) {
      const key = fieldNameFromPath(issue.path);
      if (key && !(key in fieldErrors)) fieldErrors[key] = issue.message;
    }

    return {
      status: "error",
      message:
        Object.keys(fieldErrors).length > 0
          ? "Bitte die markierten Felder korrigieren."
          : "Das Angebot ist unvollständig. Bitte die Eingaben prüfen.",
      fieldErrors,
      values: input,
    };
  }

  const totals = calculateTotals(parsed.data);

  if (!isAmountInRange(toDecimal(totals.grandTotal))) {
    return {
      status: "error",
      message: `Die Angebotssumme überschreitet den zulässigen Höchstbetrag (${MAX_AMOUNT} €).`,
      values: input,
    };
  }

  return { draft: parsed.data, totals };
}

export async function createQuote(
  _prev: QuoteFormState,
  formData: FormData,
): Promise<QuoteFormState> {
  const context = await resolveFormContext();
  if (isContextError(context)) return context;

  const input = formDataToQuoteInput(formData);
  const built = buildQuote(input, context.profile);
  if ("status" in built) return built;

  const { draft, totals } = built;

  const { data: quote, error } = await context.supabase
    .from("quotes")
    .insert({ organization_id: context.organizationId, ...quoteRow(draft, totals) })
    .select("id")
    .single();

  if (error || !quote) {
    return {
      status: "error",
      message: "Das Angebot konnte nicht angelegt werden. Bitte erneut versuchen.",
      values: input,
    };
  }

  const { error: itemsError } = await context.supabase.rpc("replace_quote_items", {
    p_quote_id: quote.id,
    p_items: quoteItemRows(quote.id, draft, totals),
  });

  if (itemsError) {
    // Ein nummernloser Entwurf ist loeschbar — die Kompensation ist zulaessig.
    await context.supabase
      .from("quotes")
      .delete()
      .eq("id", quote.id)
      .eq("organization_id", context.organizationId);

    return {
      status: "error",
      message: "Die Positionen konnten nicht gespeichert werden. Bitte erneut versuchen.",
      values: input,
    };
  }

  redirect(`/angebote/${quote.id}`);
}

export async function updateQuote(
  _prev: QuoteFormState,
  formData: FormData,
): Promise<QuoteFormState> {
  const context = await resolveFormContext();
  if (isContextError(context)) return context;

  const quoteId = formData.get("quoteId");
  if (!isUuid(quoteId)) {
    return { status: "error", message: "Kein Angebot ausgewählt." };
  }

  const input = formDataToQuoteInput(formData);
  const built = buildQuote(input, context.profile);
  if ("status" in built) return built;

  const { draft, totals } = built;

  // Kopf und Positionen in einer Transaktion (Muster Review B5).
  const { data: saved, error } = await context.supabase.rpc("update_quote_draft", {
    p_quote_id: quoteId,
    p_organization_id: context.organizationId,
    p_head: quoteRow(draft, totals),
    p_items: quoteItemRows(quoteId, draft, totals),
  });

  if (error) {
    return {
      status: "error",
      message: "Das Angebot konnte nicht gespeichert werden. Bitte erneut versuchen.",
      values: input,
    };
  }

  if (!saved) {
    return {
      status: "error",
      message:
        "Dieses Angebot ist nicht mehr bearbeitbar — es wurde bereits in eine Rechnung übernommen.",
      values: input,
    };
  }

  redirect(`/angebote/${quoteId}`);
}

/**
 * Loescht einen nummernlosen Entwurf. Aufgerufen aus dem Bestaetigungsdialog,
 * nicht als Form Action — deshalb die ID als Parameter (wie `deleteDrafts`).
 * Bei Erfolg leitet sie auf die Liste um.
 */
export async function deleteQuote(quoteId: string): Promise<QuoteFormState> {
  const context = await resolveFormContext();
  if (isContextError(context)) return context;

  if (!isUuid(quoteId)) {
    return { status: "error", message: "Kein Angebot ausgewählt." };
  }

  // Die Policy laesst nur nummernlose Entwuerfe zu; `.select()` macht ein
  // stilles „0 Zeilen“ sichtbar.
  const { data: removed, error } = await context.supabase
    .from("quotes")
    .delete()
    .eq("id", quoteId)
    .eq("organization_id", context.organizationId)
    .eq("status", "draft")
    .is("number", null)
    .select("id");

  if (error || !removed || removed.length === 0) {
    return {
      status: "error",
      message:
        "Das Angebot lässt sich nicht löschen. Nur Entwürfe ohne vergebene Nummer sind löschbar.",
    };
  }

  redirect("/angebote");
}
