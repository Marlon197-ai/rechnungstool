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
