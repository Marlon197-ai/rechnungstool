/**
 * Der Datenzugriff der Umsatz-Ansicht (Spec 12, guidelines 018).
 *
 * Server-only (`createClient` liest Cookies). Beide Funktionen sind duenne
 * Huellen um die SQL-Funktionen — **hier wird nichts gerechnet**. Summiert wird
 * in Postgres, damit Rechnungsliste (09), Dashboard und Umsatz-Ansicht
 * dieselbe Definition benutzen und nicht drei Formulierungen davon.
 *
 * Der explizite `p_org`-Filter liegt zusaetzlich zur RLS an: Die Policy allein
 * wuerde reichen, aber eine vergessene Policy waere dann das einzige, was
 * zwischen zwei Mandanten steht.
 */

import { createClient } from "@/lib/supabase/server";
import type { StatusKey } from "@/lib/invoice/filters";
import type { Bucket, DateWindow } from "@/lib/revenue/period";
import type { RevenuePoint, RevenueTotals } from "@/lib/revenue/types";

/**
 * Fehler werden **geworfen**, nicht zu Nullen geglaettet.
 *
 * Eine fehlgeschlagene Abfrage saehe als `0,00 €` genauso aus wie ein
 * umsatzfreier Monat — der Nutzer haette keine Chance, das zu unterscheiden,
 * und wuerde eine falsche Zahl fuer bare Muenze nehmen. Die Fehlergrenze der
 * Route (`(app)/error.tsx`) faengt das sichtbar ab.
 */
function fail(what: string): never {
  throw new Error(`Umsatzzahlen konnten nicht geladen werden (${what}).`);
}

/**
 * Die Kennzahlen eines Zeitraums.
 *
 * `scope` gibt es nur fuer die Rechnungsliste: Deren Kopfzeile muss **denselben**
 * aktiven Filter sehen wie die Tabelle darunter. Dashboard und Umsatz-Ansicht
 * rufen ohne auf und bekommen die reine Perioden-Aggregation.
 */
export async function getRevenueTotals(
  organizationId: string,
  window: DateWindow,
  scope?: { statuses?: StatusKey[]; search?: string },
): Promise<RevenueTotals> {
  const supabase = await createClient();

  const { data, error } = await supabase.rpc("revenue_totals", {
    p_org: organizationId,
    p_from: window.from,
    p_to: window.to,
    p_statuses: scope?.statuses?.length ? scope.statuses : undefined,
    p_search: scope?.search ? scope.search : undefined,
  });

  if (error) fail("Summen");

  const row = data?.[0];

  // Sofort zurueck in Strings: Die Werte kommen als `numeric` und damit als
  // `number` an, werden aber nur noch angezeigt (`rules/code-conventions.md`).
  return {
    count: row ? Number(row.invoice_count) : 0,
    net: row ? String(row.net) : "0",
    tax: row ? String(row.tax) : "0",
    gross: row ? String(row.gross) : "0",
  };
}

/**
 * Der Umsatz je Periode — lueckenlos, inklusive der Perioden ohne Rechnung.
 *
 * Der Bucket kommt von `deriveBucket` und wird nicht in der Datenbank
 * abgeleitet; ein unbekannter Wert laesst `revenue_series` bewusst scheitern,
 * statt still auf Monate auszuweichen.
 */
export async function getRevenueSeries(
  organizationId: string,
  window: DateWindow,
  bucket: Bucket,
): Promise<RevenuePoint[]> {
  const supabase = await createClient();

  const { data, error } = await supabase.rpc("revenue_series", {
    p_org: organizationId,
    p_from: window.from,
    p_to: window.to,
    p_bucket: bucket,
  });

  if (error) fail("Zeitreihe");

  return (data ?? []).map((row) => ({
    periodStart: row.period_start,
    count: Number(row.invoice_count),
    net: String(row.net),
    tax: String(row.tax),
    gross: String(row.gross),
  }));
}
