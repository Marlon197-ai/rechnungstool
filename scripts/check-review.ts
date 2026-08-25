/**
 * Die Logik des Import-Reviews (Spec 11) — ohne DB, ohne laufende App.
 *
 *   npx tsx scripts/check-review.ts
 *
 * Geprueft wird die eine Frage, an der das Confirm-Gate haengt: **Welche Felder
 * muss der Nutzer bestaetigen, bevor aus dem Import eine Rechnung wird — und
 * findet er sie ueberhaupt?**
 *
 * Der teuerste Fehler in diesem Paket waere nicht ein falsches Layout, sondern
 * eine Markierung, die auf ein Feld zeigt, das es im Formular nicht gibt. Das
 * Gate waere dann unerfuellbar (der Nutzer sieht nichts zum Bestaetigen) oder,
 * schlimmer, die Markierung bliebe unsichtbar und ein geratener Betrag ginge
 * ungeprueft durch. Abschnitt 2 prueft deshalb **jeden** Pfad, den die
 * Extraktion ueberhaupt erzeugen kann, gegen die Feldnamen, die das
 * Review-Formular wirklich rendert — aus dem zod-Schema abgeleitet, nicht aus
 * einer Liste, die beim naechsten Feld veraltet.
 */

import { extractionSchema, type ExtractionResult } from "@/lib/import/extraction";
import type { FieldConfidenceMap } from "@/lib/import/extraction";
import { ruleConfidence, mergeConfidence } from "@/lib/import/confidence";
import {
  acknowledgedCount,
  canConfirm,
  fieldLabel,
  formFieldName,
  pendingFields,
  reasonText,
  REASON_TEXT,
} from "@/lib/import/review";
import { extractionToFormInput } from "@/lib/invoice/adapters/file";
import { formToDraft } from "@/lib/invoice/adapters/form";
import { invoiceDraftSchema } from "@/lib/invoice/draft/schema";
import { calculateTotals } from "@/lib/invoice/tax/engine";
import { previewTotals } from "@/lib/invoice/preview";
import type { Tables } from "@/lib/supabase/types";

let passed = 0;
let failed = 0;

function check(label: string, actual: unknown, expected: unknown): void {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) {
    passed += 1;
    console.log(`  OK    ${label}: ${JSON.stringify(actual)}`);
  } else {
    failed += 1;
    console.log(
      `  ROT   ${label}: erwartet ${JSON.stringify(expected)}, war ${JSON.stringify(actual)}`,
    );
  }
}

function profile(overrides: Partial<Tables<"profiles">> = {}): Tables<"profiles"> {
  return {
    organization_id: "00000000-0000-0000-0000-000000000001",
    legal_name: "Import Werkstatt GmbH",
    address_line1: "Lieferantenstraße 20",
    address_line2: null,
    postal_code: "80331",
    city: "München",
    country_code: "DE",
    vat_id: "DE123456789",
    tax_number: null,
    invoice_prefix: "RE",
    is_small_business: false,
    small_business_note: null,
    created_at: "2026-07-30T00:00:00Z",
    seller_contact_name: "Heinz Müller",
    seller_contact_phone: "+49 89 1234567",
    seller_contact_email: "rechnung@import-werkstatt.test",
    ...overrides,
  };
}

/** Ein vollstaendig gefuelltes Extraktionsergebnis — Ausgangspunkt der Faelle. */
function extraction(overrides: Partial<ExtractionResult> = {}): ExtractionResult {
  return {
    invoiceNumber: "F-2026-0815",
    issueDate: "30.07.2026",
    serviceDate: "28.07.2026",
    buyerReference: "991-12345-67",
    notes: "Zahlbar innerhalb von 14 Tagen.",
    buyer: {
      name: "Kunde AG",
      addressLine1: "Kundenweg 7",
      addressLine2: "Haus B",
      postalCode: "10115",
      city: "Berlin",
      countryCode: "DE",
      vatId: "DE987654321",
      email: "rechnung@kunde.test",
    },
    lines: [
      {
        description: "Beratung",
        quantity: "2",
        unitPrice: "100,00",
        taxRate: "19",
        unitCode: "Stunde",
      },
      {
        description: "Material",
        quantity: "1",
        unitPrice: "49,50",
        taxRate: "19",
        unitCode: "Stück",
      },
    ],
    documentTotals: { net: "249,50", tax: "47,41", gross: "296,91" },
    ...overrides,
  };
}

