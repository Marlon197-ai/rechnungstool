import {
  assertLineCount,
  decimalField,
  documentType,
  finish,
  isoDateField,
  requireEur,
  run,
  SCALE,
  servicePeriodOf,
  sumAmounts,
  AdapterError,
  type AdapterNotice,
  type AdapterResult,
} from "@/lib/incoming/adapters/common";
import type { XmlSyntax } from "@/lib/incoming/xml/detect";
import {
  attr,
  child,
  children,
  ownText,
  text,
  type XmlNode,
} from "@/lib/incoming/xml/parse";

/**
 * Adapter OASIS UBL 2.1 → `IncomingInvoice` (XRechnung UBL, Invoice und
 * CreditNote).
 *
 * Pfade nach `references/format-research.md` §7, die Elementnamen gegen die
 * UBL-2.1-XSDs der KoSIT-Konfiguration geprueft. Zwei Unterschiede zu CII, die
 * hier Code werden:
 *
 *  - Die Gutschrift ist ein **eigener Wurzeltyp** mit eigenen Elementnamen
 *    (`CreditNoteLine`, `CreditedQuantity`, `CreditNoteTypeCode`). Ihre Betraege
 *    bleiben, wie sie sind — eine Gutschrift wird nicht umgedreht (Spec 18).
 *  - BT-110 steht nicht in `LegalMonetaryTotal`, sondern in `cac:TaxTotal`; es
 *    kann zwei davon geben (Rechnungs- und Buchungswaehrung, BT-111).
 */
