/**
 * Nur app-interne Ziele zulassen (`next` in `/auth/confirm`).
 *
 * `startsWith("/")` allein genuegt **nicht**: `//example.com` und `/\example.com`
 * beginnen ebenfalls mit `/`, sind aber protokollrelative URLs und schicken den
 * Nutzer auf eine fremde Domain. Dieselbe Luecke steckt im offiziellen
 * Supabase-Beispiel — deshalb hier ausdruecklich anders.
 *
 * Auch das Abweisen von `//` und `/\` genuegte nicht (Review 02.10.2026, N1):
 * `/\t/evil.example` kam durch, Next.js reicht den Wert unveraendert in den
 * `Location`-Header, und der Browser entfernt Tabs und Zeilenumbrueche beim
 * Parsen — heraus kommt `https://evil.example/`. Statt weitere Praefixe
 * aufzuzaehlen, wird das Ziel deshalb so aufgeloest, wie der Browser es tut,
 * und der Origin verglichen. Weitergegeben wird nur, was davon uebrig bleibt.
 */
export function safeNext(raw: string | null, origin: string): string {
  if (!raw || !raw.startsWith("/")) return "/";

  // Steuerzeichen und Backslash haben in einem internen Pfad nichts zu suchen;
  // sie sind genau das, was Browser beim Parsen umdeuten.
  if (/[\u0000-\u001f\u007f\\]/.test(raw)) return "/";

  let base: URL;
  let target: URL;
  try {
    base = new URL(origin);
    target = new URL(raw, base);
  } catch {
    return "/";
  }

  if (target.origin !== base.origin) return "/";

  // Die Aufloesung normalisiert Punktsegmente: Aus `/.//evil.example` wird der
  // Pfad `//evil.example` — auf dem eigenen Origin harmlos, als `Location`
  // aber wieder protokollrelativ.
  if (target.pathname.startsWith("//")) return "/";

  return `${target.pathname}${target.search}${target.hash}`;
}