/**
 * Alle Feldpfade, die in `field_confidence` stehen koennen — aus dem
 * **Schema** abgeleitet.
 *
 * `src/lib/llm/extract.ts` flacht das Ergebnis exakt so auf (`scalarFields`).
 * Diese Funktion baut dieselbe Menge aus `extractionSchema`, damit ein neu
 * hinzugefuegtes Extraktionsfeld hier auftaucht, ohne dass jemand daran denkt.
 */
function allConfidencePaths(lineCount: number): string[] {
  const shape = extractionSchema.shape;
  const paths: string[] = [];

  for (const key of Object.keys(shape)) {
    if (key === "buyer" || key === "lines" || key === "documentTotals") continue;
    paths.push(key);
  }

  for (const key of Object.keys(extractionSchema.shape.buyer.shape)) {
    paths.push(`buyer.${key}`);
  }

  const lineKeys = Object.keys(extractionSchema.shape.lines.element.shape);
  for (let index = 0; index < lineCount; index += 1) {
    for (const key of lineKeys) paths.push(`lines.${index}.${key}`);
  }

  for (const key of ["net", "tax", "gross"]) {
    paths.push(`documentTotals.${key}`);
  }

  return paths;
}

/** Die Feldnamen, die `ReviewForm` wirklich rendert. */
function formFieldNames(input: ReturnType<typeof extractionToFormInput>): Set<string> {
  const names = new Set<string>();

  for (const key of Object.keys(input)) {
    if (key === "lines") continue;
    names.add(key);
  }

  input.lines.forEach((line, index) => {
    for (const key of Object.keys(line)) names.add(`lines[${index}].${key}`);
  });

  return names;
}

/** Baut eine Bewertung, wie sie der Zwei-Pass-Vergleich erzeugt. */
function unsure(
  path: string,
  reasons: FieldConfidenceMap[string]["reasons"],
  alternative?: string | null,
): FieldConfidenceMap {
  return {
    [path]: {
      level: "unsure",
      reasons,
      ...(alternative !== undefined ? { alternative } : {}),
    },
  };
}

// ---------------------------------------------------------------------------
console.log("\n=== 1. Pfad -> Formularfeld: die Uebersetzung selbst ===");
{
  check("Kopffeld bleibt unveraendert", formFieldName("issueDate"), "issueDate");
  check("Empfaengerfeld wird flach", formFieldName("buyer.name"), "buyerName");
  check("mehrteiliger Empfaengerpfad", formFieldName("buyer.addressLine1"), "buyerAddressLine1");
  check("Kuerzel bleibt gross", formFieldName("buyer.vatId"), "buyerVatId");
  check("Position bekommt Klammern", formFieldName("lines.0.quantity"), "lines[0].quantity");
  check("zweistellige Position", formFieldName("lines.12.unitPrice"), "lines[12].unitPrice");
}

// ---------------------------------------------------------------------------
console.log("\n=== 2. Jede moegliche Markierung findet ihr Feld ===");
{
  const input = extractionToFormInput(extraction(), profile());
  const names = formFieldNames(input);
  const paths = allConfidencePaths(extraction().lines.length);

  // Was das Formular gar nicht zeigt, darf auch nicht markiert werden — sonst
  // waere das Gate unerfuellbar. Diese beiden Gruppen sind die einzigen.
  const notInForm = paths.filter(
    (path) => path === "invoiceNumber" || path.startsWith("documentTotals."),
  );
  const inForm = paths.filter((path) => !notInForm.includes(path));

  // 5 Kopffelder + 8 Empfaengerfelder + 2 Positionen x 5 + 3 Summenfelder.
  check("Pfade insgesamt", paths.length, 26);
  check("davon ohne Formularfeld", notInForm.length, 4);

  const orphans = inForm.filter((path) => !names.has(formFieldName(path)));
  check("Markierungen ohne Eingabefeld", orphans, []);

  // Gegenprobe des Pruefkanals: ein erfundener Pfad MUSS auffallen.
  check(
    "Gegenprobe — erfundener Pfad faellt auf",
    names.has(formFieldName("buyer.gibtEsNicht")),
    false,
  );

  // Und die andere Richtung: `pendingFields` laesst genau die vier durch, die
  // kein Feld haben, gar nicht erst zu Aufgaben werden.
  const everythingUnsure: FieldConfidenceMap = Object.fromEntries(
    paths.map((path) => [path, { level: "unsure" as const, reasons: ["pass_mismatch" as const] }]),
  );

  const pending = pendingFields(everythingUnsure);
  check("aus 26 unsicheren Feldern werden Aufgaben", pending.length, 22);
  check(
    "invoiceNumber ist keine Aufgabe",
    pending.some((field) => field.path === "invoiceNumber"),
    false,
  );
  check(
    "documentTotals sind keine Aufgabe",
    pending.some((field) => field.path.startsWith("documentTotals.")),
    false,
  );
}

