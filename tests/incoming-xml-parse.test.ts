import { describe, expect, test } from "vitest";

import { readIncomingFile } from "@/lib/incoming/read";

import {
  attr,
  child,
  children,
  descend,
  ownText,
  parseInvoiceXml,
  text,
} from "@/lib/incoming/xml/parse";

/**
 * Der Parser der Eingangsseite (Spec 18, Task 4).
 *
 * Geprueft werden die Zusagen, die `parse.ts` den Adaptern gibt — nicht, dass
 * `fast-xml-parser` funktioniert:
 *
 *   1. **Betraege bleiben Strings.** Die wichtigste Zeile dieses Moduls ist
 *      `parseTagValue: false`. Faellt sie, wird aus `119.00` ein `number`, und
 *      der exakte Wert ist weg, bevor irgendeine Decimal-Bibliothek ihn sieht.
 *   2. **DTD-Entities werden nicht aufgeloest**, die fuenf vordefinierten und
 *      Zeichenreferenzen schon (Review Spec 18, D5).
 *   3. **Kaputtes XML liefert keinen Teilbaum**, sondern einen Fehler.
 *   4. Ein Element ist ueber `children()` immer eine Liste — egal ob es einmal
 *      oder zehnmal vorkommt.
 */

const CII = `<?xml version="1.0" encoding="UTF-8"?>
<rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100" xmlns:ram="urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100">
  <rsm:ExchangedDocument>
    <ram:ID>RE-2026-0815</ram:ID>
    <ram:TypeCode>380</ram:TypeCode>
  </rsm:ExchangedDocument>
  <rsm:SupplyChainTradeTransaction>
    <ram:IncludedSupplyChainTradeLineItem>
      <ram:SpecifiedTradeProduct><ram:Name>Wartung</ram:Name></ram:SpecifiedTradeProduct>
      <ram:SpecifiedLineTradeDelivery>
        <ram:BilledQuantity unitCode="HUR">3.5</ram:BilledQuantity>
      </ram:SpecifiedLineTradeDelivery>
    </ram:IncludedSupplyChainTradeLineItem>
    <ram:IncludedSupplyChainTradeLineItem>
      <ram:SpecifiedTradeProduct><ram:Name>Ersatzteil</ram:Name></ram:SpecifiedTradeProduct>
    </ram:IncludedSupplyChainTradeLineItem>
    <ram:ApplicableHeaderTradeSettlement>
      <ram:SpecifiedTradeSettlementHeaderMonetarySummation>
        <ram:LineTotalAmount>100.00</ram:LineTotalAmount>
        <ram:GrandTotalAmount currencyID="EUR">119.00</ram:GrandTotalAmount>
        <ram:TaxTotalAmount>19.000</ram:TaxTotalAmount>
        <ram:DuePayableAmount>0119.00</ram:DuePayableAmount>
      </ram:SpecifiedTradeSettlementHeaderMonetarySummation>
    </ram:ApplicableHeaderTradeSettlement>
  </rsm:SupplyChainTradeTransaction>
</rsm:CrossIndustryInvoice>`;

function root() {
  const parsed = parseInvoiceXml(CII);
  if (!parsed.ok) throw new Error("Fixture liess sich nicht parsen");
  return parsed.root;
}

function summation() {
  return descend(
    root(),
    "CrossIndustryInvoice",
    "SupplyChainTradeTransaction",
    "ApplicableHeaderTradeSettlement",
    "SpecifiedTradeSettlementHeaderMonetarySummation",
  );
}

describe("Betraege bleiben Strings", () => {
  test("ein Betrag kommt als String an, nicht als Zahl", () => {
    const totals = summation();

    expect(text(totals, "GrandTotalAmount")).toBe("119.00");
    expect(typeof text(totals, "GrandTotalAmount")).toBe("string");
  });

  test("die Schreibweise der Quelle bleibt exakt erhalten", () => {
    // Genau hier wuerde `parseTagValue: true` zuschlagen: `119.00` → 119,
    // `19.000` → 19, `0119.00` → 119. Alle drei Strings sind Belegdaten und
    // muessen unveraendert aufbewahrt werden (Spec 17: `documentTotals` sind
    // das **Gelieferte**, kein Rechenergebnis).
    const totals = summation();

    expect(text(totals, "LineTotalAmount")).toBe("100.00");
    expect(text(totals, "TaxTotalAmount")).toBe("19.000");
    expect(text(totals, "DuePayableAmount")).toBe("0119.00");
  });

  test("Attribute kommen ebenfalls als String", () => {
    expect(attr(child(summation(), "GrandTotalAmount"), "currencyID")).toBe("EUR");
  });
});

