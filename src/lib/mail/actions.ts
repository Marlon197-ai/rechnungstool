"use server";

import { revalidatePath } from "next/cache";

import { isArtifactFormat } from "@/lib/invoice/artifacts";
import { isUuid } from "@/lib/invoice/selection";
import { loadInvoiceMailDraft, loadQuoteMailDraft, logDispatch } from "@/lib/mail/document";
import { buildMailto } from "@/lib/mail/mailto";
import type { MailSettingsState, MailtoResult } from "@/lib/mail/state";
import { unknownPlaceholders, type MailKind } from "@/lib/mail/template";
import { checkRateLimit } from "@/lib/rate-limit";
import { isContextError, resolveFormContext } from "@/lib/tenant/form-context";

/**
 * Server Actions des Versands (Spec 24, guidelines 036). Die App versendet
 * nichts — sie bereitet vor und protokolliert.
 */

function detailPath(kind: MailKind, id: string): string {
  return kind === "invoice" ? `/rechnungen/${id}` : `/angebote/${id}`;
}

/** `mailto`-Weg: Link bauen, Download-Adresse liefern, `draft_created` protokollieren. */
export async function prepareMailto(
  kind: MailKind,
  documentId: string,
  rawFormat: string | null,
): Promise<MailtoResult> {
  const context = await resolveFormContext();
  if (isContextError(context)) return { status: "error", message: context.message };
  if ((kind !== "invoice" && kind !== "quote") || !isUuid(documentId)) {
    return { status: "error", message: "Ungültige Anfrage." };
  }

  // Review M1 (Spec 24): derselbe Zaehler wie die `.eml`-Route.
  const limit = await checkRateLimit("mail-draft");
  if (!limit.allowed) {
    return {
      status: "error",
      message: `Zu viele Mail-Entwürfe in kurzer Folge. Bitte in ${limit.retryAfterSeconds} Sekunden erneut versuchen.`,
    };
  }

  const draft =
    kind === "invoice"
      ? await loadInvoiceMailDraft(
          documentId,
          context.organizationId,
          isArtifactFormat(rawFormat) ? rawFormat : "zugferd",
        )
      : await loadQuoteMailDraft(documentId, context.organizationId);
  if (!draft) return { status: "error", message: "Zu diesem Beleg lässt sich kein Mail-Entwurf erzeugen." };

  const logged = await logDispatch({
    organizationId: context.organizationId,
    kind,
    documentId,
    event: "draft_created",
    way: "mailto",
    format: draft.format,
  });
  if (!logged) return { status: "error", message: "Der Entwurf konnte nicht protokolliert werden." };

  revalidatePath(detailPath(kind, documentId));
  const { href, truncated } = buildMailto(draft);
  return { status: "ok", href, truncated, downloadHref: draft.downloadHref };
}

/** „Als versendet markieren“ — ändert keinen Belegstatus (guidelines 036 P. 5). */
export async function confirmSent(
  kind: MailKind,
  documentId: string,
): Promise<{ status: "ok" } | { status: "error"; message: string }> {
  const context = await resolveFormContext();
  if (isContextError(context)) return { status: "error", message: context.message };
  if ((kind !== "invoice" && kind !== "quote") || !isUuid(documentId)) {
    return { status: "error", message: "Ungültige Anfrage." };
  }

  const logged = await logDispatch({
    organizationId: context.organizationId,
    kind,
    documentId,
    event: "sent_confirmed",
    way: null,
    format: null,
  });
  if (!logged) {
    return { status: "error", message: "Der Versand ließ sich für diesen Beleg nicht vermerken." };
  }

  revalidatePath(detailPath(kind, documentId));
  return { status: "ok" };
}

const FIELDS = [
  { name: "invoiceSubject", kind: "invoice", max: 200, line: true },
  { name: "invoiceBody", kind: "invoice", max: 5000, line: false },
  { name: "quoteSubject", kind: "quote", max: 200, line: true },
  { name: "quoteBody", kind: "quote", max: 5000, line: false },
] as const;

/** Vorlagen speichern (`/stammdaten/versand`). Leer heißt Standardtext. */
export async function saveMailSettings(
  _prev: MailSettingsState,
  formData: FormData,
): Promise<MailSettingsState> {
  const context = await resolveFormContext();
  if (isContextError(context)) return { status: "error", message: context.message };

  const values: Record<string, string> = {};
  const fieldErrors: Record<string, string> = {};

  for (const field of FIELDS) {
    const raw = formData.get(field.name);
    const value = (typeof raw === "string" ? raw : "").replace(/\r\n/g, "\n").trim();
    values[field.name] = value;

    if (value.length > field.max) {
      fieldErrors[field.name] = `Höchstens ${field.max} Zeichen.`;
    } else if (field.line && /[\r\n]/.test(value)) {
      fieldErrors[field.name] = "Der Betreff muss einzeilig sein.";
    } else {
      const unknown = unknownPlaceholders(value, field.kind);
      if (unknown.length > 0) {
        fieldErrors[field.name] = `Unbekannter Platzhalter: ${unknown.map((u) => `{${u}}`).join(", ")}`;
      }
    }
  }

  const rawWay = formData.get("defaultWay");
  const defaultWay = rawWay === "eml" ? "eml" : "mailto";

  if (Object.keys(fieldErrors).length > 0) {
    return {
      status: "error",
      message: "Bitte die markierten Felder korrigieren.",
      fieldErrors,
      values: { ...values, defaultWay },
    };
  }

  const nullIfEmpty = (value: string) => (value === "" ? null : value);
  const { error } = await context.supabase.from("mail_settings").upsert(
    {
      organization_id: context.organizationId,
      invoice_subject: nullIfEmpty(values.invoiceSubject),
      invoice_body: nullIfEmpty(values.invoiceBody),
      quote_subject: nullIfEmpty(values.quoteSubject),
      quote_body: nullIfEmpty(values.quoteBody),
      default_way: defaultWay,
      updated_at: new Date().toISOString(),
    },
    { onConflict: "organization_id" },
  );

  if (error) {
    return {
      status: "error",
      message: "Die Vorlagen konnten nicht gespeichert werden. Bitte erneut versuchen.",
      values: { ...values, defaultWay },
    };
  }

  revalidatePath("/stammdaten/versand");
  return { status: "success", message: "Gespeichert.", values: { ...values, defaultWay } };
}
