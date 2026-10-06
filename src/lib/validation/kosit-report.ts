/**
 * Maschinenlesbares aus einem KoSIT-Pruefbericht (Spec 18).
 *
 * Der Bericht selbst ist **Dokumentinhalt**: Er enthaelt eine HTML-Darstellung
 * des ganzen Belegs, mit Namen, Anschriften und Betraegen. Er wird deshalb
 * nirgends gespeichert und nirgends geloggt. Was ein Eingangsbeleg davon
 * behaelt, sind die Regel-IDs (`code="BR-DE-15"`) und ihre Schwere — beides
 * Bezeichner aus der Norm, kein Inhalt.
 */

export type KositLevel = "error" | "warning" | "information";

export type KositRuleMessage = {
  /** Regel-ID wie `BR-DE-15` oder `BR-CO-15`; `null`, wenn die Meldung keine traegt (z. B. XSD). */
  rule: string | null;
  level: KositLevel;
};

/** `<rep:message … level="…" code="…">` — Attributreihenfolge egal. */
export function kositRuleMessages(report: string): KositRuleMessage[] {
  const messages: KositRuleMessage[] = [];
  const tags = report.match(/<rep:message\b[^>]*>/g) ?? [];

  for (const tag of tags) {
    const level = /\blevel="([a-z]+)"/.exec(tag)?.[1];
    if (level !== "error" && level !== "warning" && level !== "information") continue;
    const rule = /\bcode="([^"]{1,80})"/.exec(tag)?.[1] ?? null;
    messages.push({ level, rule });
  }

  return messages;
}

/** KoSIT kennt das Dokument gar nicht — kein Szenario hat gepasst. */
export function kositNoScenarioMatched(report: string): boolean {
  return report.includes("<rep:noScenarioMatched");
}
