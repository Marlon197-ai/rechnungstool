/**
 * Der empirische Nachweis hinter guidelines 019a (Spec 13, Task 2).
 *
 *   npx tsx scripts/check-kleinunternehmer-kategorie.ts
 *
 * 019 hat die Kategoriewahl fuer § 19 UStG ausdruecklich **nicht** per Zitat
 * entscheiden lassen, sondern per Messung: beide Varianten, beide Formate,
 * KoSIT als Schiedsrichter. 019a haelt das Ergebnis als Tabelle fest — dieses
 * Skript ist die Tabelle als ausfuehrbarer Beleg. Es reproduziert alle Laeufe
 * und legt die Rohberichte unter `out/spec13/` ab.
 *
 * Drei Varianten derselben Kleinunternehmer-Fixture, je XRechnung-CII und
 * ZUGFeRD EN 16931:
 *
 *   E + BT-120   erwartet gueltig   — die gewaehlte Variante
 *   Z + BT-120   erwartet UNgueltig — BR-Z-10 verbietet den Befreiungsgrund
 *   Z ohne BT-120 erwartet gueltig  — validiert, kann den § 19-Hinweis aber
 *                                     strukturell nicht fuehren
 *
 * Die mittlere Variante laesst sich mit der Steuer-Engine gar nicht erzeugen:
 * `exemptionReasonFor` verweigert `Z` den Befreiungsgrund seit 019a. Sie wird
 * deshalb **von Hand** aus dem Engine-Ergebnis gebaut. Das ist keine Umgehung,
 * sondern der Punkt — geprueft wird die Kombination, die die Engine heute
 * verhindert, damit belegt bleibt, *warum* sie sie verhindert.
 *
 * Rot ist dieses Skript, wenn eine Variante anders ausgeht als 019a behauptet.
 * Dann stimmt entweder die Guideline nicht mehr oder die Validator-Konfiguration
 * hat sich geaendert — beides gehoert gesehen, nicht ueberlesen.
 */

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { serializeCii } from "@/lib/invoice/generate/cii/serialize";
import { calculateTotals, type InvoiceTotals } from "@/lib/invoice/tax/engine";
import { assertValidatorReady, getValidator } from "@/lib/validation";
import { EXPECTED_SCENARIO } from "@/lib/validation/types";
import type { InvoiceProfile } from "@/lib/invoice/generate/profiles";
import type { InvoiceDraft, TaxCategory } from "@/lib/invoice/draft/schema";
import { FIXTURES } from "@/lib/invoice/generate/fixtures";

const OUT_DIR = path.join(process.cwd(), "out", "spec13");
const NUMBER = "RE-2026-0001";
const PROFILES: InvoiceProfile[] = ["xrechnung_cii", "zugferd_en16931"];

type Variant = {
  id: string;
  label: string;
  draft: InvoiceDraft;
  totals: InvoiceTotals;
  /** Was 019a fuer diese Variante behauptet. */
  expectValid: boolean;
};

let failures = 0;

/** Die Fixture aus 06 — eine Quelle, kein zweiter Satz Testdaten. */
function smallBusinessFixture(): InvoiceDraft {
  const fixture = FIXTURES.find((f) => f.name === "kleinunternehmer-e");
  if (!fixture) throw new Error("Fixture 'kleinunternehmer-e' fehlt in generate/fixtures.ts.");
  return fixture.draft;
}

/** Dieselbe Fixture mit einer anderen Kategorie an jeder Position. */
function withCategory(draft: InvoiceDraft, category: TaxCategory): InvoiceDraft {
  return { ...draft, lines: draft.lines.map((line) => ({ ...line, taxCategory: category })) };
}

function buildVariants(): Variant[] {
  const base = smallBusinessFixture();

  const asE = withCategory(base, "E");
  const asZ = withCategory(base, "Z");

  const totalsZ = calculateTotals(asZ);
  const note = base.smallBusiness.note;
  if (!note) throw new Error("Die Fixture traegt keinen § 19-Hinweis — ohne ihn prueft der Lauf nichts.");

  return [
    {
      id: "E-mit-BT120",
      label: "E + BT-120 (§ 19-Hinweis)",
      draft: asE,
      totals: calculateTotals(asE),
      expectValid: true,
    },
    {
      id: "Z-mit-BT120",
      label: "Z + BT-120 (§ 19-Hinweis)",
      draft: asZ,
      // Von Hand: Die Engine setzt fuer `Z` bewusst keinen Grund (BR-Z-10).
      totals: {
        ...totalsZ,
        groups: totalsZ.groups.map((group) => ({ ...group, exemptionReason: note })),
      },
      expectValid: false,
    },
    {
      id: "Z-ohne-BT120",
      label: "Z ohne BT-120",
      draft: asZ,
      totals: totalsZ,
      expectValid: true,
    },
  ];
}

async function main(): Promise<void> {
  const validator = getValidator();
  await assertValidatorReady(validator);
  await mkdir(OUT_DIR, { recursive: true });

  console.log(`Validator: ${validator.kind}`);
  console.log(`Rohberichte: ${path.relative(process.cwd(), OUT_DIR)}\n`);

  for (const variant of buildVariants()) {
    console.log(`── ${variant.label} ${"─".repeat(Math.max(0, 34 - variant.label.length))}`);
    console.log(
      `  Aufschlüsselung: ${variant.totals.groups
        .map((g) => `${g.taxCategory}/${g.taxRate}% Grund=${g.exemptionReason ?? "—"}`)
        .join(" · ")}`,
    );

    for (const profile of PROFILES) {
      const xml = serializeCii({
        draft: variant.draft,
        totals: variant.totals,
        invoiceNumber: NUMBER,
        profile,
      });

      const result = await validator.validateXml(xml, profile);
      const matches = result.valid === variant.expectValid;
      if (!matches) failures += 1;

      const stem = `${variant.id}.${profile}`;
      await writeFile(path.join(OUT_DIR, `${stem}.xml`), xml, "utf8");
      await writeFile(path.join(OUT_DIR, `${stem}.report.xml`), result.report, "utf8");

      const scenarioOk = result.scenario === EXPECTED_SCENARIO[profile];
      console.log(
        `  ${matches ? "OK  " : "FEHL"} ${profile.padEnd(18)} valid=${String(result.valid).padEnd(5)} ` +
          `erwartet=${String(variant.expectValid).padEnd(5)} Szenario=${result.scenario ?? "?"}${scenarioOk ? "" : "  ← unerwartetes Szenario"}`,
      );
      if (!scenarioOk) failures += 1;

      // Die verletzten Regeln gehoeren in die Ausgabe: „ungueltig" allein
      // belegt nicht, dass es an BR-Z-10 lag und nicht an einem Tippfehler.
      for (const message of result.errors.slice(0, 6)) {
        console.log(`         ${message}`);
      }
    }

    console.log("");
  }

  if (failures > 0) {
    console.error(`KATEGORIE-NACHWEIS ROT: ${failures} Abweichung(en) gegenüber guidelines 019a.`);
    process.exit(1);
  }
  console.log("KATEGORIE-NACHWEIS GRÜN — guidelines 019a ist reproduziert: `E` mit BT-120 gewinnt.");
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack : error);
  process.exit(1);
});
