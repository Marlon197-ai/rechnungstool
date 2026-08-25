import {
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRawStream,
  PDFString,
  decodePDFRawStream,
} from "@cantoo/pdf-lib";

import {
  ZUGFERD_ATTACHMENT_NAME,
  ZUGFERD_CONFORMANCE_LEVEL,
  ZUGFERD_VERSION,
} from "@/lib/invoice/generate/profiles";
import { stripInvalidXmlChars } from "@/lib/invoice/generate/text";

/**
 * PDF/A-3b-Mechanik: OutputIntent, XMP, Trailer-ID.
 *
 * Getrennt vom Layout, weil das hier reine Formatkonformitaet ist — es haengt
 * an keinem einzigen Rechnungswert. Was hier steht, prueft veraPDF; was im
 * Layout steht, prueft ein Mensch.
 *
 * Die Anforderungen im Einzelnen (ISO 19005-3, Level B):
 *  - **OutputIntent** mit eingebettetem ICC-Profil und Subtype `GTS_PDFA1`.
 *    Ohne definierten Ausgabefarbraum ist "wie sieht das Dokument aus" nicht
 *    beantwortbar, und genau das ist der Zweck von PDF/A.
 *  - **XMP** mit `pdfaid:part` und `pdfaid:conformance`. Zusaetzlich verlangt
 *    ZUGFeRD ein eigenes Extension-Schema mit `DocumentType`,
 *    `DocumentFileName`, `Version` und `ConformanceLevel` — daran erkennt ein
 *    Empfangssystem, dass und wie das XML eingebettet ist, ohne den Anhang zu
 *    oeffnen.
 *  - **Extension-Schema-Deklaration**: PDF/A erlaubt fremde XMP-Namensraeume
 *    nur, wenn sie im `pdfaExtension`-Block beschrieben sind. Fehlt die
 *    Beschreibung, ist die Datei formal ungueltig — auch wenn die Felder selbst
 *    korrekt sind.
 *  - **Trailer-ID**: in PDF/A Pflicht, wird von pdf-lib nicht automatisch gesetzt.
 */

/**
 * Deterministische ID aus dem Inhalt.
 *
 * Bewusst kein Zufall und keine Uhrzeit: Spec 06 verlangt byte-stabile
 * Ausgabe bei gleicher Eingabe. Eine zufaellige Datei-ID waere der einfachste
 * Weg, diese Eigenschaft unbemerkt zu verlieren.
 */