export function adaptUbl(
  parsed: XmlNode,
  syntax: Extract<XmlSyntax, "ubl-invoice" | "ubl-creditnote">,
): AdapterResult {
  return run(() => {
    const isCreditNote = syntax === "ubl-creditnote";
    const root = child(parsed, isCreditNote ? "CreditNote" : "Invoice");
    if (!root) {
      throw new AdapterError(
        "missing_root",
        `Das Dokument hat kein ${isCreditNote ? "CreditNote" : "Invoice"}-Element.`,
      );
    }

    const notices: AdapterNotice[] = [];
    const lines = children(root, isCreditNote ? "CreditNoteLine" : "InvoiceLine");
    assertLineCount(lines.length);

    const currency = requireEur(text(root, "DocumentCurrencyCode"));

    const period = child(root, "InvoicePeriod");
    const service = servicePeriodOf(
      isoDateField(text(child(root, "Delivery"), "ActualDeliveryDate"), "Leistungsdatum (BT-72)"),
      isoDateField(text(period, "StartDate"), "Leistungszeitraum Beginn (BT-73)"),
      isoDateField(text(period, "EndDate"), "Leistungszeitraum Ende (BT-74)"),
      notices,
    );

    const seller = child(child(root, "AccountingSupplierParty"), "Party");
    const buyer = child(child(root, "AccountingCustomerParty"), "Party");
    const sellerAddress = child(seller, "PostalAddress");
    const buyerAddress = child(buyer, "PostalAddress");
    const totals = child(root, "LegalMonetaryTotal");
    const taxTotal = taxTotalOf(root, currency);

    return finish(
      {
        source: "xrechnung_ubl",
        documentType: documentType(text(root, isCreditNote ? "CreditNoteTypeCode" : "InvoiceTypeCode")),
        currency,
        externalNumber: text(root, "ID"),
        issueDate: isoDateField(text(root, "IssueDate"), "Rechnungsdatum (BT-2)"),
        serviceDate: service.serviceDate,
        servicePeriod: service.servicePeriod,
        buyerReference: text(root, "BuyerReference"),
        purchaseOrderReference: text(child(root, "OrderReference"), "ID"),
        supplier: {
          // BT-27 ist der Name im Rechtsverkehr; BT-28 (Handelsname) nur, wenn er fehlt.
          name: partyName(seller) ?? "",
          addressLine1: text(sellerAddress, "StreetName"),
          addressLine2: text(sellerAddress, "AdditionalStreetName"),
          postalCode: text(sellerAddress, "PostalZone"),
          city: text(sellerAddress, "CityName"),
          countryCode: text(child(sellerAddress, "Country"), "IdentificationCode"),
          vatId: taxSchemeId(seller, "vat"),
          taxNumber: taxSchemeId(seller, "other"),
          iban: payeeIban(root),
        },
        buyer: {
          name: partyName(buyer),
          addressLine1: text(buyerAddress, "StreetName"),
          addressLine2: text(buyerAddress, "AdditionalStreetName"),
          postalCode: text(buyerAddress, "PostalZone"),
          city: text(buyerAddress, "CityName"),
          countryCode: text(child(buyerAddress, "Country"), "IdentificationCode"),
          vatId: taxSchemeId(buyer, "vat"),
        },
        lines: lines.map((line, index) => lineOf(line, index, isCreditNote)),
        taxBreakdown: children(taxTotal, "TaxSubtotal").map((subtotal, index) => {
          const category = child(subtotal, "TaxCategory");
          return {
            category: text(category, "ID"),
            rate: decimalField(text(category, "Percent"), `Steuersatz Gruppe ${index + 1} (BT-119)`, SCALE.rate),
            basisAmount: decimalField(text(subtotal, "TaxableAmount"), `Basisbetrag Gruppe ${index + 1} (BT-116)`, SCALE.amount),
            taxAmount: decimalField(text(subtotal, "TaxAmount"), `Steuerbetrag Gruppe ${index + 1} (BT-117)`, SCALE.amount),
            exemptionReason: text(category, "TaxExemptionReason"),
          };
        }),
        documentAllowanceCharges: children(root, "AllowanceCharge").map((entry, index) =>
          allowanceChargeOf(entry, `Nachlass/Zuschlag ${index + 1} (BG-20/21)`),
        ),
        documentTotals: {
          lineTotal: amountOf(totals, "LineExtensionAmount", "Summe Positionen (BT-106)"),
          allowanceTotal: amountOf(totals, "AllowanceTotalAmount", "Summe Nachlässe (BT-107)"),
          chargeTotal: amountOf(totals, "ChargeTotalAmount", "Summe Zuschläge (BT-108)"),
          taxBasisTotal: amountOf(totals, "TaxExclusiveAmount", "Nettosumme (BT-109)"),
          taxTotal: amountOf(taxTotal, "TaxAmount", "Steuersumme (BT-110)"),
          grandTotal: amountOf(totals, "TaxInclusiveAmount", "Bruttosumme (BT-112)"),
          prepaidAmount: amountOf(totals, "PrepaidAmount", "Vorauszahlung (BT-113)"),
          roundingAmount: amountOf(totals, "PayableRoundingAmount", "Rundungsbetrag (BT-114)"),
          duePayable: amountOf(totals, "PayableAmount", "Zahlbetrag (BT-115)"),
        },
      },
      text(root, "CustomizationID"),
      notices,
    );
  });
}

function lineOf(line: XmlNode, index: number, isCreditNote: boolean) {
  const label = `Position ${index + 1}`;
  const quantity = child(line, isCreditNote ? "CreditedQuantity" : "InvoicedQuantity");
  const item = child(line, "Item");
  const tax = child(item, "ClassifiedTaxCategory");
  const price = child(line, "Price");

  const allowances: string[] = [];
  const charges: string[] = [];
  for (const entry of children(line, "AllowanceCharge")) {
    const parsed = allowanceChargeOf(entry, `${label}, Nachlass/Zuschlag`);
    (parsed.kind === "charge" ? charges : allowances).push(parsed.amount);
  }

  return {
    position: index + 1,
    articleNumber: text(child(item, "SellersItemIdentification"), "ID"),
    orderLineReference: text(child(line, "OrderLineReference"), "LineID"),
    description: text(item, "Name") ?? "",
    quantity: decimalField(valueOf(line, isCreditNote ? "CreditedQuantity" : "InvoicedQuantity"), `${label}: Menge (BT-129)`, SCALE.quantity),
    unitCode: attr(quantity, "unitCode"),
    unitPrice: decimalField(valueOf(price, "PriceAmount"), `${label}: Einzelpreis (BT-146)`, SCALE.price),
    priceBaseQuantity: decimalField(valueOf(price, "BaseQuantity"), `${label}: Basismenge (BT-149)`, SCALE.quantity),
    allowanceTotal: sumAmounts(allowances),
    chargeTotal: sumAmounts(charges),
    taxRate: decimalField(text(tax, "Percent"), `${label}: Steuersatz (BT-152)`, SCALE.rate),
    taxCategory: text(tax, "ID"),
    lineNet: amountOf(line, "LineExtensionAmount", `${label}: Nettobetrag (BT-131)`),
  };
}

