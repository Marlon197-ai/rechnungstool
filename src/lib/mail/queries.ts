import type { MailKind } from "@/lib/mail/template";
import { createClient } from "@/lib/supabase/server";
import type { Tables } from "@/lib/supabase/types";

/**
 * Lesezugriffe auf Vorlagen und Versandprotokoll (Spec 24). Server-only;
 * jede Abfrage filtert zusaetzlich zur RLS explizit auf den Mandanten.
 */

export type DispatchEntry = Pick<
  Tables<"document_dispatch_log">,
  "id" | "event" | "way" | "format" | "created_at"
>;

export async function listDispatch(
  kind: MailKind,
  documentId: string,
  organizationId: string,
): Promise<DispatchEntry[]> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("document_dispatch_log")
    .select("id, event, way, format, created_at")
    .eq("organization_id", organizationId)
    .eq(kind === "invoice" ? "invoice_id" : "quote_id", documentId)
    .order("created_at", { ascending: false })
    .limit(50);
  return data ?? [];
}

/** Welche dieser Rechnungen sind als versendet bestaetigt? (Hinweis in der Liste, Entscheidung B) */
export async function sentInvoiceIds(organizationId: string, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const supabase = await createClient();
  const { data } = await supabase
    .from("document_dispatch_log")
    .select("invoice_id")
    .eq("organization_id", organizationId)
    .eq("event", "sent_confirmed")
    .in("invoice_id", ids);
  return new Set((data ?? []).map((row) => row.invoice_id).filter((id): id is string => id !== null));
}

export async function getMailSettings(organizationId: string): Promise<Tables<"mail_settings"> | null> {
  const supabase = await createClient();
  const { data } = await supabase
    .from("mail_settings")
    .select("*")
    .eq("organization_id", organizationId)
    .maybeSingle();
  return data;
}