// ---------------------------------------------------------------------------
console.log("\n=== 3. Was markiert wird — und was nicht ===");
{
  const mixed: FieldConfidenceMap = {
    "buyer.name": { level: "certain", reasons: [] },
    "buyer.vatId": { level: "unsure", reasons: ["missing"] },
    "lines.0.unitPrice": { level: "unsure", reasons: ["pass_mismatch"], alternative: "10,00" },
  };

  const pending = pendingFields(mixed);

  check("nur Unsicheres wird Aufgabe", pending.map((f) => f.path), [
    "buyer.vatId",
    "lines.0.unitPrice",
  ]);
  check("Formularname mitgeliefert", pending.map((f) => f.field), [
    "buyerVatId",
    "lines[0].unitPrice",
  ]);
  check("Kandidat aus Pass 2 durchgereicht", pending[1]?.alternative, "10,00");
  check("ohne Kandidat kein Feld", "alternative" in (pending[0] ?? {}), false);
  check("leere Bewertung ergibt keine Aufgabe", pendingFields(null).length, 0);
  check("`certain` allein ergibt keine Aufgabe", pendingFields({
    a: { level: "certain", reasons: [] },
  }).length, 0);

  // Stabile Reihenfolge: dieselbe Menge, andere Einfuegereihenfolge.
  const reordered: FieldConfidenceMap = {
    "lines.0.unitPrice": { level: "unsure", reasons: ["pass_mismatch"], alternative: "10,00" },
    "buyer.vatId": { level: "unsure", reasons: ["missing"] },
  };
  check(
    "Reihenfolge unabhaengig vom JSON-Roundtrip",
    pendingFields(reordered).map((f) => f.path),
    pending.map((f) => f.path),
  );
}

// ---------------------------------------------------------------------------
console.log("\n=== 4. Das Confirm-Gate ===");
{
  const confidence = mergeConfidence(
    unsure("buyer.vatId", ["missing"]),
    mergeConfidence(
      unsure("lines.0.unitPrice", ["pass_mismatch"], "10,00"),
      unsure("issueDate", ["not_a_date"]),
    ),
  );

  const pending = pendingFields(confidence);
  check("drei offene Punkte", pending.length, 3);

  check("nichts bestaetigt -> gesperrt", canConfirm(pending, new Set()), false);
  check("nichts bestaetigt -> 0 erledigt", acknowledgedCount(pending, new Set()), 0);

  const partial = new Set(["buyer.vatId", "issueDate"]);
  check("zwei von drei -> weiterhin gesperrt", canConfirm(pending, partial), false);
  check("zwei von drei -> Fortschritt stimmt", acknowledgedCount(pending, partial), 2);

  const all = new Set(["buyer.vatId", "issueDate", "lines.0.unitPrice"]);
  check("alle drei -> offen", canConfirm(pending, all), true);
  check("alle drei -> Fortschritt voll", acknowledgedCount(pending, all), 3);

  // Der Fall, den ein Zaehler durchgelassen haette: die richtige *Anzahl*
  // Bestaetigungen, aber die falschen Felder.
  const wrongThree = new Set(["buyer.vatId", "issueDate", "buyer.name"]);
  check(
    "richtige Anzahl, falsche Felder -> gesperrt",
    canConfirm(pending, wrongThree),
    false,
  );
  check("und der Fortschritt zaehlt sie nicht mit", acknowledgedCount(pending, wrongThree), 2);

  // Ein Import ohne jede Markierung ist sofort bestaetigbar — der
  // Markdown-Pfad, in dem nichts geraten wurde.
  check("keine Markierung -> sofort offen", canConfirm([], new Set()), true);
}

