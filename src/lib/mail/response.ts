import {
  emlFileName,
  invoiceAttachmentHash,
  logDispatch,
  readAttachment,
  renderEml,
  type MailDraft,
} from "@/lib/mail/document";
import { attachmentMatches } from "@/lib/mail/guards";
import { checkRateLimit } from "@/lib/rate-limit";

/**
 * Review M1/N2 (Spec 24): Vor jedem Storage-Zugriff — Herkunft der Anfrage und
 * Zaehler je Nutzer (Reihenfolge nach Befund R6: Die Meldung des Zaehlers steht
 * vor jeder anderen, weil er sein Token ohnehin zieht). `null` heisst: weiter.
 */
export async function guardMailDraftRequest(foreign: boolean): Promise<Response | null> {
  if (foreign) {
    return Response.json(
      { error: "Mail-Entwürfe lassen sich nur aus der App heraus erzeugen." },
      { status: 403 },
    );
  }
  const limit = await checkRateLimit("mail-draft");
  if (!limit.allowed) {
    return Response.json(
      { error: `Zu viele Mail-Entwürfe in kurzer Folge. Bitte in ${limit.retryAfterSeconds} Sekunden erneut versuchen.` },
      { status: 429, headers: { "retry-after": String(limit.retryAfterSeconds) } },
    );
  }
  return null;
}

/**
 * Gemeinsame Antwort der beiden `mail-draft`-Routen: Anhang aus dem Archiv,
 * Protokoll `draft_created`, `.eml` als Download.
 *
 * Kein Entwurf ohne Protokoll: Lehnt die Datenbank den Eintrag ab (z. B.
 * Karenzsperre), gibt es auch keine Datei.
 */
export async function mailDraftResponse(draft: MailDraft, organizationId: string): Promise<Response> {
  const bytes = await readAttachment(draft.attachment.path);
  if (!bytes) {
    return Response.json({ error: "Der archivierte Beleg ist nicht abrufbar." }, { status: 404 });
  }

  // Review I1: Was angehaengt wird, muss das Festgeschriebene sein.
  // Review A-M1: bei Rechnungen die bestaetigte Pruefsumme des Archivs.
  const expected =
    draft.kind === "invoice" && draft.format !== "pdf"
      ? await invoiceAttachmentHash(draft.documentId, draft.format)
      : draft.attachment.sha256;
  if (!attachmentMatches(bytes, expected)) {
    return Response.json(
      { error: "Der archivierte Beleg weicht von der festgeschriebenen Prüfsumme ab. Es wird kein Entwurf erzeugt." },
      { status: 409 },
    );
  }

  const logged = await logDispatch({
    organizationId,
    kind: draft.kind,
    documentId: draft.documentId,
    event: "draft_created",
    way: "eml",
    format: draft.format,
  });
  if (!logged) {
    return Response.json(
      { error: "Der Entwurf konnte nicht protokolliert werden. Bitte erneut versuchen." },
      { status: 409 },
    );
  }

  return new Response(renderEml(draft, bytes), {
    status: 200,
    headers: {
      "content-type": "message/rfc822",
      "content-disposition": `attachment; filename="${emlFileName(draft)}"`,
      "cache-control": "no-store",
    },
  });
}
