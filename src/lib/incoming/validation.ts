import type { AdapterNotice } from "@/lib/incoming/adapters/common";
import type { IncomingFindingSeverity } from "@/lib/incoming/schema";
import { kositNoScenarioMatched, kositRuleMessages } from "@/lib/validation/kosit-report";
import type { ValidationResult } from "@/lib/validation/types";

/**
 * KoSIT-Ergebnis und Adapter-Hinweise → `validation`-Befunde (Spec 18).
 *
 * Rein und getestet. Die Form ist die, die `apply_incoming_validation`
 * erwartet (`type`, `severity`, `code`, `fieldPath`, `legalBasis`).
 *
 * **Nicht blockierend fuer das Einlesen** — der Beleg bleibt `extracted` bzw.
 * bekommt seinen Status aus der Pruefstufe (Spec 20). Ein `error` sperrt dort
 * die Freigabe; das ist gewollt: Eine Rechnung, die KoSIT ablehnt, ist keine
 * ordnungsgemaesse E-Rechnung, und die Freigabe ist der Punkt, an dem das
 * zaehlt.
 *
 * **Schwere.** KoSIT-Fehler werden `error`. KoSIT-Warnungen werden `info`, nicht
 * `warning`: Eine Warnung aus Spec 20 muss vor der Freigabe ausdruecklich
 * quittiert werden, und die KoSIT-Warnungen sind Empfehlungen der Norm
 * (z. B. „sollte"-Regeln), keine Maengel des Belegs.
 */

export type ValidationFinding = {
  type: "validation";
  severity: IncomingFindingSeverity;
  code: string;
  fieldPath: string | null;
  legalBasis: string | null;
};

/** Ein KoSIT-Regel-ID als Befund-Code: `BR-DE-15` → `kosit_br_de_15` (DB-CHECK `^[a-z][a-z0-9_]{0,63}$`). */
export function kositFindingCode(rule: string | null): string {
  if (rule === null) return "kosit_schema_error";
  const slug = rule.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
  return slug === "" ? "kosit_schema_error" : `kosit_${slug}`.slice(0, 64);
}

/**
 * Rechtsgrundlage, soweit die Regel aus EN 16931 stammt (`BR-…`, ohne die
 * deutsche CIUS `BR-DE-…`). Die Form passt zum DB-CHECK
 * `^EN 16931 [A-Z0-9 ./()-]{1,80}$`.
 */
function legalBasisOf(rule: string | null): string | null {
  if (rule === null || !/^BR-[A-Z0-9-]{1,40}$/.test(rule) || rule.startsWith("BR-DE-")) return null;
  return `EN 16931 ${rule}`;
}

export function noticeFindings(notices: readonly AdapterNotice[]): ValidationFinding[] {
  return notices.map((notice) => ({
    type: "validation",
    severity: notice.severity,
    code: notice.code,
    fieldPath: null,
    legalBasis: null,
  }));
}

/** KoSIT war nicht erreichbar — der Beleg wird nicht still als „geprueft" gefuehrt. */
export function unavailableFinding(): ValidationFinding {
  return {
    type: "validation",
    severity: "warning",
    code: "validator_unavailable",
    fieldPath: null,
    legalBasis: null,
  };
}

/**
 * Spec 19: Ein `pdf_llm`-Beleg hat keine XML, die KoSIT pruefen koennte. Der
 * Hinweis haelt am Beleg fest, dass hier kein Formatvalidator gelaufen ist —
 * `info`, nicht `warning`: Es ist kein Mangel des Belegs, sondern eine
 * Eigenschaft des Wegs, auf dem er gelesen wurde. Ob ein Beleg ohne
 * strukturierte Daten fuer den Vorsteuerabzug genuegt, ist eine eigene Frage
 * und nicht Sache dieses Hinweises.
 */
export function llmSourceFinding(): ValidationFinding {
  return {
    type: "validation",
    severity: "info",
    code: "llm_source_not_validated",
    fieldPath: null,
    legalBasis: null,
  };
}

export function kositFindings(result: ValidationResult): ValidationFinding[] {
  if (kositNoScenarioMatched(result.report)) {
    return [{ type: "validation", severity: "error", code: "kosit_no_scenario", fieldPath: null, legalBasis: null }];
  }

  const findings: ValidationFinding[] = [];
  for (const message of kositRuleMessages(result.report)) {
    if (message.level === "information") continue;
    findings.push({
      type: "validation",
      severity: message.level === "error" ? "error" : "info",
      code: kositFindingCode(message.rule),
      fieldPath: null,
      legalBasis: legalBasisOf(message.rule),
    });
  }

  // Ungueltig, aber ohne einzelne Fehlermeldung: Das Urteil gilt trotzdem.
  if (!result.valid && !findings.some((finding) => finding.severity === "error")) {
    findings.push({ type: "validation", severity: "error", code: "kosit_rejected", fieldPath: null, legalBasis: null });
  }

  return dedupe(findings);
}

/** Dieselbe Regel kann an vielen Stellen verletzt sein; der Befund steht einmal (Unique-Index der Tabelle). */
function dedupe(findings: ValidationFinding[]): ValidationFinding[] {
  const seen = new Set<string>();
  return findings.filter((finding) => {
    const key = `${finding.severity}|${finding.code}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