// ---------------------------------------------------------------------------
console.log("\n=== 5. Fast alles unsicher — bleibt bedienbar ===");
{
  // Der reale Fall aus dem Spec-10-Debrief: qwen2.5vl:3b vertauscht die
  // ausgewiesenen Summen, wodurch die Gegenprobe zuschlaegt und bei einem
  // einwandfreien Dokument zweistellig viele Felder markiert sind.
  const result = extraction({ documentTotals: { net: "296,91", tax: "47,41", gross: "249,50" } });
  const confidence = ruleConfidence(result);
  const pending = pendingFields(confidence);

  check(
    "Summen-Gegenprobe markiert Menge und Preis jeder Position",
    pending.map((f) => f.path),
    [
      "lines.0.quantity",
      "lines.0.unitPrice",
      "lines.1.quantity",
      "lines.1.unitPrice",
    ],
  );
  check(
    "Begruendung ist totals_mismatch",
    pending[0]?.reasons,
    ["totals_mismatch"],
  );
  check("gesperrt, bis alle vier geprueft sind", canConfirm(pending, new Set()), false);
  check(
    "nach vier Bestaetigungen offen",
    canConfirm(pending, new Set(pending.map((f) => f.path))),
    true,
  );

  // Und die Gegenrichtung: stimmen die Summen, ist nichts markiert.
  check("stimmige Summen -> keine Markierung", pendingFields(ruleConfidence(extraction())), []);
}

// ---------------------------------------------------------------------------
console.log("\n=== 6. Jede Markierung erklaert sich im Klartext ===");
{
  const reasons = ["pass_mismatch", "not_a_number", "not_a_date", "missing", "totals_mismatch"] as const;

  for (const reason of reasons) {
    const text = REASON_TEXT[reason];
    check(`Begruendung "${reason}" hat einen Satz`, typeof text === "string" && text.length > 10, true);
  }

  check(
    "mehrere Begruendungen werden verkettet",
    reasonText({ reasons: ["missing", "not_a_date"] }),
    `${REASON_TEXT.missing} ${REASON_TEXT.not_a_date}`,
  );

  // Feldnamen: kein Pfad darf als roher Pfad beim Nutzer landen.
  check("Positionsbezeichnung ist lesbar", fieldLabel("lines.0.unitPrice"), "Position 1: Einzelpreis");
  check("Position zaehlt ab 1", fieldLabel("lines.2.quantity"), "Position 3: Menge");
  check("Kopffeld ist lesbar", fieldLabel("buyer.vatId"), "USt-IdNr.");
  check("Datumsfeld ist lesbar", fieldLabel("issueDate"), "Rechnungsdatum");

  // Alle Pfade, die Aufgaben werden koennen, haben einen sprechenden Namen.
  const paths = allConfidencePaths(1).filter(
    (path) => path !== "invoiceNumber" && !path.startsWith("documentTotals."),
  );
  const raw = paths.filter((path) => fieldLabel(path) === path);
  check("kein Pfad landet roh beim Nutzer", raw, []);
}