function contentId(seed: string): string {
  // Vier FNV-1a-Durchlaeufe mit verschiedenen Startwerten, aneinandergehaengt
  // auf die 32 Hexstellen, die das ID-Feld erwartet. Das ergibt **keine** 128
  // Bit Entropie — die vier Laeufe unterscheiden sich nur im Startwert und sind
  // damit korreliert. Fuer eine Datei-ID reicht das: Sie ist eine Kennung, kein
  // Nachweis, und PDF/A verlangt an dieser Stelle nichts Kryptografisches.
  const parts: string[] = [];
  for (let salt = 0; salt < 4; salt += 1) {
    let hash = 0x811c9dc5 ^ salt;
    for (let i = 0; i < seed.length; i += 1) {
      hash ^= seed.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    parts.push(hash.toString(16).padStart(8, "0"));
  }
  return parts.join("").toUpperCase();
}

/** sRGB-OutputIntent mit eingebettetem ICC-Profil. */
export function setOutputIntent(pdf: PDFDocument, iccProfile: Uint8Array): void {
  const iccStream = pdf.context.stream(iccProfile, {
    // sRGB ist dreikanalig; veraPDF prueft, dass N zum Profil passt.
    N: 3,
    Length: iccProfile.length,
  });
  const iccRef = pdf.context.register(iccStream);

  const outputIntent = pdf.context.obj({
    Type: "OutputIntent",
    S: "GTS_PDFA1",
    OutputConditionIdentifier: PDFString.of("sRGB IEC61966-2.1"),
    Info: PDFString.of("sRGB IEC61966-2.1"),
    RegistryName: PDFString.of("http://www.color.org"),
    DestOutputProfile: iccRef,
  });

  pdf.catalog.set(
    PDFName.of("OutputIntents"),
    pdf.context.obj([pdf.context.register(outputIntent)]),
  );
}

type XmpInput = {
  title: string;
  author: string;
  subject: string;
  creator: string;
  /** Fachliches Rechnungsdatum, nicht "jetzt" — sonst ist die Ausgabe nicht byte-stabil. */
  date: Date;
  /**
   * Traegt dieses PDF ein eingebettetes CII-XML? (Spec 13)
   *
   * Entscheidet ueber den Factur-X-Block **und** ueber sein
   * `pdfaExtension`-Schema. Beide beschreiben einen Anhang; ohne Anhang waeren
   * sie eine Zusicherung ueber eine Datei, die es nicht gibt — `fx:DocumentFileName`
   * zeigte auf `factur-x.xml`, und im Dokument steckt keine. Ein Empfangssystem
   * duerfte daraufhin nach XML suchen, das nie kommt.
   */
  embeddedXml: boolean;
};

/**
 * XMP-Paket mit PDF/A-Kennzeichnung und ZUGFeRD-Extension-Schema.
 *
 * Das Extension-Schema ist kein Beiwerk: PDF/A verlangt, dass jeder fremde
 * Namensraum (hier `urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#`)
 * im `pdfaExtension`-Block mit allen Properties beschrieben wird.
 */
function buildXmp(input: XmpInput): string {
  const iso = input.date.toISOString().replace(/\.\d{3}Z$/, "Z");

  /**
   * Maskierung fuer XMP-Textwerte.
   *
   * `"` und `'` sind mit dabei, obwohl hier heute nur Elementinhalte entstehen:
   * Die Funktion soll auch dann noch stimmen, wenn jemand spaeter einen dieser
   * Werte in ein Attribut schreibt.
   *
   * **Wichtig ist die Reihenfolge zur Kodierung.** Bis zum Review am 03.08.2026
   * wurde das XMP als JS-String an pdf-lib gegeben, und das schreibt Strings
   * byteweise (`charCode & 0xFF`). Damit wurde die Maskierung wirkungslos: Ein
   * `ļ` (U+013C) passierte sie unbeschadet und landete als Byte 0x3C — also als
   * `<` — in der Datei. Ueber diesen Weg liess sich beliebiges XML in die
   * Metadaten schreiben. Deshalb wird das Paket jetzt in `setXmpMetadata`
   * ausdruecklich als UTF-8 kodiert; nur so bleibt das Zeichen, das hier
   * geprueft wird, auch das Zeichen, das in der Datei steht.
   */
  const escape = (value: string) =>
    stripInvalidXmlChars(value)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&apos;");

  return `<?xpacket begin="﻿" id="W5M0MpCehiHzreSzNTczkc9d"?>
<x:xmpmeta xmlns:x="adobe:ns:meta/">
  <rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#">

    <rdf:Description rdf:about="" xmlns:dc="http://purl.org/dc/elements/1.1/">
      <dc:title><rdf:Alt><rdf:li xml:lang="x-default">${escape(input.title)}</rdf:li></rdf:Alt></dc:title>
      <dc:creator><rdf:Seq><rdf:li>${escape(input.author)}</rdf:li></rdf:Seq></dc:creator>
      <dc:description><rdf:Alt><rdf:li xml:lang="x-default">${escape(input.subject)}</rdf:li></rdf:Alt></dc:description>
    </rdf:Description>

    <rdf:Description rdf:about="" xmlns:xmp="http://ns.adobe.com/xap/1.0/">
      <xmp:CreatorTool>${escape(input.creator)}</xmp:CreatorTool>
      <xmp:CreateDate>${iso}</xmp:CreateDate>
      <xmp:ModifyDate>${iso}</xmp:ModifyDate>
    </rdf:Description>

    <rdf:Description rdf:about="" xmlns:pdf="http://ns.adobe.com/pdf/1.3/">
      <pdf:Producer>${escape(input.creator)}</pdf:Producer>
    </rdf:Description>

    <rdf:Description rdf:about="" xmlns:pdfaid="http://www.aiim.org/pdfa/ns/id/">
      <pdfaid:part>3</pdfaid:part>
      <pdfaid:conformance>B</pdfaid:conformance>
    </rdf:Description>

${
    // Nur mit Anhang. Ohne ihn entfaellt der Factur-X-Block **und** sein
    // Extension-Schema — beide beschreiben eine eingebettete Datei, und ein
    // Schema ohne die Sache, die es beschreibt, waere eine falsche Zusicherung
    // (Spec 13). Was dann bleibt, ist ein PDF/A-3b mit ausschliesslich
    // standardisierten Namensraeumen; die PDF/A-Regel fuer eingebettete Dateien
    // greift mangels solcher gar nicht.
    !input.embeddedXml
      ? ""
      : `    <rdf:Description rdf:about="" xmlns:fx="urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#">
      <fx:DocumentType>INVOICE</fx:DocumentType>
      <fx:DocumentFileName>${ZUGFERD_ATTACHMENT_NAME}</fx:DocumentFileName>
      <fx:Version>${ZUGFERD_VERSION}</fx:Version>
      <fx:ConformanceLevel>${ZUGFERD_CONFORMANCE_LEVEL}</fx:ConformanceLevel>
    </rdf:Description>

    <!-- PDF/A laesst fremde Namensraeume nur mit dieser Beschreibung zu. -->
    <rdf:Description rdf:about=""
        xmlns:pdfaExtension="http://www.aiim.org/pdfa/ns/extension/"
        xmlns:pdfaSchema="http://www.aiim.org/pdfa/ns/schema#"
        xmlns:pdfaProperty="http://www.aiim.org/pdfa/ns/property#">
      <pdfaExtension:schemas>
        <rdf:Bag>
          <rdf:li rdf:parseType="Resource">
            <pdfaSchema:schema>Factur-X PDFA Extension Schema</pdfaSchema:schema>
            <pdfaSchema:namespaceURI>urn:factur-x:pdfa:CrossIndustryDocument:invoice:1p0#</pdfaSchema:namespaceURI>
            <pdfaSchema:prefix>fx</pdfaSchema:prefix>
            <pdfaSchema:property>
              <rdf:Seq>
                <rdf:li rdf:parseType="Resource">
                  <pdfaProperty:name>DocumentFileName</pdfaProperty:name>
                  <pdfaProperty:valueType>Text</pdfaProperty:valueType>
                  <pdfaProperty:category>external</pdfaProperty:category>
                  <pdfaProperty:description>Name of the embedded XML invoice file</pdfaProperty:description>
                </rdf:li>
                <rdf:li rdf:parseType="Resource">
                  <pdfaProperty:name>DocumentType</pdfaProperty:name>
                  <pdfaProperty:valueType>Text</pdfaProperty:valueType>
                  <pdfaProperty:category>external</pdfaProperty:category>
                  <pdfaProperty:description>INVOICE</pdfaProperty:description>
                </rdf:li>
                <rdf:li rdf:parseType="Resource">
                  <pdfaProperty:name>Version</pdfaProperty:name>
                  <pdfaProperty:valueType>Text</pdfaProperty:valueType>
                  <pdfaProperty:category>external</pdfaProperty:category>
                  <pdfaProperty:description>The actual version of the standard applying to the embedded XML</pdfaProperty:description>
                </rdf:li>
                <rdf:li rdf:parseType="Resource">
                  <pdfaProperty:name>ConformanceLevel</pdfaProperty:name>
                  <pdfaProperty:valueType>Text</pdfaProperty:valueType>
                  <pdfaProperty:category>external</pdfaProperty:category>
                  <pdfaProperty:description>The conformance level of the embedded XML</pdfaProperty:description>
                </rdf:li>
              </rdf:Seq>
            </pdfaSchema:property>
          </rdf:li>
        </rdf:Bag>
      </pdfaExtension:schemas>
    </rdf:Description>
`
  }
  </rdf:RDF>
</x:xmpmeta>
<?xpacket end="w"?>`;
}

/** Haengt das XMP-Paket als `/Metadata` an den Katalog. */
export function setXmpMetadata(pdf: PDFDocument, input: XmpInput): void {
  // **Als Bytes, nicht als String.** pdf-lib kodiert String-Inhalte byteweise
  // ueber `charCode & 0xFF` — also faktisch Latin-1. Ein XMP-Paket muss aber
  // UTF-8 sein (XMP-Spezifikation, Teil 1). Vor dem Review am 03.08.2026 hatte
  // das drei Folgen, von denen veraPDF keine gemeldet hat:
  //
  //   - "Müller" stand als "M?ller" in den Metadaten (0xFC ist kein UTF-8),
  //   - ein Gedankenstrich (U+2014) wurde zu Byte 0x14, einem Steuerzeichen,
  //     womit das Paket kein wohlgeformtes XML mehr war,
  //   - und die Maskierung in `buildXmp` liess sich umgehen (siehe dort).
  //
  // `Length` ist damit auch wieder richtig: vorher stand dort die Laenge in
  // UTF-16-Einheiten, die nur deshalb zur Byte-Zahl passte, weil die Kodierung
  // jedes Zeichen auf ein Byte zusammenfaltete.
  const bytes = new TextEncoder().encode(buildXmp(input));

  const stream = pdf.context.stream(bytes, {
    Type: "Metadata",
    Subtype: "XML",
    // XMP muss unkomprimiert sein, damit es ohne PDF-Parser lesbar bleibt.
    Length: bytes.length,
  });

  pdf.catalog.set(PDFName.of("Metadata"), pdf.context.register(stream));
}

/** Trailer-ID setzen — in PDF/A Pflicht, von pdf-lib nicht automatisch gesetzt. */
export function setTrailerId(pdf: PDFDocument, seed: string): void {
  const id = PDFHexString.of(contentId(seed));
  pdf.context.trailerInfo.ID = pdf.context.obj([id, id]);
}

/**
 * Setzt `/AFRelationship` auf allen eingebetteten Dateien und spiegelt sie ins
 * `/AF`-Array des Katalogs.
 *
 * pdf-lib legt `EmbeddedFiles` im Name-Tree ab, kennt `/AF` aber nicht — und
 * fuer PDF/A-3 ist beides Pflicht: Ohne `/AF` findet ein konformer Reader die
 * Zuordnung "diese Datei gehoert zu diesem Dokument" nicht.
 *
 * `Alternative` ist die richtige Beziehung fuer ZUGFeRD: Das XML ist eine
 * gleichwertige Darstellung desselben Belegs, kein Anhang und keine Quelle.
 */
export function linkEmbeddedFiles(pdf: PDFDocument): number {
  const refs = pdf.context
    .enumerateIndirectObjects()
    .filter(
      ([, object]) =>
        object instanceof PDFDict &&
        object.get(PDFName.of("Type")) === PDFName.of("Filespec"),
    )
    .map(([ref]) => ref);

  if (refs.length === 0) return 0;

  for (const ref of refs) {
    const filespec = pdf.context.lookup(ref, PDFDict);
    filespec.set(PDFName.of("AFRelationship"), PDFName.of("Alternative"));
  }

  pdf.catalog.set(PDFName.of("AF"), pdf.context.obj(refs));
  return refs.length;
}

/** Liest das eingebettete XML wieder aus — fuer die Verifikation. */
export async function extractEmbeddedXml(
  pdfBytes: Uint8Array,
  fileName: string,
): Promise<string | null> {
  const pdf = await PDFDocument.load(pdfBytes);

  for (const [, object] of pdf.context.enumerateIndirectObjects()) {
    if (!(object instanceof PDFDict)) continue;
    if (object.get(PDFName.of("Type")) !== PDFName.of("Filespec")) continue;

    // /F traegt den Dateinamen. /UF waere die Unicode-Variante — fuer
    // "factur-x.xml" identisch.
    const name = object.get(PDFName.of("F"));
    if (!name?.toString().includes(fileName)) continue;

    const ef = object.lookupMaybe(PDFName.of("EF"), PDFDict);
    if (!ef) continue;

    // `lookupMaybe` kennt keine Ueberladung fuer PDFRawStream — deshalb
    // aufloesen und selbst pruefen, statt den Typ zu erzwingen.
    const stream = ef.lookup(PDFName.of("F"));
    if (!(stream instanceof PDFRawStream)) continue;

    return new TextDecoder().decode(decodePDFRawStream(stream).decode());
  }

  return null;
}
