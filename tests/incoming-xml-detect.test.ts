import { describe, expect, test } from "vitest";

import {
  XML_NAMESPACE,
  decodeXml,
  detectXmlSyntax,
  rejectDoctype,
} from "@/lib/incoming/xml/detect";

/**
 * Die Haertung und die Syntaxerkennung der Eingangsseite (Spec 18).
 *
 * Diese Datei prueft nicht, dass Regexe funktionieren, sondern die drei
 * Zusagen, auf denen der gesamte XML-Pfad steht:
 *
 *   1. **Kein praepariertes Dokument erreicht den Parser.** DOCTYPE und
 *      Entity-Deklarationen werden textuell abgewiesen — unabhaengig davon,
 *      wie `fast-xml-parser` gerade konfiguriert ist.
 *   2. **Die Syntax entscheidet der Namensraum**, nicht das Praefix und nicht
 *      die Dateiendung. Sonst genuegte ein umbenanntes `rsm:`, um einen
 *      Adapter auf ein fremdes Format zu setzen.
 *   3. **Alles andere wird abgelehnt, mit Code.** Eine Datei, die wir nicht
 *      lesen koennen, darf nicht halb eingelesen werden.
 */

const CII = `<?xml version="1.0" encoding="UTF-8"?>
<rsm:CrossIndustryInvoice xmlns:rsm="${XML_NAMESPACE.cii}" xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100">
  <rsm:ExchangedDocument><ram:ID>RE-2026-0815</ram:ID></rsm:ExchangedDocument>
</rsm:CrossIndustryInvoice>`;

const UBL_INVOICE = `<?xml version="1.0" encoding="UTF-8"?>
<Invoice xmlns="${XML_NAMESPACE.ublInvoice}" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
  <cbc:ID>RE-2026-0815</cbc:ID>
</Invoice>`;

const UBL_CREDIT_NOTE = `<?xml version="1.0" encoding="UTF-8"?>
<CreditNote xmlns="${XML_NAMESPACE.ublCreditNote}">
  <ID>GS-2026-0001</ID>
</CreditNote>`;

function bytes(text: string): Uint8Array {
  return new TextEncoder().encode(text);
}

describe("Haertung vor dem Parsen", () => {
  test("XXE: ein DOCTYPE mit externer Entity wird abgewiesen", () => {
    // Der klassische XXE-Traeger. Wuerde ein Parser ihn aufloesen, stuende der
    // Inhalt einer Serverdatei anschliessend im Rechnungsfeld.
    const xxe = `<?xml version="1.0"?>
<!DOCTYPE foo [ <!ENTITY xxe SYSTEM "file:///etc/passwd"> ]>
<rsm:CrossIndustryInvoice xmlns:rsm="${XML_NAMESPACE.cii}">&xxe;</rsm:CrossIndustryInvoice>`;

    const result = detectXmlSyntax(xxe);

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.code).toBe("xml_doctype_forbidden");
  });

  test("Billion Laughs: geschachtelte Entities werden abgewiesen", () => {
    const billionLaughs = `<?xml version="1.0"?>
<!DOCTYPE lolz [
  <!ENTITY lol "lol">
  <!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">
  <!ENTITY lol3 "&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;&lol2;">
]>
<rsm:CrossIndustryInvoice xmlns:rsm="${XML_NAMESPACE.cii}">&lol3;</rsm:CrossIndustryInvoice>`;

    const result = detectXmlSyntax(billionLaughs);

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.code).toBe("xml_doctype_forbidden");
  });

  test("eine Entity-Deklaration ohne DOCTYPE wird ebenfalls abgewiesen", () => {
    // Zweiter Riegel: Er greift auch, falls die DOCTYPE-Erkennung je fiele.
    expect(rejectDoctype("<!ENTITY lol 'lol'>")?.code).toBe("xml_entity_declaration");
  });

  test("die Sperre ist nicht umgehbar durch Schreibweise oder Position", () => {
    expect(rejectDoctype("<!doctype html>")?.code).toBe("xml_doctype_forbidden");
    expect(rejectDoctype("<!DoCtYpE foo>")?.code).toBe("xml_doctype_forbidden");
    expect(rejectDoctype(`${CII}\n<!DOCTYPE nachgestellt>`)?.code).toBe("xml_doctype_forbidden");
  });

  test("ein unbedenkliches Dokument passiert die Sperre", () => {
    expect(rejectDoctype(CII)).toBeNull();
    expect(rejectDoctype(UBL_INVOICE)).toBeNull();
  });
});

