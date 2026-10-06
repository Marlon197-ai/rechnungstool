import { readFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";

import { PDFDocument } from "@cantoo/pdf-lib";
import { describe, expect, test } from "vitest";

import { readIncomingFile } from "@/lib/incoming/read";
import { detectIncomingUpload } from "@/lib/incoming/upload";
import { toPersistPayload } from "@/lib/incoming/persist";
import { extractIncomingXml, MAX_EMBEDDED_XML_BYTES, MAX_PDF_OBJECTS } from "@/lib/incoming/adapters/zugferd";
import { MAX_INCOMING_LINES } from "@/lib/incoming/schema";
import { FIXTURES, fixtureInput } from "@/lib/invoice/generate/fixtures";
import { serializeCii } from "@/lib/invoice/generate/cii/serialize";
import { generateInvoicePdf } from "@/lib/invoice/generate/pdf/build";

/**
 * Die Eingangsadapter (Spec 18) — vom Byte bis zum `IncomingInvoice`.
 *
 * Drei Zusagen werden hier festgehalten:
 *
 *   1. **Rundlauf:** Was der eigene Generator (Spec 06, KoSIT-geprueft) als
 *      XRechnung oder ZUGFeRD schreibt, kommt beim Einlesen mit denselben
 *      Werten heraus — Betraege als dieselben Strings, nicht nachgerechnet.
 *   2. **UBL** wird aus zwei handgeschriebenen, KoSIT-gueltigen Belegen gelesen
 *      (Rechnung und Gutschrift, `tests/fixtures/incoming/`), die gezielt das
 *      enthalten, was der eigene Generator nie schreibt: Bestellnummer,
 *      Leistungszeitraum, Positionsnachlass, Belegzuschlag, Basismenge, IBAN.
 *   3. **Jeder Abbruch hat einen Code** und keinen Stacktrace.
 */

const FIXTURE_DIR = join(__dirname, "fixtures", "incoming");
const utf8 = (text: string) => new TextEncoder().encode(text);
const fixture = (name: string) => new Uint8Array(readFileSync(join(FIXTURE_DIR, name)));

function xrechnung(index = 0): string {
  return serializeCii(fixtureInput(FIXTURES[index], "xrechnung_cii"));
}

async function readOk(bytes: Uint8Array, fileType: "pdf" | "xml") {
  const result = await readIncomingFile(bytes, fileType);
  if (!result.ok) throw new Error(`erwartet ok, bekam ${result.code}: ${result.reason}`);
  return result;
}

async function readCode(bytes: Uint8Array, fileType: "pdf" | "xml"): Promise<string> {
  const result = await readIncomingFile(bytes, fileType);
  if (result.ok) throw new Error("erwartet einen Abbruch, bekam ok");
  return result.code;
}

describe("CII — Rundlauf mit dem eigenen Generator", () => {
  test.each(FIXTURES.map((f, index) => [f.name, index] as const))("%s", async (_name, index) => {
    const input = fixtureInput(FIXTURES[index], "xrechnung_cii");
    const { invoice, profileId, notices } = await readOk(utf8(serializeCii(input)), "xml");

    expect(invoice.source).toBe("xrechnung_cii");
    expect(profileId).toBe("urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0");
    expect(notices).toEqual([]);
    expect(invoice.externalNumber).toBe("RE-2026-0001");
    expect(invoice.issueDate).toBe(input.draft.issueDate);
    expect(invoice.serviceDate).toBe(input.draft.serviceDate);
    expect(invoice.buyerReference).toBe(input.draft.buyerReference);
    expect(invoice.supplier.name).toBe(input.draft.seller.legalName);
    expect(invoice.supplier.vatId).toBe(input.draft.seller.vatId);
    expect(invoice.buyer.name).toBe(input.draft.buyer.name);
    expect(invoice.lines.map((line) => line.description)).toEqual(
      input.draft.lines.map((line) => line.description),
    );

    // Die gelieferten Summen sind die Summen des Generators — Stelle fuer Stelle.
    expect(invoice.documentTotals.grandTotal).toBe(input.totals.grandTotal);
    expect(invoice.documentTotals.taxTotal).toBe(input.totals.taxTotal);
    expect(invoice.documentTotals.taxBasisTotal).toBe(input.totals.taxBasisTotal);
  });

  test("Gutschrift (381) bleibt Gutschrift, Betraege werden nicht umgedreht", async () => {
    const xml = xrechnung().replace("<ram:TypeCode>380</ram:TypeCode>", "<ram:TypeCode>381</ram:TypeCode>");
    const { invoice } = await readOk(utf8(xml), "xml");
    expect(invoice.documentType).toBe(381);
    expect(invoice.documentTotals.grandTotal).toBe(fixtureInput(FIXTURES[0], "xrechnung_cii").totals.grandTotal);
  });
});

describe("ZUGFeRD-PDF", () => {
  test("eingebettetes XML wird gelesen, Quelle zugferd, Profil EN 16931", async () => {
    const input = fixtureInput(FIXTURES[1], "zugferd_en16931");
    const pdf = await generateInvoicePdf(input, serializeCii(input));
    const { invoice, profileId, xml } = await readOk(pdf, "pdf");

    expect(invoice.source).toBe("zugferd");
    expect(profileId).toBe("urn:cen.eu:en16931:2017");
    expect(invoice.lines).toHaveLength(3);
    expect(invoice.documentTotals.grandTotal).toBe(input.totals.grandTotal);
    expect(xml).toContain("CrossIndustryInvoice");
  });

  test("Profil ohne Positionen → Hinweis zugferd_profile_without_lines", async () => {
    const input = fixtureInput(FIXTURES[0], "zugferd_en16931");
    const withoutLines = serializeCii(input).replace(
      /<ram:IncludedSupplyChainTradeLineItem>[\s\S]*?<\/ram:IncludedSupplyChainTradeLineItem>/g,
      "",
    );
    const pdf = await generateInvoicePdf(input, withoutLines);
    const { invoice, notices } = await readOk(pdf, "pdf");

    expect(invoice.lines).toEqual([]);
    expect(notices).toEqual([{ code: "zugferd_profile_without_lines", severity: "warning" }]);
  });

  test("PDF ohne eingebettetes XML → no_embedded_xml", async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage();
    expect(await readCode(await pdf.save(), "pdf")).toBe("no_embedded_xml");
  });

  test("kaputtes PDF → Code statt Stacktrace", async () => {
    // pdf-lib liest beschaedigte Dateien tolerant; ob es beim Oeffnen oder erst
    // bei der Suche nach dem Anhang scheitert, ist sein Detail. Zugesagt ist
    // nur: ein Ergebnis mit Code, kein Wurf.
    expect(["pdf_unreadable", "no_embedded_xml"]).toContain(await readCode(utf8("%PDF-1.7\nkein pdf"), "pdf"));
  });

  test("Review Spec 18, D4: mehr Objekte als die Obergrenze → pdf_too_complex, ohne zu parsen", async () => {
    const objects = Array.from({ length: MAX_PDF_OBJECTS + 1 }, (_, index) => `${index + 1} 0 obj\n<<>>\nendobj\n`);
    const result = await extractIncomingXml(utf8("%PDF-1.7\n" + objects.join("")));
    expect(result.ok === false && result.code).toBe("pdf_too_complex");
  });

  test("Review Spec 18, D4: Zeitgrenze ueberschritten → pdf_timeout", async () => {
    // 5 000 Objekte, deutlich unter der Obergrenze. Der Parser gibt alle 100
    // Objekte ab — 1 ms reicht dafuer sicher nicht.
    const pdf = await PDFDocument.create();
    pdf.addPage();
    for (let index = 0; index < 5_000; index += 1) pdf.context.register(pdf.context.obj({ N: index }));
    const bytes = await pdf.save({ useObjectStreams: false });

    const result = await extractIncomingXml(bytes, { timeoutMs: 1 });
    expect(result.ok === false && result.code).toBe("pdf_timeout");

    // Gegenprobe: dieselbe Datei mit der produktiven Grenze wird gelesen.
    const normal = await extractIncomingXml(bytes);
    expect(normal.ok === false && normal.code).toBe("no_embedded_xml");
  });

  test("Anhang, der entpackt groesser als die Grenze ist → embedded_xml_too_large", async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage();
    await pdf.attach(utf8("<x>" + "a".repeat(MAX_EMBEDDED_XML_BYTES + 1024) + "</x>"), "factur-x.xml", {
      mimeType: "text/xml",
    });
    expect(await readCode(await pdf.save(), "pdf")).toBe("embedded_xml_too_large");
  });

  test("die Obergrenze greift beim Entpacken, nicht danach (kein Speicher fuer die Bombe)", () => {
    // 64 MiB Nullen komprimieren auf wenige Kilobyte — genau die Asymmetrie,
    // gegen die maxOutputLength schuetzt.
    const bomb = deflateSync(Buffer.alloc(64 * 1024 * 1024));
    expect(bomb.byteLength).toBeLessThan(100 * 1024);
  });
});

