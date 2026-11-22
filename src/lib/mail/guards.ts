import { createHash } from "node:crypto";

/**
 * Pruefungen der Mail-Entwurfs-Routen (Security-Review Spec 24, 22.11.2026).
 * Reine Funktionen, damit sie ohne Server testbar sind.
 */

/**
 * Review N2: Die Routen schreiben bei einem `GET` ins Versandprotokoll. Mit
 * `SameSite=Lax` schickt der Browser die Sitzung auch bei einer Navigation von
 * einer fremden Seite mit. `Sec-Fetch-Site` sagt, woher die Anfrage kommt:
 * `same-origin` (Klick in der App) und `none` (direkt eingegeben) sind in
 * Ordnung, `same-site`/`cross-site` nicht. Fehlt der Header, kommt die Anfrage
 * nicht aus einem Browser — dann gibt es auch keine untergeschobene Sitzung.
 */
export function isForeignOrigin(request: Request): boolean {
  const site = request.headers.get("sec-fetch-site");
  return site === "cross-site" || site === "same-site";
}

/**
 * Review I1: Der Anhang muss das sein, was festgeschrieben wurde. Ohne
 * gespeicherte Pruefsumme (Rechnungs-Artefakte, siehe Folgepruefung A-M1)
 * ist kein Vergleich moeglich.
 */
export function attachmentMatches(bytes: Uint8Array, expectedSha256: string | null): boolean {
  if (expectedSha256 === null) return true;
  return createHash("sha256").update(bytes).digest("hex") === expectedSha256;
}
