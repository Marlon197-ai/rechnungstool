import { create } from "xmlbuilder2";
import type { XMLBuilder } from "xmlbuilder2/lib/interfaces";

import {
  DEFAULT_PAYMENT_TERMS,
  PAYMENT_MEANS_UNDEFINED,
  PROFILE_CONFIG,
} from "@/lib/invoice/generate/profiles";
import {
  MissingProfileFieldError,
  UnsupportedCharacterError,
  type GenerationInput,
} from "@/lib/invoice/generate/types";
import { collectInvalidCharacters, type NamedText } from "@/lib/invoice/generate/text";

/**
 * CII-Serialisierer mit Profil-Flag (guidelines 006a).
 *
 * **Ein** Serialisierer fuer beide Ausgabeformate. ZUGFeRD (EN 16931/COMFORT)
 * und XRechnung 3.0 unterscheiden sich nur in
 *   - dem Guideline-URN (BT-24) und
 *   - wenigen Zusatzpflichten der XRechnung (BT-10 Leitweg-ID, BG-6
 *     Verkaeufer-Kontakt, BG-16 Zahlungsinstruktion),
 * nicht in den fachlichen Werten. Genau das prueft der Profil-Diff in der
 * Verifikation.
 *
 * ## Der Serialisierer mappt, er rechnet nicht
 *
 * Jeder Betrag kommt fertig aus `InvoiceTotals` (Spec 05). Hier steht keine
 * einzige Rechenoperation auf Geld — auch keine Addition zur Kontrolle. Waere
 * eine da, gaebe es zwei Wahrheiten.
 *
 * ## Elementreihenfolge
 *
 * Das CII-XSD ist eine `xsd:sequence`: Die Reihenfolge der Kindelemente ist
 * verbindlich, eine Abweichung ist ein struktureller Fehler (und kein
 * Schematron-Hinweis, den man diskutieren koennte). Die hier verwendete
 * Reihenfolge ist aus dem XSD der KoSIT-Konfiguration abgelesen
 * (`resources/cii/16b/xsd/`), nicht aus dem Gedaechtnis.
 */

const NS = {
  rsm: "urn:un:unece:uncefact:data:standard:CrossIndustryInvoice:100",
  ram: "urn:un:unece:uncefact:data:standard:ReusableAggregateBusinessInformationEntity:100",
  udt: "urn:un:unece:uncefact:data:standard:UnqualifiedDataType:100",
  qdt: "urn:un:unece:uncefact:data:standard:QualifiedDataType:100",
} as const;

/** `2026-07-26` -> `20260726` (udt:DateTimeString @format="102"). */
function toDateString(iso: string): string {
  return iso.replaceAll("-", "");
}

function dateElement(parent: XMLBuilder, name: string, iso: string): void {
  parent
    .ele(NS.ram, name)
    .ele(NS.udt, "DateTimeString")
    .att("format", "102")
    .txt(toDateString(iso));
}

/** Setzt ein Element nur, wenn ein Wert da ist — leere Tags sind in CII Fehler. */
function optional(parent: XMLBuilder, name: string, value: string | null): void {
  const trimmed = value?.trim();
  if (trimmed) parent.ele(NS.ram, name).txt(trimmed);
}

/**
 * Pflichtangaben des gewaehlten Profils pruefen — **vor** dem Serialisieren.
 *
 * Spec 06, AK: klarer Fehler statt stumm unvollstaendigem XML. Der Aufrufer
 * bekommt die Liste der fehlenden Felder, nicht nur ein "ungueltig".
 */
