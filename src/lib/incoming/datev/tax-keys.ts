import { normalizeRate } from "@/lib/invoice/money";
import type { ChartOfAccounts, TaxKeyTable } from "@/lib/incoming/datev/types";

/**
 * Steuerkategorie/-satz → DATEV-Steuerschluessel je Kontenrahmen (Spec 22).
 *
 * Quelle: DATEV Wissensplattform, Dok.-Nr. 0907048 „SKR03 / SKR04:
 * Steuerschluessel-Tabelle 2026“, Stand 29.12.2025 (Excel-Anlage). Dort:
 *   401  Vorsteuer 19 %  (BU bisher 9)
 *   402  Vorsteuer 7 %   (BU bisher 8)
 * gleich fuer SKR03 und SKR04. DATEV empfiehlt die drei-/vierstelligen
 * Schluessel (Kapitel 6 des Dokuments). Steuerschluessel wirken nur mit
 * Konten ohne Automatik-Funktion — das Aufwandskonto muss das erfuellen.
 *
 * Bewusst **ohne** Eintrag (Beleg bleibt mit `tax_key_unknown` draussen):
 *   AE (§ 13b) und K (innergem. Erwerb): Die Rechnung weist 0 % aus; welcher
 *   Satz (19/7) gilt, steht nicht auf dem Beleg.
 *   Z, E, O (0 %, keine Vorsteuer): Buchung ohne Schluessel ist eine Frage an
 *   den Steuerberater (Automatikkonten).
 *
 * `reconciled: false` — nicht mit dem Steuerberater abgestimmt. Die Vorschau
 * rechnet damit, der Export bleibt gesperrt (guidelines 030).
 */
const ENTRIES = (["SKR03", "SKR04"] as const).flatMap((chart) => [
  { chart, category: "S", rate: "19", key: "401" },
  { chart, category: "S", rate: "7", key: "402" },
]);

export const TAX_KEY_TABLE: TaxKeyTable = {
  version: "0907048-2026",
  source: "DATEV Dok.-Nr. 0907048, Stand 29.12.2025",
  reconciled: false,
  entries: ENTRIES,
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