describe("Haertung", () => {
  test("nicht deklarierte Entities werden nicht aufgeloest", () => {
    // Eine Datei mit DTD kaeme gar nicht bis hierher (`detect.ts` weist sie
    // ab). Dass der Parser eine benannte Entity zusaetzlich nicht aufloest,
    // ist der zweite Riegel.
    const withEntity = `<?xml version="1.0"?>
<CrossIndustryInvoice xmlns="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100">
  <ID>&lol;</ID>
</CrossIndustryInvoice>`;

    const parsed = parseInvoiceXml(withEntity);
    expect(parsed.ok).toBe(true);

    const value = parsed.ok ? text(child(parsed.root, "CrossIndustryInvoice"), "ID") : null;
    expect(value).toBe("&lol;");
  });

  test("&amp; wird genau einmal aufgeloest, nie zu einer weiteren Entity", () => {
    const parsed = parseInvoiceXml(`<?xml version="1.0"?><X><ID>&amp;lol;</ID><N>&amp;lt;</N></X>`);
    const x = parsed.ok ? child(parsed.root, "X") : null;

    expect(text(x, "ID")).toBe("&lol;");
    expect(text(x, "N")).toBe("&lt;");
  });
});

describe("Review Spec 18, D5: vordefinierte Entities und Zeichenreferenzen", () => {
  const doc = (inner: string) => {
    const parsed = parseInvoiceXml(`<?xml version="1.0" encoding="UTF-8"?><X>${inner}</X>`);
    if (!parsed.ok) throw new Error("Fixture liess sich nicht parsen");
    return child(parsed.root, "X");
  };

  test("&amp; im Namen wird zu &", () => {
    expect(text(doc("<Name>Büro Müller GmbH &amp; Co. KG</Name>"), "Name")).toBe(
      "Büro Müller GmbH & Co. KG",
    );
  });

  test("alle fuenf vordefinierten Entities", () => {
    expect(text(doc("<T>&lt;a&gt; &quot;b&quot; &apos;c&apos; &amp;</T>"), "T")).toBe(
      `<a> "b" 'c' &`,
    );
  });

  test("numerische Zeichenreferenzen, dezimal und hexadezimal", () => {
    expect(text(doc("<T>M&#252;ller &#x26; S&#246;hne</T>"), "T")).toBe("Müller & Söhne");
    expect(text(doc("<T>Gr&#228;fe</T>"), "T")).toBe("Gräfe");
  });

  test("auch in Attributen und im Text eines Elements mit Attributen", () => {
    const x = doc(`<A schemeID="A&amp;B">C&amp;D</A>`);
    const a = child(x, "A");

    expect(attr(a, "schemeID")).toBe("A&B");
    expect(ownText(a)).toBe("C&D");
  });

  test.each([
    ["NUL", "&#0;"],
    ["Surrogat, Anfang", "&#xD800;"],
    ["Surrogat, Ende", "&#xDFFF;"],
    ["Nichtzeichen FFFE", "&#xFFFE;"],
    ["Nichtzeichen FFFF", "&#xFFFF;"],
    ["oberhalb von Unicode", "&#x110000;"],
  ])("ungueltiger Codepunkt bleibt roh stehen: %s", (_label, reference) => {
    expect(text(doc(`<T>a${reference}b</T>`), "T")).toBe(`a${reference}b`);
  });

  test("Grenzwerte gueltiger Codepunkte werden aufgeloest", () => {
    expect(text(doc("<T>&#xD7FF;&#xE000;&#xFFFD;&#x10000;&#x10FFFF;</T>"), "T")).toBe(
      "\u{D7FF}\u{E000}\u{FFFD}\u{10000}\u{10FFFF}",
    );
  });

  test("Gegenprobe: ein Dokument mit DTD-Entity wird weiter abgelehnt", async () => {
    const bytes = new TextEncoder().encode(
      `<?xml version="1.0"?><!DOCTYPE x [<!ENTITY a "b">]><CrossIndustryInvoice xmlns="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100"><ID>&a;</ID></CrossIndustryInvoice>`,
    );
    const result = await readIncomingFile(bytes, "xml");

    expect(result.ok).toBe(false);
  });

  test("kaputtes XML liefert einen Fehler und keinen Teilbaum", () => {
    const kaputt = `<?xml version="1.0"?>
<CrossIndustryInvoice><ExchangedDocument><ID>RE-1</ID></CrossIndustryInvoice>`;

    const parsed = parseInvoiceXml(kaputt);

    expect(parsed.ok).toBe(false);
    expect(parsed.ok === false && parsed.code).toBe("xml_malformed");
  });

  test("die Fehlermeldung traegt keinen Dokumentinhalt nach aussen", () => {
    const mitGeheimnis = `<?xml version="1.0"?>
<Invoice><Kunde>Musterfirma GmbH</Kunde><Betrag>4711.00</Betrag>`;

    const parsed = parseInvoiceXml(mitGeheimnis);

    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.reason).not.toContain("Musterfirma");
    expect(parsed.reason).not.toContain("4711");
  });
});

