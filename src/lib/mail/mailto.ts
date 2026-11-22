import { oneLine, validEmail } from "@/lib/mail/template";

/**
 * `mailto:`-Link (Spec 24, guidelines 036 P. 2). Kein Anhang moeglich — den
 * laedt die Oberflaeche parallel herunter.
 *
 * Laengengrenze: Browser und Mailprogramme schneiden lange `mailto:`-Links
 * still ab (Outlook bei rund 2.000 Zeichen). Der Text wird deshalb vorher
 * gekuerzt und das gemeldet, statt mitten in einem kodierten Zeichen zu enden.
 */
export const MAILTO_MAX_LENGTH = 1900;

export function buildMailto(input: { to: string | null; subject: string; body: string }): {
  href: string;
  truncated: boolean;
} {
  const to = validEmail(input.to);
  const head = `mailto:${to ? encodeURIComponent(to) : ""}?subject=${encodeURIComponent(oneLine(input.subject))}&body=`;
  const body = input.body.replace(/\r?\n/g, "\r\n");

  let encoded = encodeURIComponent(body);
  if (head.length + encoded.length <= MAILTO_MAX_LENGTH) {
    return { href: head + encoded, truncated: false };
  }

  // Zeichenweise kuerzen, damit keine Prozentfolge zerschnitten wird.
  let kept = "";
  encoded = "";
  for (const char of body) {
    const next = encodeURIComponent(kept + char);
    if (head.length + next.length > MAILTO_MAX_LENGTH) break;
    kept += char;
    encoded = next;
  }
  return { href: head + encoded, truncated: true };
}