export function assertProfileRequirements(input: GenerationInput): void {
  const config = PROFILE_CONFIG[input.profile];
  const { draft } = input;
  const missing: string[] = [];

  // Verkaeufer — EN 16931 selbst, unabhaengig vom Profil.
  if (!draft.seller.legalName?.trim()) missing.push("BT-27 Name des Verkäufers");
  if (!draft.seller.addressLine1?.trim()) missing.push("BT-35 Anschrift des Verkäufers");
  if (!draft.seller.postalCode?.trim()) missing.push("BT-38 Postleitzahl des Verkäufers");
  if (!draft.seller.city?.trim()) missing.push("BT-37 Ort des Verkäufers");
  if (!draft.seller.countryCode?.trim()) missing.push("BT-40 Ländercode des Verkäufers");
  if (!draft.seller.vatId?.trim() && !draft.seller.taxNumber?.trim()) {
    missing.push("BT-31/BT-32 USt-IdNr. oder Steuernummer des Verkäufers");
  }

  // Kaeufer
  if (!draft.buyer.name?.trim()) missing.push("BT-44 Name des Erwerbers");
  if (!draft.buyer.city?.trim()) missing.push("BT-52 Ort des Erwerbers");
  if (!draft.buyer.postalCode?.trim()) missing.push("BT-53 Postleitzahl des Erwerbers");
  if (!draft.buyer.countryCode?.trim()) missing.push("BT-55 Ländercode des Erwerbers");

  if (!input.invoiceNumber?.trim()) missing.push("BT-1 Rechnungsnummer");

  // Profilabhaengige Zusatzpflichten
  if (config.requiresBuyerReference && !draft.buyerReference?.trim()) {
    missing.push(
      "BT-10 Leitweg-ID / Käuferreferenz (bei XRechnung Pflicht, BR-DE-15 — an Firmen genügt z. B. die Bestellnummer)",
    );
  }

  if (config.requiresBuyerElectronicAddress && !draft.buyer.email?.trim()) {
    missing.push("BT-49 E-Mail des Rechnungsempfängers (bei XRechnung Pflicht, PEPPOL-EN16931-R010)");
  }

  if (config.requiresSellerContact) {
    if (!draft.seller.contactName?.trim()) missing.push("BT-41 Kontaktname (BR-DE-5)");
    if (!draft.seller.contactPhone?.trim()) missing.push("BT-42 Telefon (BR-DE-6)");
    if (!draft.seller.contactEmail?.trim()) missing.push("BT-43 E-Mail (BR-DE-7)");
  }

  // BR-E-10: Kategorie `E` muss einen Befreiungsgrund tragen. Ohne diese
  // Pruefung entstuende ein XML, das der Validator ablehnt — genau das soll
  // Spec 06 verhindern ("klarer Fehler statt stumm unvollstaendiges XML").
  for (const group of input.totals.groups) {
    if (group.taxCategory === "E" && !group.exemptionReason?.trim()) {
      missing.push("BT-120 Befreiungsgrund für die Kategorie E (BR-E-10, § 19 UStG)");
    }
  }

  if (missing.length > 0) {
    throw new MissingProfileFieldError(config.label, missing);
  }

  assertPrintableContent(input);
}

/**
 * Jeder Textwert, der im Dokument landet — mit seinem fachlichen Namen.
 *
 * Die Liste ist bewusst vollstaendig und nicht auf "die wichtigsten" gekuerzt:
 * Ein unzulaessiges Zeichen macht das *ganze* Dokument unlesbar, unabhaengig
 * davon, in welchem Feld es steht. Wer hier ein Feld vergisst, verlagert den
 * Fehler zurueck in den Validatorlauf.
 */
function documentTexts(input: GenerationInput): NamedText[] {
  const { draft } = input;

  const texts: NamedText[] = [
    { field: "BT-1 Rechnungsnummer", value: input.invoiceNumber },
    { field: "BT-10 Leitweg-ID", value: draft.buyerReference },
    { field: "BT-22 Bemerkung", value: draft.notes },
    { field: "BT-27 Name des Verkäufers", value: draft.seller.legalName },
    { field: "BT-35 Anschrift des Verkäufers", value: draft.seller.addressLine1 },
    { field: "BT-36 Adresszusatz des Verkäufers", value: draft.seller.addressLine2 },
    { field: "BT-37 Ort des Verkäufers", value: draft.seller.city },
    { field: "BT-38 Postleitzahl des Verkäufers", value: draft.seller.postalCode },
    { field: "BT-31 USt-IdNr. des Verkäufers", value: draft.seller.vatId },
    { field: "BT-32 Steuernummer des Verkäufers", value: draft.seller.taxNumber },
    { field: "BT-41 Kontaktname", value: draft.seller.contactName },
    { field: "BT-42 Telefon", value: draft.seller.contactPhone },
    { field: "BT-43 E-Mail", value: draft.seller.contactEmail },
    { field: "BT-44 Name des Erwerbers", value: draft.buyer.name },
    { field: "BT-50 Anschrift des Erwerbers", value: draft.buyer.addressLine1 },
    { field: "BT-51 Adresszusatz des Erwerbers", value: draft.buyer.addressLine2 },
    { field: "BT-52 Ort des Erwerbers", value: draft.buyer.city },
    { field: "BT-53 Postleitzahl des Erwerbers", value: draft.buyer.postalCode },
    { field: "BT-48 USt-IdNr. des Erwerbers", value: draft.buyer.vatId },
    { field: "BT-49 E-Mail des Erwerbers", value: draft.buyer.email },
    { field: "BT-25 Nummer der Vorgängerrechnung", value: draft.precedingInvoice?.number ?? null },
  ];

  draft.lines.forEach((line, index) => {
    texts.push({
      field: `Position ${index + 1}, BT-153 Beschreibung`,
      value: line.description,
    });
  });

  for (const group of input.totals.groups) {
    texts.push({
      field: `BT-120 Befreiungsgrund (${group.taxCategory} ${group.taxRate} %)`,
      value: group.exemptionReason,
    });
  }

  return texts;
}