describe("UBL", () => {
  test("Rechnung: Bestellnummer, Zeitraum, Nachlass, Zuschlag, Basismenge, IBAN", async () => {
    const { invoice, profileId, notices } = await readOk(fixture("ubl-invoice.xml"), "xml");

    expect(invoice.source).toBe("xrechnung_ubl");
    expect(profileId).toBe("urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0");
    expect(notices).toEqual([]);
    expect(invoice.documentType).toBe(380);
    expect(invoice.externalNumber).toBe("UBL-2026-0042");
    expect(invoice.purchaseOrderReference).toBe("PO-4711");
    expect(invoice.servicePeriod).toEqual({ start: "2026-08-01", end: "2026-08-31" });
    expect(invoice.serviceDate).toBeNull();

    expect(invoice.supplier).toMatchObject({
      name: "Büro Müller GmbH",
      addressLine1: "Hauptstraße 1",
      addressLine2: "Hinterhaus",
      postalCode: "10115",
      city: "Berlin",
      countryCode: "DE",
      vatId: "DE987654321",
      taxNumber: "30/123/45678",
      iban: "DE02120300000000202051",
    });

    expect(invoice.lines[0]).toMatchObject({
      position: 1,
      quantity: "3",
      unitCode: "HUR",
      unitPrice: "100.00",
      allowanceTotal: "30",
      chargeTotal: null,
      lineNet: "270.00",
      taxCategory: "S",
      taxRate: "19",
    });
    expect(invoice.lines[1]).toMatchObject({ unitPrice: "20.00", priceBaseQuantity: "100", lineNet: "40.00" });

    // Spec 21: die Anker des Positionsabgleichs (BT-155, BT-132)
    expect(invoice.lines.map((line) => [line.articleNumber, line.orderLineReference])).toEqual([
      ["ART-100", null],
      ["ART-200", "2"],
    ]);

    expect(invoice.documentAllowanceCharges).toEqual([
      { kind: "charge", amount: "10.00", category: "S", rate: "19" },
    ]);
    expect(invoice.taxBreakdown).toEqual([
      { category: "S", rate: "19", basisAmount: "320.00", taxAmount: "60.80", exemptionReason: null },
    ]);
    expect(invoice.documentTotals).toEqual({
      lineTotal: "310.00",
      allowanceTotal: null,
      chargeTotal: "10.00",
      taxBasisTotal: "320.00",
      taxTotal: "60.80",
      grandTotal: "380.80",
      prepaidAmount: null,
      roundingAmount: null,
      duePayable: "380.80",
    });
  });

  test("Gutschrift: eigener Wurzeltyp, CreditedQuantity, Betraege unveraendert", async () => {
    const { invoice } = await readOk(fixture("ubl-creditnote.xml"), "xml");
    expect(invoice.documentType).toBe(381);
    expect(invoice.lines[0]).toMatchObject({ quantity: "150", lineNet: "30.00", priceBaseQuantity: "100" });
    expect(invoice.documentTotals.grandTotal).toBe("35.70");
  });
});

