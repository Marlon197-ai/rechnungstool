import { createClient } from "@/lib/supabase/server";
import type { Tables } from "@/lib/supabase/types";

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

/** Obergrenze der Liste, bis 23 B Filter und Seiten bringt. */
export const QUOTE_LIST_LIMIT = 200;

export async function listQuotes(organizationId: string): Promise<QuoteListRow[]> {
  const supabase = await createClient();

  const { data } = await supabase
    .from("quotes")
    .select(LIST_COLUMNS)
    .eq("organization_id", organizationId)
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
};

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

  const [{ data: items }, { data: invoice }] = await Promise.all([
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
  ]);

  return { quote, items: items ?? [], invoice: invoice ?? null };
}