/** `cac:AllowanceCharge` — `cbc:ChargeIndicator` true = Zuschlag, false = Nachlass. */
function allowanceChargeOf(entry: XmlNode, label: string) {
  const indicator = text(entry, "ChargeIndicator");
  if (indicator !== "true" && indicator !== "false") {
    throw new AdapterError("schema_invalid", `${label}: ChargeIndicator fehlt oder ist ungültig.`);
  }

  const amount = amountOf(entry, "Amount", `${label}: Betrag`);
  if (amount === null) {
    throw new AdapterError("invalid_amount", `${label}: Betrag fehlt.`);
  }

  const tax = child(entry, "TaxCategory");
  return {
    kind: indicator === "true" ? ("charge" as const) : ("allowance" as const),
    amount,
    category: text(tax, "ID"),
    rate: decimalField(text(tax, "Percent"), `${label}: Steuersatz`, SCALE.rate),
  };
}

/** Wert eines Elements, das ein Attribut (`currencyID`, `unitCode`) tragen kann. */
function valueOf(node: XmlNode | null, name: string): string | null {
  return ownText(child(node, name)) ?? text(node, name);
}

function amountOf(node: XmlNode | null, name: string, label: string): string | null {
  return decimalField(valueOf(node, name), label, SCALE.amount);
}

/**
 * Das `cac:TaxTotal` in Rechnungswaehrung. Steht BT-111 daneben, traegt nur das
 * massgebliche die Aufschluesselung (`TaxSubtotal`); faellt auch das aus,
 * entscheidet die Waehrung am Betrag.
 */
function taxTotalOf(root: XmlNode, currency: string): XmlNode | null {
  const totals = children(root, "TaxTotal");
  return (
    totals.find((total) => children(total, "TaxSubtotal").length > 0) ??
    totals.find((total) => attr(child(total, "TaxAmount"), "currencyID") === currency) ??
    totals[0] ??
    null
  );
}

function partyName(party: XmlNode | null): string | null {
  return text(child(party, "PartyLegalEntity"), "RegistrationName") ?? text(child(party, "PartyName"), "Name");
}

/**
 * BT-31/BT-48 (`TaxScheme/ID = VAT`) bzw. BT-32 (jedes andere Schema). Der
 * Vergleich ist wie in der EN-16931-Schematron unabhaengig von Gross/Klein.
 */
function taxSchemeId(party: XmlNode | null, kind: "vat" | "other"): string | null {
  for (const scheme of children(party, "PartyTaxScheme")) {
    const schemeId = text(child(scheme, "TaxScheme"), "ID")?.toUpperCase() ?? null;
    const isVat = schemeId === "VAT";
    if ((kind === "vat") === isVat) {
      const id = text(scheme, "CompanyID");
      if (id) return id;
    }
  }
  return null;
}

/** BT-84: die erste Kontokennung unter den Zahlungsmitteln. */
function payeeIban(root: XmlNode): string | null {
  for (const means of children(root, "PaymentMeans")) {
    const id = text(child(means, "PayeeFinancialAccount"), "ID");
    if (id) return id;
  }
  return null;
}