/**
 * Wirft, wenn ein Feldwert ein in XML unzulaessiges Zeichen traegt.
 *
 * Steht neben der Pflichtfeldpruefung und nicht in ihr, weil es eine andere
 * Frage beantwortet: dort "ist etwas da", hier "laesst es sich schreiben".
 */
export function assertPrintableContent(input: GenerationInput): void {
  const problems = collectInvalidCharacters(documentTexts(input));
  if (problems.length > 0) {
    throw new UnsupportedCharacterError(problems);
  }
}

/** Verkaeufer- bzw. Kaeuferpartei (BG-4 / BG-7). Reihenfolge laut TradePartyType. */
function tradeParty(
  parent: XMLBuilder,
  elementName: string,
  party: {
    name: string;
    addressLine1: string | null;
    addressLine2: string | null;
    postalCode: string | null;
    city: string | null;
    countryCode: string;
    email: string | null;
    vatId: string | null;
    taxNumber: string | null;
    contact: { name: string | null; phone: string | null; email: string | null } | null;
  },
): void {
  const node = parent.ele(NS.ram, elementName);

  node.ele(NS.ram, "Name").txt(party.name);

  // BG-6 DefinedTradeContact steht laut XSD VOR PostalTradeAddress.
  if (party.contact && (party.contact.name || party.contact.phone || party.contact.email)) {
    const contact = node.ele(NS.ram, "DefinedTradeContact");
    optional(contact, "PersonName", party.contact.name);
    if (party.contact.phone?.trim()) {
      contact
        .ele(NS.ram, "TelephoneUniversalCommunication")
        .ele(NS.ram, "CompleteNumber")
        .txt(party.contact.phone.trim());
    }
    if (party.contact.email?.trim()) {
      contact
        .ele(NS.ram, "EmailURIUniversalCommunication")
        .ele(NS.ram, "URIID")
        .txt(party.contact.email.trim());
    }
  }

  const address = node.ele(NS.ram, "PostalTradeAddress");
  optional(address, "PostcodeCode", party.postalCode);
  optional(address, "LineOne", party.addressLine1);
  optional(address, "LineTwo", party.addressLine2);
  optional(address, "CityName", party.city);
  address.ele(NS.ram, "CountryID").txt(party.countryCode);

  // BT-34 / BT-49 elektronische Adresse. schemeID "EM" = E-Mail (EAS-Codeliste).
  if (party.email?.trim()) {
    node
      .ele(NS.ram, "URIUniversalCommunication")
      .ele(NS.ram, "URIID")
      .att("schemeID", "EM")
      .txt(party.email.trim());
  }

  // BT-31 USt-IdNr. (schemeID VA) und BT-32 Steuernummer (schemeID FC).
  if (party.vatId?.trim()) {
    node
      .ele(NS.ram, "SpecifiedTaxRegistration")
      .ele(NS.ram, "ID")
      .att("schemeID", "VA")
      .txt(party.vatId.trim());
  }
  if (party.taxNumber?.trim()) {
    node
      .ele(NS.ram, "SpecifiedTaxRegistration")
      .ele(NS.ram, "ID")
      .att("schemeID", "FC")
      .txt(party.taxNumber.trim());
  }
}

/**
 * Erzeugt das CII-XML.
 *
 * Byte-stabil bei gleicher Eingabe: Es gibt keinen Zeitstempel im Dokument
 * (BT-2 ist das fachliche Rechnungsdatum, nicht "jetzt"), keine Zufalls-ID und
 * keine Map-Iteration in unbestimmter Reihenfolge — die Steuergruppen kommen
 * bereits sortiert aus der Engine.
 */
