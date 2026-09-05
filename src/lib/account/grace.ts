/**
 * Die Karenzfrist, so weit sie ohne Datenbank auskommt (Spec 14).
 *
 * Bewusst frei von Server-Importen: `proxy.ts` laeuft in einer eigenen
 * Umgebung und darf nichts mitziehen, was `next/headers` oder den
 * Server-Client anfasst.
 */

/** Die einzige Seite, die waehrend der Karenz erreichbar bleibt. */
export const DELETION_STATUS_PATH = "/konto/loeschung";

/**
 * Die Karenzfrist in Tagen — **nur fuer die Anzeige**.
 *
 * Verbindlich ist `private.deletion_grace()`: Die Datenbank setzt
 * `scheduled_for`, der Client schickt kein Datum mit. Damit die beiden nicht
 * auseinanderlaufen, prueft `supabase/tests/14-dsgvo-soft-delete.test.sql`
 * diesen Wert gegen die Funktion.
 */
export const GRACE_DAYS = 30;

/**
 * Darf dieser Pfad waehrend einer laufenden Karenz noch bedient werden?
 *
 * Genau die Statusseite — und damit auch die Server Actions, die von ihr aus
 * abgeschickt werden (Widerruf, Abmelden): Eine Server Action ist ein POST auf
 * den Pfad der Seite, auf der sie steht. Alles andere leitet auf die
 * Statusseite um; `/login`, `/signup` und `/auth` sind ohnehin oeffentlich und
 * werden vorher behandelt.
 */
export function isAllowedDuringGrace(pathname: string): boolean {
  return (
    pathname === DELETION_STATUS_PATH ||
    pathname.startsWith(`${DELETION_STATUS_PATH}/`)
  );
}

/** Was die Abfrage nach einem offenen Antrag ergeben hat. */
export type GraceLookup = "open" | "none" | "unknown";

/** Was daraus folgt: durchlassen, gesperrt (Antrag offen), unbekannt (Abfrage gescheitert). */
export type GraceGate = "pass" | "locked" | "unknown";

/**
 * Die Karenz-Entscheidung — als reine Funktion, damit sie pruefbar ist.
 *
 * Der Kern ist `unknown` (Review 05.09.2026, S2): Eine gescheiterte Abfrage
 * ist **kein** "kein Antrag offen". Vorher verwarf `proxy.ts` den Fehler, und
 * jeder Timeout machte aus einem gesperrten Konto ein offenes — lautlos, weil
 * der Ausfall wie Normalbetrieb aussieht. Unbekannt zaehlt deshalb wie
 * gesperrt; nur der Statuscode unterscheidet sich (423 gegen 503), damit der
 * Aufrufer „gesperrt" nicht mit „gerade nicht pruefbar" verwechselt.
 *
 * Die Statusseite bleibt in beiden Faellen erreichbar — sie ist der einzige
 * Ort, an dem der Nutzer etwas tun kann (widerrufen, abmelden). Fuer
 * API-Routen gilt diese Ausnahme nicht: Dort gibt es nichts zu bedienen.
 */
export function graceGateFor(
  lookup: GraceLookup,
  pathname: string,
  api: boolean,
): GraceGate {
  if (lookup === "none") return "pass";
  if (!api && isAllowedDuringGrace(pathname)) return "pass";
  return lookup === "open" ? "locked" : "unknown";
}

/**
 * Verbleibende Tage bis zur Ausfuehrung, aufgerundet.
 *
 * Aufgerundet, weil die Anzeige eine Zusage ist: "noch 1 Tag" darf nicht
 * erscheinen, solange noch 1,4 Tage bleiben — der Nutzer wuerde die Frist
 * kuerzer einschaetzen, als sie ist. Ein bereits faelliger Antrag liefert 0.
 */
export function daysUntil(scheduledFor: string, now: Date = new Date()): number {
  const millis = new Date(scheduledFor).getTime() - now.getTime();
  return millis <= 0 ? 0 : Math.ceil(millis / (24 * 60 * 60 * 1000));
}
