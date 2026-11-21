import Link from "next/link";
import { FileSignature } from "lucide-react";

import { createClient } from "@/lib/supabase/server";

/**
 * Rueckverweis von der Rechnung auf ihr Angebot (Spec 23 B). Server
 * Component; ohne `quote_id` oder ohne sichtbares Angebot zeichnet sie nichts.
 */
export async function QuoteBacklink({
  quoteId,
  organizationId,
}: {
  quoteId: string | null;
  organizationId: string;
}) {
  if (!quoteId) return null;

  const supabase = await createClient();
  const { data: quote } = await supabase
    .from("quotes")
    .select("id, number")
    .eq("id", quoteId)
    .eq("organization_id", organizationId)
    .maybeSingle();

  if (!quote) return null;

  return (
    <p className="text-muted-foreground -mt-2 flex items-center gap-1.5 text-sm">
      <FileSignature className="size-3.5 shrink-0" aria-hidden />
      Aus
      <Link
        href={`/angebote/${quote.id}`}
        className="text-primary focus-visible:ring-ring/50 rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-3"
      >
        {quote.number ? `Angebot ${quote.number}` : "einem Angebot"}
      </Link>
    </p>
  );
}