// ---------------------------------------------------------------------------
console.log("\n=== 7. Vorbelegung des Formulars aus der Extraktion ===");
{
  const input = extractionToFormInput(extraction(), profile());

  check("Datum nach ISO normalisiert", input.issueDate, "2026-07-30");
  check("Leistungsdatum nach ISO", input.serviceDate, "2026-07-28");
  check("Empfaenger uebernommen", input.buyerName, "Kunde AG");
  check("Land normalisiert", input.buyerCountryCode, "DE");
  check("Betrag ohne Waehrungszeichen", input.lines[0]?.unitPrice, "100.00");
  check("Einheit als UN/ECE-Code", input.lines[0]?.unitCode, "HUR");
  check("zweite Einheit als Code", input.lines[1]?.unitCode, "C62");

  // Die Rechnungsnummer aus dem Fremddokument hat kein Formularfeld — sie kann
  // gar nicht uebernommen werden (guidelines 013).
  check("keine Fremdnummer im Formular", "invoiceNumber" in input, false);

  // Unlesbares wird **durchgereicht**, nicht verworfen: Der Nutzer soll im
  // Feld sehen, was im Dokument stand.
  const messy = extractionToFormInput(
    extraction({
      issueDate: "07/08/2026",
      lines: [
        { description: "Pauschale", quantity: "ca. 2", unitPrice: "1.234,50 €", taxRate: "19 %", unitCode: null },
      ],
    }),
    profile(),
  );

  check("nicht lesbares Datum wird leer statt falsch", messy.issueDate, "");
  // Sichtbar bleibt der Wert, aber nicht zeichengleich: `parseGermanDecimal`
  // entfernt vor der Formatpruefung jeden Leerraum. „ca. 2" kommt deshalb als
  // „ca.2" im Feld an — lesbar und immer noch als das erkennbar, was im
  // Dokument stand, aber die Spur ist nicht ganz unangetastet.
  check("nicht lesbare Menge bleibt sichtbar", messy.lines[0]?.quantity, "ca.2");
  check("Euro-Zeichen faellt weg", messy.lines[0]?.unitPrice, "1234.50");
  check("Prozentzeichen faellt weg", messy.lines[0]?.taxRate, "19");
  check("fehlende Einheit -> Stueck", messy.lines[0]?.unitCode, "C62");

  // Kleinunternehmer: der Steuersatz kommt aus dem **Profil**, nie aus dem
  // Dokument (guidelines 019a).
  const small = extractionToFormInput(extraction(), profile({ is_small_business: true }));
  check("Kleinunternehmer -> Steuersatz 0 trotz 19 im Dokument", small.lines[0]?.taxRate, "0");
}

// ---------------------------------------------------------------------------
console.log("\n=== 8. Beim Bestaetigen rechnet die Engine, nicht das Dokument ===");
{
  // Das Dokument weist absichtlich falsche Summen aus. Was in die Rechnung
  // kommt, muss aus Menge x Einzelpreis entstehen — nicht aus diesen Zahlen.
  const result = extraction({
    documentTotals: { net: "999,99", tax: "190,00", gross: "1.189,99" },
  });

  const input = extractionToFormInput(result, profile());
  const draft = invoiceDraftSchema.safeParse(formToDraft(input, profile()));
  check("Entwurf aus den Review-Werten ist valide", draft.success, true);

  if (draft.success) {
    const totals = calculateTotals(draft.data);
    check("Netto aus den Positionen", totals.lineTotal, "249.50");
    check("Steuer aus der Engine", totals.taxTotal, "47.41");
    check("Brutto aus der Engine", totals.grandTotal, "296.91");
    check("die Zahl aus dem Dokument taucht nirgends auf", totals.grandTotal === "1189.99", false);

    // Live-Summen im Browser und massgebliche Rechnung auf dem Server sind
    // dieselbe Engine — zeichengleich, nicht „ungefaehr gleich".
    const preview = previewTotals(input.lines, { active: false, note: null });
    check("Live-Summe = Server-Summe", preview.totals, totals);
    check("keine Zeile uebersprungen", preview.skipped, []);
  }
}

// ---------------------------------------------------------------------------
console.log("\n=== 9. Der aufgeloeste Kandidat aus Pass 2 wirkt sich aus ===");
{
  const input = extractionToFormInput(extraction(), profile());

  // Der Nutzer waehlt im Review den zweiten Kandidaten fuer den Einzelpreis
  // („2. Leseversuch: 120,00"). Genau das macht `onUseAlternative`.
  const corrected = {
    ...input,
    lines: input.lines.map((line, index) =>
      index === 0 ? { ...line, unitPrice: "120,00" } : line,
    ),
  };

  const draft = invoiceDraftSchema.safeParse(formToDraft(corrected, profile()));
  check("Entwurf mit gewaehltem Kandidat valide", draft.success, true);

  if (draft.success) {
    const totals = calculateTotals(draft.data);
    check("Netto folgt der Korrektur", totals.lineTotal, "289.50");
    check("Brutto folgt der Korrektur", totals.grandTotal, "344.51");
  }
}

console.log(`\n=== Ergebnis: ${passed} gruen, ${failed} rot ===\n`);
process.exitCode = failed === 0 ? 0 : 1;
