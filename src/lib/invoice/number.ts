/**
 * Die Rechnungsnummer, bevor es eine gibt.
 *
 * Eigene Datei, weil beide Seiten sie brauchen und nur eine von beiden den
 * Server sehen darf: Der Preflight (07) und die Storno-Vorschau (08) laufen
 * server-seitig, der Pflichtangaben-Banner im Formular (13) im Browser.
 * `finalize.ts` zoege den Generator, die Validatoren und Supabase ins
 * Client-Bundle — deshalb steht diese eine reine Funktion fuer sich.
 *
 * Die **echte** Nummer vergibt ausschliesslich `finalize_invoice` unter der
 * Zaehlersperre (guidelines 007). Hier entsteht nie eine.
 */

/** Nur die Felder, aus denen die Nummer gebildet wird. */
export type NumberPrefixSource = {
  invoice_prefix: string | null;
};

/**
 * Platzhalter-Nummer fuer Vorschau, Preflight und Formular.
 *
 * Format-gueltig und im richtigen Nummernkreis, aber erkennbar keine echte
 * Nummer: die laufende Zahl ist `0000`, und die vergibt der Zaehler nie (er
 * beginnt bei 1). Damit kann ein Preflight-Dokument nie mit einem finalen
 * verwechselt werden.
 *
 * Das Jahr kommt aus `issueDate` und nicht aus der Systemzeit — derselbe
 * Zaehlerschluessel wie beim Festschreiben (guidelines 013), damit der
 * Dezember-Entwurf, der im Januar finalisiert wird, in der Vorschau nicht
 * ploetzlich in einem anderen Kreis liegt.
 */
export function placeholderNumber(profile: NumberPrefixSource, issueDate: string): string {
  const year = issueDate.slice(0, 4);
  return `${profile.invoice_prefix || "RE"}-${year}-0000`;
}
