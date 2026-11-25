import { randomUUID } from "node:crypto";

import { ARTIFACT_BUCKET } from "@/lib/invoice/archive";
import { artifactFileName, type ArtifactFormat } from "@/lib/invoice/artifacts";
import { ensureArtifact, FinalizeContextError, loadContext } from "@/lib/invoice/finalize";
import { draftSellerSchema } from "@/lib/invoice/draft/schema";
import { formatDate, formatEuro } from "@/lib/invoice/format";
import { buildEml } from "@/lib/mail/eml";
import {
  fillTemplate,
  oneLine,
  resolveTemplate,
  validEmail,
  type MailKind,
} from "@/lib/mail/template";
import { quotePdfFileName } from "@/lib/quote/pdf";
import { createClient } from "@/lib/supabase/server";
import type { Tables } from "@/lib/supabase/types";

/**
 * Ein versendbarer Beleg mit fertig befuelltem Entwurf (Spec 24, guidelines 036).
 *
 * Server-only. Liest Beleg, Vorlage und Archivpfad mit der Session des
 * Nutzers (RLS) und filtert zusaetzlich explizit auf den Mandanten. Was nicht
 * versendet werden darf, kommt als `null` zurueck — die Routen machen daraus
 * ein 404, wie fuer einen fremden Beleg (Entscheidung C: storniertes Original
 * nein, Stornobeleg ja).
 */

type SupabaseClient = Awaited<ReturnType<typeof createClient>>;

export type MailFormat = ArtifactFormat | "pdf";

export type MailDraft = {
  kind: MailKind;
  documentId: string;
  to: string | null;
  /** Review N1 (Spec 24): Der Beleg stammt aus einem Datei-Import — die Adresse hat ein Modell gelesen. */
  recipientFromImport: boolean;
  subject: string;
  body: string;
  format: MailFormat;
  /** `sha256`: gespeicherte Pruefsumme des Anhangs, falls es eine gibt (Review I1). */
  attachment: { filename: string; contentType: string; path: string; sha256: string | null };
  /** Download-Adresse fuer den `mailto`-Weg (paralleler Download). */
  downloadHref: string;
};

const INVOICE_COLUMNS =
  "id, number, status, issue_date, total_gross, buyer_name, buyer_email, seller_snapshot, artifact_pdf_path, artifact_xml_path, output_mode" as const;

async function loadSettings(supabase: SupabaseClient, organizationId: string) {
  const { data } = await supabase
    .from("mail_settings")
    .select("*")
    .eq("organization_id", organizationId)
    .maybeSingle();
  return data as Tables<"mail_settings"> | null;
}

function fill(
  settings: Tables<"mail_settings"> | null,
  kind: MailKind,
  values: Record<string, string>,
): { subject: string; body: string } {
  const subjectTemplate = resolveTemplate(
    kind === "invoice" ? settings?.invoice_subject : settings?.quote_subject,
    kind,
    "subject",
  );
  const bodyTemplate = resolveTemplate(
    kind === "invoice" ? settings?.invoice_body : settings?.quote_body,
    kind,
    "body",
  );
  // Im Betreff einzeilig — auch wenn ein Empfaengername Umbrueche traegt.
  return {
    subject: oneLine(fillTemplate(subjectTemplate, values)),
    body: fillTemplate(bodyTemplate, values),
  };
}

export async function loadInvoiceMailDraft(
  invoiceId: string,
  organizationId: string,
  format: ArtifactFormat,
): Promise<MailDraft | null> {
  const supabase = await createClient();

  const { data: invoice } = await supabase
    .from("invoices")
    .select(INVOICE_COLUMNS)
    .eq("id", invoiceId)
    .eq("organization_id", organizationId)
    .maybeSingle();

  // Festgeschrieben und nicht storniert: Rechnung oder Stornobeleg.
  if (!invoice || invoice.status !== "finalized" || !invoice.number) return null;
  if (format === "xrechnung" && invoice.output_mode === "pdf_only") return null;

  const path = format === "zugferd" ? invoice.artifact_pdf_path : invoice.artifact_xml_path;
  if (!path) return null;

  const seller = draftSellerSchema.safeParse(invoice.seller_snapshot);
  const [settings, { count: importCount }] = await Promise.all([
    loadSettings(supabase, organizationId),
    supabase
      .from("import_jobs")
      .select("id", { count: "exact", head: true })
      .eq("organization_id", organizationId)
      .eq("invoice_id", invoice.id),
  ]);

  const { subject, body } = fill(settings, "invoice", {
    nummer: invoice.number,
    datum: formatDate(invoice.issue_date),
    betrag: formatEuro(String(invoice.total_gross)),
    empfaenger: oneLine(invoice.buyer_name ?? ""),
    firma: seller.success ? (seller.data.legalName ?? "") : "",
  });

  return {
    kind: "invoice",
    documentId: invoice.id,
    to: validEmail(invoice.buyer_email),
    recipientFromImport: (importCount ?? 0) > 0,
    subject,
    body,
    format,
    attachment: {
      filename: artifactFileName(invoice.number, format),
      contentType: format === "zugferd" ? "application/pdf" : "application/xml",
      path,
      // Review A-M1: Die bestaetigte Pruefsumme holt `mailDraftResponse`
      // (`invoiceAttachmentHash`) erst, wenn der Anhang gebaut wird — nicht
      // hier: Dieser Entwurf wird auch beim Anzeigen der Rechnungsseite
      // geladen, und ein GET soll nichts bestaetigen oder neu erzeugen.
      sha256: null,
    },
    downloadHref: `/api/invoices/${invoice.id}/download?format=${format}`,
  };
}

