import { createClient } from "@/lib/supabase/server";
import type { Tables } from "@/lib/supabase/types";
import type { QuoteStatus } from "@/lib/quote/status";

/**
 * Lesezugriffe auf Angebote (Spec 23 A). Server-only (`createClient` liest
 * Cookies). Jede Abfrage filtert zusaetzlich zur RLS explizit auf den Mandanten.
 */

/** Nur die Spalten der Liste — Anschrift und Texte gehoeren in die Detailansicht. */
const LIST_COLUMNS =
  "id, number, status, buyer_name, issue_date, valid_until, total_net, total_gross, created_at" as const;

export type QuoteListRow = Pick<
  Tables<"quotes">,
  | "id"
  | "number"
  | "status"
  | "buyer_name"
  | "issue_date"
  | "valid_until"
  | "total_net"
  | "total_gross"
  | "created_at"
>;

/** Obergrenze der Liste. Filter nach Status seit 23 B; Seiten folgen bei Bedarf. */
export const QUOTE_LIST_LIMIT = 200;

export async function listQuotes(
  organizationId: string,
  status: QuoteStatus | null = null,
): Promise<QuoteListRow[]> {
  const supabase = await createClient();

  let query = supabase
    .from("quotes")
    .select(LIST_COLUMNS)
    .eq("organization_id", organizationId);
  if (status) query = query.eq("status", status);

  const { data } = await query
    .order("created_at", { ascending: false })
    .limit(QUOTE_LIST_LIMIT);

  return data ?? [];
}

export type LinkedInvoice = Pick<Tables<"invoices">, "id" | "number" | "status">;

export type QuoteWithItems = {
  quote: Tables<"quotes">;
  items: Tables<"quote_items">[];
  /** Die aktive (nicht stornierte) Rechnung aus diesem Angebot, falls es eine gibt. */
  invoice: LinkedInvoice | null;
  /** Spec 23 B: das Angebot, das dieses ersetzt (Vorversion). */
  predecessor: LinkedQuote | null;
  /** Spec 23 B: neuere Versionen, die dieses Angebot ersetzen. */
  successors: LinkedQuote[];
};

export type LinkedQuote = Pick<Tables<"quotes">, "id" | "number" | "status">;

export async function getQuote(
  quoteId: string,
  organizationId: string,
): Promise<QuoteWithItems | null> {
  const supabase = await createClient();

  const { data: quote, error } = await supabase
    .from("quotes")
    .select("*")
    .eq("id", quoteId)
    .eq("organization_id", organizationId)
    .maybeSingle();

  if (error || !quote) return null;

  const [
    { data: items },
    { data: invoice },
    { data: predecessor },
    { data: successors },
  ] = await Promise.all([
    supabase
      .from("quote_items")
      .select("*")
      .eq("quote_id", quoteId)
      .order("position", { ascending: true }),
    supabase
      .from("invoices")
      .select("id, number, status")
      .eq("organization_id", organizationId)
      .eq("quote_id", quoteId)
      .neq("status", "cancelled")
      .maybeSingle(),
    quote.supersedes_quote_id
      ? supabase
          .from("quotes")
          .select("id, number, status")
          .eq("organization_id", organizationId)
          .eq("id", quote.supersedes_quote_id)
          .maybeSingle()
      : Promise.resolve({ data: null }),
    supabase
      .from("quotes")
      .select("id, number, status")
      .eq("organization_id", organizationId)
      .eq("supersedes_quote_id", quoteId)
      .order("created_at", { ascending: true }),
  ]);

  return {
    quote,
    items: items ?? [],
    invoice: invoice ?? null,
    predecessor: predecessor ?? null,
    successors: successors ?? [],
  };
}
