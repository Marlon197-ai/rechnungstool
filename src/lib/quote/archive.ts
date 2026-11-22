import { createHash } from "node:crypto";

import { ARTIFACT_BUCKET } from "@/lib/invoice/archive";
import { gateToken } from "@/lib/invoice/gate";
import { generateQuotePdf } from "@/lib/invoice/generate/pdf/build";
import { quotePdfInput, quotePdfPath } from "@/lib/quote/pdf";
import type { createClient } from "@/lib/supabase/server";
import type { Tables } from "@/lib/supabase/types";

/**
 * Ablage des Angebots-PDF (Spec 23 B, guidelines 035 P. 8).
 *
 * Muster wie `archiveArtifacts` (Review B4): Reservierung mit erwartetem
 * SHA-256 ueber den Serverpfad (Gate), Upload ohne Ueberschreiben, Byte-
 * Gegenprobe, wenn schon etwas liegt, dann die Pruefsumme festschreiben.
 *
 * Idempotent: Liegt das PDF schon und ist bestaetigt, passiert nichts. Liegt
 * es, ist aber nicht bestaetigt (Abbruch nach dem Upload), wird es nur
 * verglichen und bestaetigt.
 */

type SupabaseClient = Awaited<ReturnType<typeof createClient>>;

export class QuotePdfMismatchError extends Error {}

function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export async function storeQuotePdf({
  supabase,
  quote,
  items,
  profile,
}: {
  supabase: SupabaseClient;
  quote: Tables<"quotes">;
  items: Tables<"quote_items">[];
  profile: Tables<"profiles">;
}): Promise<void> {
  if (quote.pdf_sha256) return;

  const path = quote.pdf_path;
  if (!path || path !== quotePdfPath(quote.organization_id, quote.id)) {
    throw new Error("Das Angebot ist nicht versendet — es hat keinen PDF-Pfad.");
  }

  const bytes = await generateQuotePdf(quotePdfInput(quote, items, profile));
  const sha256 = digest(bytes);
  const token = gateToken();

  const { error: reserveError } = await supabase.rpc("reserve_quote_pdf_upload", {
    p_quote_id: quote.id,
    p_sha256: sha256,
    p_gate_token: token,
  });
  if (reserveError) {
    throw new Error(`Angebots-PDF konnte nicht reserviert werden: ${reserveError.message}`);
  }

  const upload = () =>
    supabase.storage
      .from(ARTIFACT_BUCKET)
      .upload(path, bytes, { contentType: "application/pdf", upsert: false });

  const { error: uploadError } = await upload();

  if (uploadError) {
    // Der einzige harmlose Grund: Es liegt schon da. Nachgesehen statt aus der
    // Fehlermeldung gelesen.
    const { data } = await supabase.storage.from(ARTIFACT_BUCKET).download(path);
    if (!data) {
      throw new Error(`Angebots-PDF konnte nicht abgelegt werden: ${uploadError.message}`);
    }
    const stored = digest(new Uint8Array(await data.arrayBuffer()));
    if (stored !== sha256) {
      // Review N2: Ein unbestaetigtes, abweichendes Objekt (z. B. im
      // Reservierungsfenster untergeschoben) wird geraeumt und das erzeugte
      // neu abgelegt. Das Loeschen erlaubt die Policy nur der reservierenden
      // Person und nur vor der Bestaetigung. Verweigert die Policy, liefert
      // `remove` eine leere Liste ohne Fehler — deshalb wird die Liste geprueft.
      const { data: removed } = await supabase.storage.from(ARTIFACT_BUCKET).remove([path]);
      const { error: retryError } =
        removed && removed.length > 0 ? await upload() : { error: new Error("not removed") };
      if (retryError) {
        throw new QuotePdfMismatchError(
          "Am Ablagepfad liegt ein anderes Dokument als das erzeugte. Es wird nicht überschrieben.",
        );
      }
    }
  }

  const { error: confirmError } = await supabase.rpc("confirm_quote_pdf", {
    p_quote_id: quote.id,
    p_sha256: sha256,
    p_gate_token: token,
  });
  if (confirmError) {
    throw new Error(`Angebots-PDF konnte nicht bestätigt werden: ${confirmError.message}`);
  }
}
