import { isRealCalendarDate } from "@/lib/invoice/draft/schema";

/**
 * Unverbindliche Hinweise zu einem Entwurf.
 *
 * Der Unterschied zu allem anderen in diesem Verzeichnis ist die Verbindlichkeit:
 *
 *   `draft/schema.ts`      weist ab — der Wert kommt gar nicht erst in die Zeile.
 *   `mandatory-fields.ts`  blockiert das Festschreiben — die Angabe fehlt.
 *   **hier**               fragt nach — der Wert ist zulaessig, aber ungewoehnlich.
 *
 * Diese dritte Stufe gibt es, weil die beiden anderen fuer den haeufigsten
 * echten Fehler nicht zustaendig sind: den Vertipper in einem Feld, dessen
 * Inhalt niemand ausser dem Aussteller beurteilen kann. Auffallen wuerde er
 * sonst erst, wenn der Beleg unveraenderbar ist und nur noch Storno und
 * Neuausstellung bleiben.
 *
 * Reine Funktionen ohne DB- und Request-Kontext — dieselbe Auskunft im
 * Formular wie ueberall sonst (`rules/code-conventions.md`).
 */

export const SERVICE_DATE_AHEAD_HINT =
  "Liegt nach dem Rechnungsdatum — bei einer Vorausrechnung richtig, sonst bitte prüfen.";

/** Aeusserer Rahmen wie `boundedIsoDate`: alles davor ist keine Eingabe, sondern Tippen. */
const MIN_YEAR = 2000;
const MAX_YEAR = 2100;

/**
 * Ein vollstaendiges, existierendes Datum — oder nichts.
 *
 * Ein `type="date"`-Feld liefert waehrend der Eingabe Teilwerte (`2026-09`,
 * `0002-01-01` beim Tippen der Jahreszahl). Ein Hinweis, der dabei aufblitzt
 * und wieder verschwindet, waere Rauschen; und ein Datum, das es nicht gibt,
 * meldet die Feldvalidierung praeziser, als dieser Hinweis es koennte.
 */
function completeIsoDate(raw: string | null | undefined): string | null {
  const value = raw?.trim();
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;

  const year = Number(value.slice(0, 4));
  if (year < MIN_YEAR || year >= MAX_YEAR) return null;

  return isRealCalendarDate(value) ? value : null;
}

/**
 * BT-72 Leistungsdatum spaeter als BT-2 Rechnungsdatum?
 *
 * Kein Fehler: EN 16931 fuehrt BT-72 als optional, das KoSIT-Schematron prueft
 * den Zeitbezug nicht, und Voraus- oder Anzahlungsrechnungen sind der Grund
 * dafuer — abgerechnet wird heute, geliefert wird spaeter. Deshalb eine
 * Rueckfrage und kein Riegel. Die harte Grenze liegt weiter draussen und
 * bleibt, wo sie ist: `serviceDateSchema` weist alles ab, was ueber das
 * Folgejahr hinausgeht.
 *
 * Verglichen wird als Zeichenkette, was bei `JJJJ-MM-TT` genau der
 * chronologischen Ordnung entspricht — beide Seiten sind an dieser Stelle
 * bereits als vollstaendige, existierende Daten geprueft.
 */
export function serviceDateHint(
  issueDate: string | null | undefined,
  serviceDate: string | null | undefined,
): string | null {
  const issue = completeIsoDate(issueDate);
  const service = completeIsoDate(serviceDate);

  if (!issue || !service) return null;

  return service > issue ? SERVICE_DATE_AHEAD_HINT : null;
}