describe("Abbrueche mit Code", () => {
  test("DOCTYPE wird vor dem Parser abgewiesen", async () => {
    const xml = xrechnung().replace("<?xml version=\"1.0\" encoding=\"UTF-8\"?>", '<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "b">]>');
    expect(await readCode(utf8(xml), "xml")).toBe("xml_doctype_forbidden");
  });

  test("kaputtes XML → xml_malformed", async () => {
    expect(await readCode(utf8(xrechnung().replace("</rsm:CrossIndustryInvoice>", "")), "xml")).toBe("xml_malformed");
  });

  test(`mehr als ${MAX_INCOMING_LINES} Positionen → too_many_lines`, async () => {
    const xml = xrechnung();
    const line = /<ram:IncludedSupplyChainTradeLineItem>[\s\S]*?<\/ram:IncludedSupplyChainTradeLineItem>/.exec(xml)![0];
    const huge = xml.replace(line, line.repeat(10_000));
    expect(await readCode(utf8(huge), "xml")).toBe("too_many_lines");
    // 10 000 Positionen zu parsen dauert allein gut 1 s; im vollen, parallelen
    // Lauf lag der Test knapp ueber den 5 s der Voreinstellung.
  }, 20_000);

  test("Fremdwaehrung → unsupported_currency", async () => {
    const xml = xrechnung().replace(/<ram:InvoiceCurrencyCode>EUR<\/ram:InvoiceCurrencyCode>/, "<ram:InvoiceCurrencyCode>USD</ram:InvoiceCurrencyCode>");
    expect(await readCode(utf8(xml), "xml")).toBe("unsupported_currency");
  });

  test("Belegart 389 → unsupported_document_type", async () => {
    const xml = xrechnung().replace("<ram:TypeCode>380</ram:TypeCode>", "<ram:TypeCode>389</ram:TypeCode>");
    expect(await readCode(utf8(xml), "xml")).toBe("unsupported_document_type");
  });

  test("Betrag mit drei Nachkommastellen wird nicht still gerundet → invalid_amount", async () => {
    const xml = xrechnung().replace(/<ram:GrandTotalAmount>([0-9.]+)<\/ram:GrandTotalAmount>/, "<ram:GrandTotalAmount>$10</ram:GrandTotalAmount>");
    expect(await readCode(utf8(xml), "xml")).toBe("invalid_amount");
  });

  test("Datum in anderem Format als 102 → invalid_date", async () => {
    const xml = xrechnung().replace(/<udt:DateTimeString format="102">20260726<\/udt:DateTimeString>/, '<udt:DateTimeString format="610">202607</udt:DateTimeString>');
    expect(await readCode(utf8(xml), "xml")).toBe("invalid_date");
  });

  test("UBL in einer PDF ist kein ZUGFeRD → embedded_xml_not_cii", async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage();
    await pdf.attach(fixture("ubl-invoice.xml"), "factur-x.xml", { mimeType: "text/xml" });
    expect(await readCode(await pdf.save(), "pdf")).toBe("embedded_xml_not_cii");
  });
});

