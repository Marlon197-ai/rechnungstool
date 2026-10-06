import { normalizeRate } from "@/lib/invoice/money";
import type { ChartOfAccounts, TaxKeyTable } from "@/lib/incoming/datev/types";

/**
 * Steuerkategorie/-satz → DATEV-Steuerschluessel je Kontenrahmen (Spec 22).
 *
 * ## Warum die Tabelle leer ist
 *
 * Die Schluesselwerte muessen aus der offiziellen DATEV-Dokumentation stammen
 * und vor dem ersten produktiven Export mit dem Steuerberater abgestimmt sein.
 * Beides lag bei der Umsetzung (04.10.2026) nicht vor: Die DATEV-Seiten waren
 * von der Egress-Policy gesperrt, und Werte aus dem Gedaechtnis verbietet die
 * Spec. Eine leere Tabelle ist die sichere Fassung: Jeder Beleg wird mit
 * `tax_key_unknown` ausgeschlossen — nichts wird geraten.
 *
 * Beim Befuellen: `version` hochzaehlen, `source` mit Dokument und Stand
 * nennen, je Kontenrahmen eine Zeile je (Kategorie, Satz). Fehlt eine
 * Kombination (z. B. AE ohne Zuordnung), bleibt der Beleg ausgeschlossen.
 */
export const TAX_KEY_TABLE: TaxKeyTable = {
  version: null,
  source: null,
  entries: [],
};

export function taxKeyFor(
  table: TaxKeyTable,
  chart: ChartOfAccounts,
  category: string,
  rate: string,
): string | null {
  if (table.version === null) return null;
  const normalized = normalizeRate(rate);
  const entry = table.entries.find(
    (e) => e.chart === chart && e.category === category && normalizeRate(e.rate) === normalized,
  );
  return entry?.key ?? null;
}
