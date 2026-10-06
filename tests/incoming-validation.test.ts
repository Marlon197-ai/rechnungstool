import { describe, expect, test } from "vitest";

import {
  kositFindingCode,
  kositFindings,
  noticeFindings,
  unavailableFinding,
} from "@/lib/incoming/validation";
import { kositRuleMessages } from "@/lib/validation/kosit-report";
import type { ValidationResult } from "@/lib/validation/types";

/**
 * KoSIT-Bericht → `validation`-Befunde (Spec 18).
 *
 * Die Berichte hier sind auf das gekuerzt, was der Validator 1.6.2 tatsaechlich
 * schreibt (Form der `rep:message`-Tags aus einem echten Lauf vom 02.10.2026).
 * Festgehalten wird vor allem: Aus dem Bericht wird **nur die Regel-ID**
 * uebernommen — der Bericht enthaelt den ganzen Beleg als HTML und darf nirgends
 * gespeichert werden.
 */

function report(body: string, valid: boolean): string {
  return `<?xml version="1.0"?><rep:report xmlns:rep="http://www.xoev.de/de/validator/varl/1" valid="${valid}">${body}</rep:report>`;
}

function result(body: string, valid: boolean): ValidationResult {
  return { valid, engine: "kosit", report: report(body, valid), errors: [] };
}

const BR_DE_15 =
  '<rep:message id="val-sch.2.1" level="error" xpathLocation="/Q{urn:x}Invoice[1]" code="BR-DE-15">[BR-DE-15] Das Element "Buyer reference" (BT-10) muss übermittelt werden. Kunde Müller GmbH</rep:message>';
const BR_CO_15 =
  '<rep:message code="BR-CO-15" level="error" id="val-sch.1.1">Summe stimmt nicht: 380,80</rep:message>';
const WARNING =
  '<rep:message level="warning" code="BR-DE-21" id="val-sch.2.2">Hinweis</rep:message>';

describe("Regel-ID → Befund-Code", () => {
  test.each([
    ["BR-DE-15", "kosit_br_de_15"],
    ["BR-CO-15", "kosit_br_co_15"],
    ["PEPPOL-EN16931-R001", "kosit_peppol_en16931_r001"],
    [null, "kosit_schema_error"],
  ] as const)("%s → %s", (rule, code) => {
    expect(kositFindingCode(rule)).toBe(code);
    expect(code).toMatch(/^[a-z][a-z0-9_]{0,63}$/);
  });
});

describe("Bericht lesen", () => {
  test("Attributreihenfolge ist egal", () => {
    expect(kositRuleMessages(BR_DE_15 + BR_CO_15 + WARNING)).toEqual([
      { level: "error", rule: "BR-DE-15" },
      { level: "error", rule: "BR-CO-15" },
      { level: "warning", rule: "BR-DE-21" },
    ]);
  });

  test("Fehler → error mit Rechtsgrundlage nur fuer EN-16931-Regeln, Warnung → info", () => {
    expect(kositFindings(result(BR_DE_15 + BR_CO_15 + WARNING, false))).toEqual([
      { type: "validation", severity: "error", code: "kosit_br_de_15", fieldPath: null, legalBasis: null },
      { type: "validation", severity: "error", code: "kosit_br_co_15", fieldPath: null, legalBasis: "EN 16931 BR-CO-15" },
      { type: "validation", severity: "info", code: "kosit_br_de_21", fieldPath: null, legalBasis: null },
    ]);
  });

  test("kein Dokumentinhalt im Befund — weder Name noch Betrag", () => {
    const serialized = JSON.stringify(kositFindings(result(BR_DE_15 + BR_CO_15, false)));
    expect(serialized).not.toContain("Müller");
    expect(serialized).not.toContain("380,80");
  });

  test("dieselbe Regel an mehreren Stellen ergibt einen Befund", () => {
    expect(kositFindings(result(BR_DE_15 + BR_DE_15, false))).toHaveLength(1);
  });

  test("gueltig ohne Meldungen → keine Befunde", () => {
    expect(kositFindings(result("", true))).toEqual([]);
  });

  test("ungueltig ohne einzelne Meldung → kosit_rejected", () => {
    expect(kositFindings(result("", false)).map((finding) => finding.code)).toEqual(["kosit_rejected"]);
  });

  test("kein Szenario passt → kosit_no_scenario", () => {
    const findings = kositFindings(result("<rep:noScenarioMatched><rep:validationStepResult id=\"val-xml\" valid=\"true\"/></rep:noScenarioMatched>", false));
    expect(findings).toEqual([
      { type: "validation", severity: "error", code: "kosit_no_scenario", fieldPath: null, legalBasis: null },
    ]);
  });
});

describe("Hinweise und Ausfall", () => {
  test("Adapter-Hinweise werden validation-Befunde", () => {
    expect(noticeFindings([{ code: "zugferd_profile_without_lines", severity: "warning" }])).toEqual([
      { type: "validation", severity: "warning", code: "zugferd_profile_without_lines", fieldPath: null, legalBasis: null },
    ]);
  });

  test("Validator nicht erreichbar → Warnung, nicht still „geprueft“", () => {
    expect(unavailableFinding()).toMatchObject({ severity: "warning", code: "validator_unavailable" });
  });
});