describe("Kodierung", () => {
  test("UTF-8 wird gelesen, ein BOM entfernt", () => {
    const withBom = decodeXml(bytes(`﻿${CII}`));

    expect(withBom.ok).toBe(true);
    expect(withBom.ok === true && withBom.text.startsWith("<?xml")).toBe(true);
  });

  test("UTF-16 wird abgewiesen, statt mehrdeutig gelesen zu werden", () => {
    // In UTF-16 stuende `<!DOCTYPE` als `<\0!\0D\0…` in den Bytes — die
    // textuelle Sperre sieht es dann nicht. Deshalb endet UTF-16 hier.
    const utf16 = new Uint8Array([0xff, 0xfe, 0x3c, 0x00, 0x3f, 0x00]);

    const result = decodeXml(utf16);

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.code).toBe("xml_not_utf8");
  });
});

describe("Syntaxerkennung am Wurzelelement", () => {
  test("CII, UBL-Rechnung und UBL-Gutschrift werden unterschieden", () => {
    expect(detectXmlSyntax(CII)).toMatchObject({ ok: true, syntax: "cii" });
    expect(detectXmlSyntax(UBL_INVOICE)).toMatchObject({ ok: true, syntax: "ubl-invoice" });
    expect(detectXmlSyntax(UBL_CREDIT_NOTE)).toMatchObject({
      ok: true,
      syntax: "ubl-creditnote",
    });
  });

  test("das Praefix ist egal — der Namensraum entscheidet", () => {
    const fremdesPraefix = `<?xml version="1.0"?>
<beliebig:CrossIndustryInvoice xmlns:beliebig="${XML_NAMESPACE.cii}"></beliebig:CrossIndustryInvoice>`;
    const ohnePraefix = `<?xml version="1.0"?>
<CrossIndustryInvoice xmlns="${XML_NAMESPACE.cii}"></CrossIndustryInvoice>`;

    expect(detectXmlSyntax(fremdesPraefix)).toMatchObject({ ok: true, syntax: "cii" });
    expect(detectXmlSyntax(ohnePraefix)).toMatchObject({ ok: true, syntax: "cii" });
  });

  test("ein `rsm:`-Praefix auf einem fremden Namensraum taeuscht nicht", () => {
    const getarnt = CII.replace(XML_NAMESPACE.cii, "urn:beispiel:etwas-anderes");

    const result = detectXmlSyntax(getarnt);

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.code).toBe("xml_unsupported_syntax");
  });

  test("Kommentare und Verarbeitungsanweisungen vor der Wurzel stoeren nicht", () => {
    const mitProlog = `<?xml version="1.0"?>
<!-- Exportiert am 20.09.2026 -->
<?irgendeine-anweisung wert?>
<!-- noch ein Kommentar -->
${CII.split("\n").slice(1).join("\n")}`;

    expect(detectXmlSyntax(mitProlog)).toMatchObject({ ok: true, syntax: "cii" });
  });

  test("ZUGFeRD 1.0 wird erkannt und benannt, nicht nur abgelehnt", () => {
    const zugferd1 = `<?xml version="1.0"?>
<rsm:CrossIndustryDocument xmlns:rsm="urn:ferd:CrossIndustryDocument:invoice:1p0"></rsm:CrossIndustryDocument>`;

    const result = detectXmlSyntax(zugferd1);

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.code).toBe("xml_unsupported_syntax");
    expect(result.ok === false && result.reason).toContain("ZUGFeRD 1.0");
  });

  test("beliebiges XML wird abgelehnt", () => {
    const result = detectXmlSyntax("<konfiguration><wert>1</wert></konfiguration>");

    expect(result.ok).toBe(false);
    expect(result.ok === false && result.code).toBe("xml_unsupported_syntax");
  });

  test("eine Datei ohne Wurzelelement wird abgelehnt", () => {
    expect(detectXmlSyntax("kein XML, nur Text")).toMatchObject({
      ok: false,
      code: "xml_no_root_element",
    });
    expect(detectXmlSyntax("<?xml version=\"1.0\"?>")).toMatchObject({
      ok: false,
      code: "xml_no_root_element",
    });
  });

  test("ein Wurzelelement ohne Namensraum wird abgelehnt", () => {
    // `<Invoice>` ohne `xmlns` ist kein UBL — und waere die bequemste Art,
    // die Erkennung zu ueberreden.
    expect(detectXmlSyntax("<Invoice><ID>1</ID></Invoice>")).toMatchObject({
      ok: false,
      code: "xml_unsupported_syntax",
    });
  });
});
