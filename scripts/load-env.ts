import { readFileSync } from "node:fs";

/**
 * Laedt `.env` in `process.env`.
 *
 * Next.js tut das fuer die App, `tsx` aber nicht fuer ein Skript. Ohne diesen
 * Aufruf stuenden die Verifikationsskripte ohne Supabase-URL da — und der
 * Ausweg waere, die Werte in die Kommandozeile zu schreiben, wo sie in der
 * Shell-History landen.
 *
 * Bewusst minimal: `KEY=VALUE` je Zeile, `#` als Kommentar, optionale
 * Anfuehrungszeichen. Bereits gesetzte Variablen gewinnen, damit ein Lauf sich
 * einzelne Werte von aussen ueberschreiben laesst.
 */
export function loadEnv(file = ".env"): void {
  let content: string;

  try {
    content = readFileSync(file, "utf8");
  } catch {
    return;
  }

  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue;

    const separator = trimmed.indexOf("=");
    if (separator === -1) continue;

    const key = trimmed.slice(0, separator).trim();
    if (key in process.env) continue;

    const raw = trimmed.slice(separator + 1).trim();
    process.env[key] = raw.replace(/^(["'])(.*)\1$/, "$2");
  }
}

/**
 * Liest das Passwort der E2E-Testkonten — oder bricht ab.
 *
 * Bis zum 25.08.2026 stand hier je Skript ein Vorgabewert hinter `??`.
 * Bequem, aber es waren echte,
 * funktionierende Zugangsdaten der Entwicklungsdatenbank, und mit Spec 15
 * wandert das Repo unter Versionskontrolle — ein Passwort im Klartext haette
 * dort dauerhaft in der Historie gelegen (`rules/security.md`).
 *
 * Der Ausweg ist nicht ein anderer Vorgabewert, sondern gar keiner: Ohne
 * gesetzte Variable soll ein Lauf sofort und mit klarer Ansage stehen bleiben,
 * statt sich still an einem Konto anzumelden, das der Aufrufer nicht gemeint
 * hat. Der Wert kommt aus `.env` (via `loadEnv()`) oder von aussen.
 */
export function requireE2EPassword(): string {
  const password = process.env.E2E_PASSWORD?.trim();

  if (!password) {
    // Nennt den Namen der Variablen und den Ort — nie einen Wert.
    throw new Error(
      "E2E_PASSWORD fehlt. Die E2E-Skripte melden sich an echten Testkonten an; " +
        "seit dem 25.08.2026 gibt es dafuer keinen hinterlegten Vorgabewert mehr " +
        "(er lag im Klartext im Repo). Setze E2E_PASSWORD in .env oder gib ihn " +
        "dem Lauf mit.",
    );
  }

  return password;
}