/** Unpassbare Pruefsumme: sperrt den Anhang, wenn das Archiv nicht bestaetigt ist. */
const BLOCKED_SHA256 = "0".repeat(64);

/**
 * Review A-M1: die bestaetigte Pruefsumme des Rechnungs-Anhangs. Ist das
 * Archiv nicht bestaetigbar, eine Pruefsumme, zu der kein Anhang passt.
 */
export async function invoiceAttachmentHash(invoiceId: string, format: ArtifactFormat): Promise<string> {
  try {
    const context = await loadContext(invoiceId);
    const check = await ensureArtifact(context, format === "zugferd" ? "zugferd_pdf" : "xrechnung_xml");
    return check.ok ? check.sha256 : BLOCKED_SHA256;
  } catch (error: unknown) {
    if (error instanceof FinalizeContextError) return BLOCKED_SHA256;
    throw error;
  }
}

export async function loadQuoteMailDraft(
  quoteId: string,
  organizationId: string,
): Promise<MailDraft | null> {
  const supabase = await createClient();

  const { data: quote } = await supabase
    .from("quotes")
    .select("id, number, issue_date, valid_until, total_gross, buyer_name, buyer_email, pdf_path, pdf_sha256")
    .eq("id", quoteId)
    .eq("organization_id", organizationId)
    .maybeSingle();

  // Nur mit bestaetigtem PDF (guidelines 035 P. 8).
  if (!quote || !quote.number || !quote.pdf_path || !quote.pdf_sha256) return null;

  const [{ data: profile }, settings] = await Promise.all([
    supabase.from("profiles").select("legal_name").eq("organization_id", organizationId).maybeSingle(),
    loadSettings(supabase, organizationId),
  ]);

  const { subject, body } = fill(settings, "quote", {
    nummer: quote.number,
    datum: formatDate(quote.issue_date),
    betrag: formatEuro(String(quote.total_gross)),
    empfaenger: oneLine(quote.buyer_name ?? ""),
    firma: profile?.legal_name ?? "",
    gueltig_bis: formatDate(quote.valid_until),
  });

  return {
    kind: "quote",
    documentId: quote.id,
    to: validEmail(quote.buyer_email),
    recipientFromImport: false,
    subject,
    body,
    format: "pdf",
    attachment: {
      filename: quotePdfFileName(quote.number),
      contentType: "application/pdf",
      path: quote.pdf_path,
      sha256: quote.pdf_sha256,
    },
    downloadHref: `/api/quotes/${quote.id}/pdf?download=1`,
  };
}

/** Bytes des archivierten Anhangs — `null`, wenn das Archiv ihn nicht liefert. */
export async function readAttachment(path: string): Promise<Uint8Array | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.storage.from(ARTIFACT_BUCKET).download(path);
  if (error || !data) return null;
  return new Uint8Array(await data.arrayBuffer());
}

/** Die `.eml`-Datei zum Entwurf. Kennung und Grenze zufaellig, Datum jetzt. */
export function renderEml(draft: MailDraft, bytes: Uint8Array): string {
  const token = randomUUID();
  return buildEml({
    to: draft.to,
    subject: draft.subject,
    body: draft.body,
    attachment: { filename: draft.attachment.filename, contentType: draft.attachment.contentType, bytes },
    messageId: `<${token}@erechnung.local>`,
    date: new Date(),
    boundary: `=_erechnung_${token.replace(/-/g, "")}`,
  });
}

/** Dateiname der `.eml` — ASCII, ohne Pfadzeichen. */
export function emlFileName(draft: MailDraft): string {
  const base = draft.attachment.filename.replace(/\.[a-z]+$/i, "").replace(/[^A-Za-z0-9._-]/g, "-");
  return `Entwurf_${base}.eml`;
}

/**
 * Versandprotokoll schreiben (guidelines 036 P. 5). Gibt `false` zurueck,
 * wenn die Datenbank ablehnt; nie mit Inhalt im Log (Kernprinzip 5).
 */
export async function logDispatch(input: {
  organizationId: string;
  kind: MailKind;
  documentId: string;
  event: "draft_created" | "sent_confirmed";
  way: "eml" | "mailto" | null;
  format: MailFormat | null;
}): Promise<boolean> {
  const supabase = await createClient();
  const { error } = await supabase.from("document_dispatch_log").insert({
    organization_id: input.organizationId,
    invoice_id: input.kind === "invoice" ? input.documentId : null,
    quote_id: input.kind === "quote" ? input.documentId : null,
    event: input.event,
    way: input.way,
    format: input.format,
  });
  return !error;
}
