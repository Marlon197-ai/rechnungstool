"use server";

import { redirect } from "next/navigation";

import { sellerFromProfile } from "@/lib/invoice/adapters/form";
import { isUuid } from "@/lib/invoice/selection";
import { MAX_AMOUNT, isAmountInRange, toDecimal } from "@/lib/invoice/money";
import { calculateTotals, type InvoiceTotals } from "@/lib/invoice/tax/engine";
import { QuotePdfMismatchError, storeQuotePdf } from "@/lib/quote/archive";
import { formDataToQuoteInput, quoteFormToDraft, type FormQuoteInput } from "@/lib/quote/form";
import { QuotePdfError, storedQuoteToDraft } from "@/lib/quote/pdf";
import { canSupersede, isQuoteStatus } from "@/lib/quote/status";
import { quoteItemRows, quoteRow } from "@/lib/quote/rows";
import { quoteDraftSchema, type QuoteDraft } from "@/lib/quote/schema";
import type { QuoteFormState } from "@/lib/quote/state";
import type { Tables } from "@/lib/supabase/types";
import {
  fieldNameFromPath,
  type FormContext,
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

  // Spec 23 B, „Neue Version“ (guidelines 035 P. 11): Vorgaenger nur aus dem
  // eigenen Mandanten und nur, wenn er beim Kunden lag. Der Fremdschluessel
  // (organization_id, supersedes_quote_id) sichert den Mandanten zusaetzlich.
  const rawPrevious = formData.get("supersedesQuoteId");
  let supersedesQuoteId: string | null = null;
  if (rawPrevious !== null && rawPrevious !== "") {
    if (!isUuid(rawPrevious)) {
      return { status: "error", message: "Ungültiger Bezug auf das Vorgängerangebot.", values: input };
    }
    const { data: previous } = await context.supabase
      .from("quotes")
      .select("status")
      .eq("id", rawPrevious)
      .eq("organization_id", context.organizationId)
      .maybeSingle();
    if (!previous || !isQuoteStatus(previous.status) || !canSupersede(previous.status)) {
      return {
        status: "error",
        message: "Eine neue Version gibt es nur zu einem versendeten, nicht abgerechneten Angebot.",
        values: input,
      };
    }
    supersedesQuoteId = rawPrevious;
  }

  const { data: quote, error } = await context.supabase
    .from("quotes")
    .insert({
      organization_id: context.organizationId,
      ...quoteRow(draft, totals),
      supersedes_quote_id: supersedesQuoteId,
    })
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

// ---------------------------------------------------------------------------
// Spec 23 B — Versenden, Entscheidung, PDF
// ---------------------------------------------------------------------------

type LoadedQuote = { quote: Tables<"quotes">; items: Tables<"quote_items">[] };

async function loadQuote(
  context: FormContext,
  quoteId: string,
): Promise<LoadedQuote | null> {
  const { data: quote } = await context.supabase
    .from("quotes")
    .select("*")
    .eq("id", quoteId)
    .eq("organization_id", context.organizationId)
    .maybeSingle();
  if (!quote) return null;

  const { data: items } = await context.supabase
    .from("quote_items")
    .select("*")
    .eq("quote_id", quoteId)
    .order("position", { ascending: true });

  return { quote, items: items ?? [] };
}

/** Legt das PDF ab; liefert eine Meldung statt zu werfen (Angebot bleibt versendet). */
async function tryStorePdf(
  context: FormContext,
  quoteId: string,
): Promise<string | null> {
  const loaded = await loadQuote(context, quoteId);
  if (!loaded) return "Das Angebot wurde nicht gefunden.";

  try {
    await storeQuotePdf({ supabase: context.supabase, profile: context.profile, ...loaded });
    return null;
  } catch (error) {
    if (error instanceof QuotePdfError || error instanceof QuotePdfMismatchError) {
      return error.message;
    }
    return "Das PDF konnte nicht erzeugt oder abgelegt werden.";
  }
}

/**
 * „Versenden“: Angebot festschreiben, Nummer vergeben, PDF ablegen
 * (guidelines 035 P. 7/8). Die App verschickt nichts.
 *
 * Scheitert nur das PDF, ist das Angebot trotzdem versendet — die Detailseite
 * bietet dann „PDF erzeugen“. Bei Erfolg leitet die Aktion auf die Detailseite.
 */
export async function issueQuote(quoteId: string): Promise<QuoteFormState> {
  const context = await resolveFormContext();
  if (isContextError(context)) return context;
  if (!isUuid(quoteId)) return { status: "error", message: "Kein Angebot ausgewählt." };

  const loaded = await loadQuote(context, quoteId);
  if (!loaded) return { status: "error", message: "Das Angebot wurde nicht gefunden." };

  // Vor dem Festschreiben: vollstaendig und mit Absender. Danach ist es zu spaet
  // — ein versendetes Angebot laesst sich nicht mehr bearbeiten.
  if (loaded.quote.status === "draft") {
    try {
      storedQuoteToDraft(loaded.quote, loaded.items);
    } catch {
      return {
        status: "error",
        message: "Das Angebot ist unvollständig. Bitte erst bearbeiten und speichern.",
      };
    }
    if (!sellerFromProfile(context.profile).legalName?.trim()) {
      return {
        status: "error",
        message: "In den Stammdaten fehlt der Firmenname. Bitte erst die Stammdaten ergänzen.",
      };
    }
  }

  const { error } = await context.supabase.rpc("issue_quote", { p_quote_id: quoteId });
  if (error) {
    return {
      status: "error",
      message: "Das Angebot konnte nicht versendet werden. Nur Entwürfe mit Positionen lassen sich versenden.",
    };
  }

  const pdfProblem = await tryStorePdf(context, quoteId);
  if (pdfProblem) {
    return {
      status: "error",
      message: `Das Angebot ist festgeschrieben, aber das PDF fehlt noch: ${pdfProblem}`,
    };
  }

  redirect(`/angebote/${quoteId}`);
}

/** Antwort des Kunden festhalten (guidelines 035 P. 10, Entscheidung C). */
export async function setQuoteDecision(
  quoteId: string,
  decision: "accepted" | "declined",
): Promise<QuoteFormState> {
  const context = await resolveFormContext();
  if (isContextError(context)) return context;
  if (!isUuid(quoteId) || (decision !== "accepted" && decision !== "declined")) {
    return { status: "error", message: "Ungültige Anfrage." };
  }

  const { error } = await context.supabase.rpc("set_quote_decision", {
    p_quote_id: quoteId,
    p_decision: decision,
  });
  if (error) {
    return {
      status: "error",
      message: "Der Status ließ sich nicht ändern. Nur versendete Angebote können angenommen oder abgelehnt werden.",
    };
  }

  redirect(`/angebote/${quoteId}`);
}

/** „PDF erzeugen“ nach gescheiterter Ablage — byte-gleich aus den eingefrorenen Daten. */
export async function regenerateQuotePdf(quoteId: string): Promise<QuoteFormState> {
  const context = await resolveFormContext();
  if (isContextError(context)) return context;
  if (!isUuid(quoteId)) return { status: "error", message: "Kein Angebot ausgewählt." };

  const pdfProblem = await tryStorePdf(context, quoteId);
  if (pdfProblem) return { status: "error", message: pdfProblem };

  redirect(`/angebote/${quoteId}`);
}
