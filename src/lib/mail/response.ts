import {
  emlFileName,
  logDispatch,
  readAttachment,
  renderEml,
  type MailDraft,
} from "@/lib/mail/document";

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