describe("Zugriff auf den Baum", () => {
  test("Namensraum-Praefixe sind entfernt", () => {
    // `rsm:CrossIndustryInvoice` ist im Baum `CrossIndustryInvoice`. Der
    // Adapter wird damit unabhaengig vom Praefix der Quelle.
    expect(child(root(), "CrossIndustryInvoice")).not.toBeNull();
    expect(child(root(), "rsm:CrossIndustryInvoice")).toBeNull();
  });

  test("children() liefert auch bei einem einzigen Vorkommen eine Liste", () => {
    const transaction = descend(root(), "CrossIndustryInvoice", "SupplyChainTradeTransaction");

    expect(children(transaction, "IncludedSupplyChainTradeLineItem")).toHaveLength(2);
    expect(children(transaction, "ApplicableHeaderTradeSettlement")).toHaveLength(1);
    expect(children(transaction, "GibtEsNicht")).toHaveLength(0);
  });

  test("ein fehlendes Element ist null und kein Fehler", () => {
    // Auf der Eingangsseite ist Fehlendes der Normalfall — daraus wird in
    // Spec 20 ein Befund, hier darf es nichts werfen.
    expect(descend(root(), "CrossIndustryInvoice", "GibtEsNicht", "ErstRecht")).toBeNull();
    expect(text(null, "Egal")).toBeNull();
    expect(attr(null, "unitCode")).toBeNull();
    expect(children(null, "Egal")).toHaveLength(0);
  });

  test("ein Element mit Attributen liefert trotzdem seinen Text", () => {
    const quantity = descend(
      children(
        descend(root(), "CrossIndustryInvoice", "SupplyChainTradeTransaction"),
        "IncludedSupplyChainTradeLineItem",
      )[0] ?? null,
      "SpecifiedLineTradeDelivery",
    );

    expect(text(quantity, "BilledQuantity")).toBe("3.5");
    expect(attr(child(quantity, "BilledQuantity"), "unitCode")).toBe("HUR");
    expect(ownText(child(quantity, "BilledQuantity"))).toBe("3.5");
  });

  test("ein leeres Element ist null und nicht der Leerstring", () => {
    const leer = parseInvoiceXml(
      `<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2"><ID></ID><Note>   </Note></Invoice>`,
    );

    expect(leer.ok).toBe(true);
    if (!leer.ok) return;

    const invoice = child(leer.root, "Invoice");
    expect(text(invoice, "ID")).toBeNull();
    expect(text(invoice, "Note")).toBeNull();
  });
});

describe("Review Spec 18, D3: tiefe Verschachtelung", () => {
  const CII_ROOT =
    '<?xml version="1.0" encoding="UTF-8"?><rsm:CrossIndustryInvoice xmlns:rsm="urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100">';
  const deep = (depth: number) =>
    `${CII_ROOT}${"<a>".repeat(depth)}${"</a>".repeat(depth)}</rsm:CrossIndustryInvoice>`;

  test("1000 Ebenen ergeben einen Code statt einer Ausnahme", () => {
    const parsed = parseInvoiceXml(deep(1000));
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.code).toBe("xml_too_deep");
  });

  test("readIncomingFile wirft nie — die Stufe bekommt einen Code", async () => {
    const result = await readIncomingFile(new TextEncoder().encode(deep(20000)), "xml");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.code).toBe("xml_too_deep");
  });

  test("auch ein kaputtes PDF wirft nicht", async () => {
    const result = await readIncomingFile(new TextEncoder().encode("%PDF-1.7\n kaputt"), "pdf");
    expect(result.ok).toBe(false);
  });
});