export function serializeCii(input: GenerationInput): string {
  assertProfileRequirements(input);

  const { draft, totals, invoiceNumber } = input;
  const config = PROFILE_CONFIG[input.profile];
  const currency = draft.currency;

  const root = create({ version: "1.0", encoding: "UTF-8" })
    .ele(NS.rsm, "CrossIndustryInvoice")
    .att("xmlns:rsm", NS.rsm)
    .att("xmlns:ram", NS.ram)
    .att("xmlns:udt", NS.udt)
    .att("xmlns:qdt", NS.qdt);

  // --- ExchangedDocumentContext (BT-23, BT-24) ------------------------------
  // Laut XSD steht BusinessProcess... VOR GuidelineSpecified...
  const context = root.ele(NS.rsm, "ExchangedDocumentContext");

  if (config.businessProcessId) {
    context
      .ele(NS.ram, "BusinessProcessSpecifiedDocumentContextParameter")
      .ele(NS.ram, "ID")
      .txt(config.businessProcessId); // BT-23
  }

  context
    .ele(NS.ram, "GuidelineSpecifiedDocumentContextParameter")
    .ele(NS.ram, "ID")
    .txt(config.guidelineId); // BT-24

  // --- ExchangedDocument (BT-1, BT-3, BT-2, BT-22) --------------------------
  const document = root.ele(NS.rsm, "ExchangedDocument");
  document.ele(NS.ram, "ID").txt(invoiceNumber);
  document.ele(NS.ram, "TypeCode").txt(String(draft.documentType));
  dateElement(document, "IssueDateTime", draft.issueDate);

  if (draft.notes?.trim()) {
    document.ele(NS.ram, "IncludedNote").ele(NS.ram, "Content").txt(draft.notes.trim());
  }

  const transaction = root.ele(NS.rsm, "SupplyChainTradeTransaction");

  // --- Positionen (BG-25) ---------------------------------------------------
  draft.lines.forEach((line, index) => {
    const item = transaction.ele(NS.ram, "IncludedSupplyChainTradeLineItem");

    item
      .ele(NS.ram, "AssociatedDocumentLineDocument")
      .ele(NS.ram, "LineID")
      .txt(String(index + 1)); // BT-126

    item.ele(NS.ram, "SpecifiedTradeProduct").ele(NS.ram, "Name").txt(line.description); // BT-153

    item
      .ele(NS.ram, "SpecifiedLineTradeAgreement")
      .ele(NS.ram, "NetPriceProductTradePrice")
      .ele(NS.ram, "ChargeAmount")
      .txt(line.unitPrice); // BT-146

    item
      .ele(NS.ram, "SpecifiedLineTradeDelivery")
      .ele(NS.ram, "BilledQuantity")
      .att("unitCode", line.unitCode)
      .txt(line.quantity); // BT-129 / BT-130

    const settlement = item.ele(NS.ram, "SpecifiedLineTradeSettlement");

    const lineTax = settlement.ele(NS.ram, "ApplicableTradeTax");
    lineTax.ele(NS.ram, "TypeCode").txt("VAT");
    lineTax.ele(NS.ram, "CategoryCode").txt(line.taxCategory); // BT-151
    lineTax.ele(NS.ram, "RateApplicablePercent").txt(line.taxRate); // BT-152

    settlement
      .ele(NS.ram, "SpecifiedTradeSettlementLineMonetarySummation")
      .ele(NS.ram, "LineTotalAmount")
      .txt(totals.lineNets[index]); // BT-131
  });

  // --- ApplicableHeaderTradeAgreement (BT-10, BG-4, BG-7) -------------------
  const agreement = transaction.ele(NS.ram, "ApplicableHeaderTradeAgreement");

  // BT-10 steht laut XSD vor den Parteien.
  optional(agreement, "BuyerReference", draft.buyerReference);

  tradeParty(agreement, "SellerTradeParty", {
    name: draft.seller.legalName ?? "",
    addressLine1: draft.seller.addressLine1,
    addressLine2: draft.seller.addressLine2,
    postalCode: draft.seller.postalCode,
    city: draft.seller.city,
    countryCode: draft.seller.countryCode,
    email: draft.seller.contactEmail,
    vatId: draft.seller.vatId,
    taxNumber: draft.seller.taxNumber,
    contact: {
      name: draft.seller.contactName,
      phone: draft.seller.contactPhone,
      email: draft.seller.contactEmail,
    },
  });

  tradeParty(agreement, "BuyerTradeParty", {
    name: draft.buyer.name,
    addressLine1: draft.buyer.addressLine1,
    addressLine2: draft.buyer.addressLine2,
    postalCode: draft.buyer.postalCode,
    city: draft.buyer.city,
    countryCode: draft.buyer.countryCode,
    email: draft.buyer.email,
    vatId: draft.buyer.vatId,
    taxNumber: null,
    contact: null,
  });

  // --- ApplicableHeaderTradeDelivery (BT-72) --------------------------------
  const delivery = transaction.ele(NS.ram, "ApplicableHeaderTradeDelivery");
  if (draft.serviceDate) {
    dateElement(
      delivery.ele(NS.ram, "ActualDeliverySupplyChainEvent"),
      "OccurrenceDateTime",
      draft.serviceDate,
    );
  }

  // --- ApplicableHeaderTradeSettlement (BT-5, BG-16, BG-23, BG-22) ----------
  const settlement = transaction.ele(NS.ram, "ApplicableHeaderTradeSettlement");

  settlement.ele(NS.ram, "InvoiceCurrencyCode").txt(currency); // BT-5

  // BG-16. Fuer XRechnung Pflicht (BR-DE-1), fuer ZUGFeRD nicht — deshalb am
  // Profil-Flag und nicht bedingungslos.
  if (config.requiresPaymentMeans) {
    settlement
      .ele(NS.ram, "SpecifiedTradeSettlementPaymentMeans")
      .ele(NS.ram, "TypeCode")
      .txt(PAYMENT_MEANS_UNDEFINED); // BT-81
  }

  // BG-23 je Steuergruppe. Reihenfolge kommt sortiert aus der Engine.
  for (const group of totals.groups) {
    const tax = settlement.ele(NS.ram, "ApplicableTradeTax");
    tax.ele(NS.ram, "CalculatedAmount").txt(group.taxAmount); // BT-117
    tax.ele(NS.ram, "TypeCode").txt("VAT");
    optional(tax, "ExemptionReason", group.exemptionReason); // BT-120
    tax.ele(NS.ram, "BasisAmount").txt(group.taxableAmount); // BT-116
    tax.ele(NS.ram, "CategoryCode").txt(group.taxCategory); // BT-118
    tax.ele(NS.ram, "RateApplicablePercent").txt(group.taxRate); // BT-119
  }

  // BT-20 Zahlungsbedingungen. Laut XSD nach ApplicableTradeTax und vor der
  // Summenzeile. BR-CO-25 verlangt bei positivem Zahlbetrag BT-9 oder BT-20 —
  // siehe DEFAULT_PAYMENT_TERMS zur Begruendung der Wahl.
  settlement
    .ele(NS.ram, "SpecifiedTradePaymentTerms")
    .ele(NS.ram, "Description")
    .txt(DEFAULT_PAYMENT_TERMS);

  // BG-22. Reihenfolge laut TradeSettlementHeaderMonetarySummationType.
  const summation = settlement.ele(
    NS.ram,
    "SpecifiedTradeSettlementHeaderMonetarySummation",
  );
  summation.ele(NS.ram, "LineTotalAmount").txt(totals.lineTotal); // BT-106
  // BT-108/BT-107 sind im MVP konstant 0 (keine Dokument-Zuschlaege/-Nachlaesse),
  // muessen aber gesetzt sein, weil BR-CO-13 mit ihnen rechnet.
  summation.ele(NS.ram, "ChargeTotalAmount").txt("0.00"); // BT-108
  summation.ele(NS.ram, "AllowanceTotalAmount").txt("0.00"); // BT-107
  summation.ele(NS.ram, "TaxBasisTotalAmount").txt(totals.taxBasisTotal); // BT-109
  summation
    .ele(NS.ram, "TaxTotalAmount")
    .att("currencyID", currency)
    .txt(totals.taxTotal); // BT-110
  summation.ele(NS.ram, "GrandTotalAmount").txt(totals.grandTotal); // BT-112
  summation.ele(NS.ram, "DuePayableAmount").txt(totals.duePayable); // BT-115

  // BG-3 / BT-25 + BT-26 Vorgaengerrechnung. Laut XSD-Sequenz steht
  // InvoiceReferencedDocument **nach** der Summenzeile (HeaderTradeSettlementType:
  // ... SpecifiedTradeSettlementHeaderMonetarySummation, SpecifiedFinancialAdjustment,
  // InvoiceReferencedDocument, ...). Beim Storno traegt das die Zuordnung zum
  // Original (Spec 08); bei einer regulaeren Rechnung ist das Feld null und der
  // Block entfaellt vollstaendig.
  if (draft.precedingInvoice) {
    const preceding = settlement.ele(NS.ram, "InvoiceReferencedDocument");
    preceding.ele(NS.ram, "IssuerAssignedID").txt(draft.precedingInvoice.number); // BT-25

    if (draft.precedingInvoice.issueDate) {
      // BT-26. Anders als BT-2 liegt das Datum hier in einem
      // qdt:FormattedDateTimeType, nicht in udt — deshalb nicht `dateElement`.
      preceding
        .ele(NS.ram, "FormattedIssueDateTime")
        .ele(NS.qdt, "DateTimeString")
        .att("format", "102")
        .txt(toDateString(draft.precedingInvoice.issueDate));
    }
  }

  return root.end({ prettyPrint: true, indent: "  " });
}