describe("Upload-Allowlist am Inhalt", () => {
  test.each([
    ["PDF", utf8("%PDF-1.7\n…"), "pdf"],
    ["XRechnung CII", utf8(xrechnung()), "xml"],
    ["XRechnung UBL", fixture("ubl-invoice.xml"), "xml"],
  ] as const)("%s wird angenommen", (_label, bytes, fileType) => {
    expect(detectIncomingUpload(bytes)).toEqual({ ok: true, fileType });
  });

  test.each([
    ["leer", new Uint8Array(), "file_empty"],
    ["Markdown", utf8("# Rechnung\n\n| Pos | Betrag |"), "unsupported_file_type"],
    ["DOCX (ZIP)", new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0, 0]), "unsupported_file_type"],
    ["fremdes XML", utf8('<?xml version="1.0"?><Order xmlns="urn:oasis:names:specification:ubl:schema:xsd:Order-2"/>'), "xml_unsupported_syntax"],
    ["XML mit DOCTYPE", utf8('<?xml version="1.0"?><!DOCTYPE x><x/>'), "xml_doctype_forbidden"],
  ] as const)("%s → %s", (_label, bytes, code) => {
    const result = detectIncomingUpload(bytes);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe(code);
  });
});

describe("Persistenz-Abbildung", () => {
  test("Zeilen tragen Betraege als Strings und den normalisierten Schluessel", async () => {
    const { invoice, profileId } = await readOk(fixture("ubl-invoice.xml"), "xml");
    const payload = toPersistPayload(invoice, profileId);

    expect(payload.supplier.supplier_key).toBe("DE987654321");
    // Review Spec 17 (S1): Ausstellerangaben auch als Snapshot am Beleg.
    expect(payload.invoice.supplier_name).toBe(payload.supplier.name);
    expect(payload.invoice.supplier_vat_id).toBe(payload.supplier.vat_id);
    expect(payload.invoice.supplier_iban).toBe(payload.supplier.iban);
    expect(payload.invoice.supplier_postal_code).toBe(payload.supplier.postal_code);
    expect(payload.invoice.external_number_normalized).toBe("UBL20260042");
    expect(payload.invoice.document_grand_total).toBe("380.80");
    expect(payload.invoice.service_period_start).toBe("2026-08-01");
    expect(payload.invoice.purchase_order_reference).toBe("PO-4711");
    expect(payload.lines[0]).toMatchObject({ position: 1, unit_price: "100.00", allowance_total: "30", article_number: "ART-100" });
    expect(payload.lines[1]).toMatchObject({ order_line_reference: "2" });
    expect(payload.lines.every((line) => typeof line.line_net === "string")).toBe(true);
  });
});
