/**
 * `numeric`-Spalten ueber PostgREST schreiben, ohne durch `number` zu gehen.
 *
 * ## Das Problem
 *
 * `supabase gen types typescript` bildet **jede** `numeric`-Spalte auf `number`
 * ab — es gibt in TypeScript keinen praeziseren Typ dafuer. Fuer Geldbetraege
 * ist das aber genau der IEEE-754-Float, den `rules/code-conventions.md`
 * verbietet ("Nie `number`-Arithmetik, nie `parseFloat` auf Betraegen").
 *
 * ## Warum String und nicht `Number(...)`
 *
 * PostgREST akzeptiert fuer `numeric` auch einen Dezimal-String und uebergibt
 * ihn unveraendert an Postgres, das ihn mit voller Praezision ablegt. Der Weg
 * ueber `Number()` wuerde dagegen einen Float erzeugen, dessen Genauigkeit von
 * der Groessenordnung des Betrags abhaengt — bei zwei Nachkommastellen faellt
 * das nicht auf, bei einem Einzelpreis mit vier (BT-146) schon eher, und
 * spaetestens wenn jemand mit dem gelesenen Wert weiterrechnet, ist der Fehler
 * da. Der String vermeidet den Float von vornherein: es entsteht nie einer.
 *
 * ## Warum diese Funktion existiert
 *
 * Damit die Abweichung zwischen generiertem Typ und tatsaechlich akzeptiertem
 * Wire-Format **eine** benannte, greppbare Stelle hat statt verstreuter
 * Zusicherungen an jedem Insert. Die generierten Typen bleiben unangetastet
 * (sie sind generiert, nicht handgeschrieben).
 *
 * Ausschliesslich fuer Werte benutzen, die aus `src/lib/invoice/money.ts`
 * kommen — also bereits geprueft und gerundet sind.
 */
export function numeric(value: string): number {
  return value as unknown as number;
}
