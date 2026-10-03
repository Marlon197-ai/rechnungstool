import {
  assertLineCount,
  decimalField,
  documentType,
  finish,
  format102Field,
  requireEur,
  run,
  SCALE,
  servicePeriodOf,
  sumAmounts,
  AdapterError,
  type AdapterNotice,
  type AdapterResult,
} from "@/lib/incoming/adapters/common";
import {
  attr,
  child,
  children,
  descend,
  ownText,
  text,
  type XmlNode,
} from "@/lib/incoming/xml/parse";

/**
 * Adapter UN/CEFACT CII → `IncomingInvoice` (XRechnung CII und das eingebettete
 * XML einer ZUGFeRD-/Factur-X-PDF).
 *
 * Die Pfade folgen `references/format-research.md` §5 und sind gegen die
 * lokal vorliegenden CII-XSDs bzw. die EN-16931-Schematron der
 * KoSIT-Konfiguration (`tools/bin/kosit/config/`) geprueft. Der Parser hat die
 * Namespace-Praefixe entfernt (`removeNSPrefix`) — welcher Namensraum gilt,
 * hat `detectXmlSyntax` vorher am Wurzelelement entschieden.
 */
export function adaptCii(
  parsed: XmlNode,
  source: "xrechnung_cii" | "zugferd",
): AdapterResult {
  return run(() => {
    const root = child(parsed, "CrossIndustryInvoice");
    if (!root) {
      throw new AdapterError("missing_root", "Das Dokument hat kein CrossIndustryInvoice-Element.");
    }

    const notices: AdapterNotice[] = [];
    const profileId = text(
      descend(root, "ExchangedDocumentContext", "GuidelineSpecifiedDocumentContextParameter"),
      "ID",
    );

    const document = child(root, "ExchangedDocument");
    const transaction = child(root, "SupplyChainTradeTransaction");
    const agreement = child(transaction, "ApplicableHeaderTradeAgreement");
    const delivery = child(transaction, "ApplicableHeaderTradeDelivery");
    const settlement = child(transaction, "ApplicableHeaderTradeSettlement");

    const items = children(transaction, "IncludedSupplyChainTradeLineItem");
    assertLineCount(items.length);

    const currency = requireEur(text(settlement, "InvoiceCurrencyCode"));

    // Profile ohne Positionsdaten (MINIMUM, BASIC WL) werden nicht per URN-Liste,
    // sondern am Dokument erkannt — format-research §7.1.
    if (source === "zugferd" && items.length === 0) {
      notices.push({ code: "zugferd_profile_without_lines", severity: "warning" });
    }

    const serviceDate = dateOf(
      descend(delivery, "ActualDeliverySupplyChainEvent", "OccurrenceDateTime"),
      "Leistungsdatum (BT-72)",
    );
    const period = child(settlement, "BillingSpecifiedPeriod");
    const service = servicePeriodOf(
      serviceDate,
      dateOf(child(period, "StartDateTime"), "Leistungszeitraum Beginn (BT-73)"),
      dateOf(child(period, "EndDateTime"), "Leistungszeitraum Ende (BT-74)"),
      notices,
    );

    const seller = child(agreement, "SellerTradeParty");
    const buyer = child(agreement, "BuyerTradeParty");
    const sellerAddress = child(seller, "PostalTradeAddress");
    const buyerAddress = child(buyer, "PostalTradeAddress");
    const summation = child(settlement, "SpecifiedTradeSettlementHeaderMonetarySummation");

    return finish(
      {
        source,
        documentType: documentType(text(document, "TypeCode")),
        currency,
        externalNumber: text(document, "ID"),
        issueDate: dateOf(child(document, "IssueDateTime"), "Rechnungsdatum (BT-2)"),
        serviceDate: service.serviceDate,
        servicePeriod: service.servicePeriod,
        buyerReference: text(agreement, "BuyerReference"),
        purchaseOrderReference: text(child(agreement, "BuyerOrderReferencedDocument"), "IssuerAssignedID"),
        supplier: {
          name: text(seller, "Name") ?? "",
          addressLine1: text(sellerAddress, "LineOne"),
          addressLine2: text(sellerAddress, "LineTwo"),
          postalCode: text(sellerAddress, "PostcodeCode"),
          city: text(sellerAddress, "CityName"),
          countryCode: text(sellerAddress, "CountryID"),
          vatId: taxRegistration(seller, "VA"),
          taxNumber: taxRegistration(seller, "FC"),
          iban: payeeIban(settlement),
        },
        buyer: {
          name: text(buyer, "Name"),
          addressLine1: text(buyerAddress, "LineOne"),
          addressLine2: text(buyerAddress, "LineTwo"),
          postalCode: text(buyerAddress, "PostcodeCode"),
          city: text(buyerAddress, "CityName"),
          countryCode: text(buyerAddress, "CountryID"),
          vatId: taxRegistration(buyer, "VA"),
        },
        lines: items.map((item, index) => lineOf(item, index)),
        taxBreakdown: children(settlement, "ApplicableTradeTax").map((tax, index) => ({
          category: text(tax, "CategoryCode"),
          rate: decimalField(text(tax, "RateApplicablePercent"), `Steuersatz Gruppe ${index + 1} (BT-119)`, SCALE.rate),
          basisAmount: decimalField(text(tax, "BasisAmount"), `Basisbetrag Gruppe ${index + 1} (BT-116)`, SCALE.amount),
          taxAmount: decimalField(text(tax, "CalculatedAmount"), `Steuerbetrag Gruppe ${index + 1} (BT-117)`, SCALE.amount),
          exemptionReason: text(tax, "ExemptionReason"),
        })),
        documentAllowanceCharges: children(settlement, "SpecifiedTradeAllowanceCharge").map(
          (entry, index) => allowanceChargeOf(entry, `Nachlass/Zuschlag ${index + 1} (BG-20/21)`),
        ),
        documentTotals: {
          lineTotal: amountOf(summation, "LineTotalAmount", "Summe Positionen (BT-106)"),
          allowanceTotal: amountOf(summation, "AllowanceTotalAmount", "Summe Nachlässe (BT-107)"),
          chargeTotal: amountOf(summation, "ChargeTotalAmount", "Summe Zuschläge (BT-108)"),
          taxBasisTotal: amountOf(summation, "TaxBasisTotalAmount", "Nettosumme (BT-109)"),
          taxTotal: decimalField(taxTotalIn(summation, currency), "Steuersumme (BT-110)", SCALE.amount),
          grandTotal: amountOf(summation, "GrandTotalAmount", "Bruttosumme (BT-112)"),
          prepaidAmount: amountOf(summation, "TotalPrepaidAmount", "Vorauszahlung (BT-113)"),
          roundingAmount: amountOf(summation, "RoundingAmount", "Rundungsbetrag (BT-114)"),
          duePayable: amountOf(summation, "DuePayableAmount", "Zahlbetrag (BT-115)"),
        },
      },
      profileId,
      notices,
    );
  });
}

/** Eine Position (BG-25). `position` vergibt der Adapter fortlaufend — BT-126 ist frei waehlbarer Text. */
function lineOf(item: XmlNode, index: number) {
  const label = `Position ${index + 1}`;
  const agreement = child(item, "SpecifiedLineTradeAgreement");
  const netPrice = child(agreement, "NetPriceProductTradePrice");
  const billed = child(child(item, "SpecifiedLineTradeDelivery"), "BilledQuantity");
  const settlement = child(item, "SpecifiedLineTradeSettlement");
  const tax = child(settlement, "ApplicableTradeTax");

  const allowances: string[] = [];
  const charges: string[] = [];
  for (const entry of children(settlement, "SpecifiedTradeAllowanceCharge")) {
    const parsed = allowanceChargeOf(entry, `${label}, Nachlass/Zuschlag`);
    (parsed.kind === "charge" ? charges : allowances).push(parsed.amount);
  }

  return {
    position: index + 1,
    articleNumber: text(child(item, "SpecifiedTradeProduct"), "SellerAssignedID"),
    orderLineReference: text(child(agreement, "BuyerOrderReferencedDocument"), "LineID"),
    description: text(child(item, "SpecifiedTradeProduct"), "Name") ?? "",
    quantity: decimalField(ownText(billed), `${label}: Menge (BT-129)`, SCALE.quantity),
    unitCode: attr(billed, "unitCode"),
    unitPrice: decimalField(text(netPrice, "ChargeAmount"), `${label}: Einzelpreis (BT-146)`, SCALE.price),
    priceBaseQuantity: decimalField(text(netPrice, "BasisQuantity"), `${label}: Basismenge (BT-149)`, SCALE.quantity),
    allowanceTotal: sumAmounts(allowances),
    chargeTotal: sumAmounts(charges),
    taxRate: decimalField(text(tax, "RateApplicablePercent"), `${label}: Steuersatz (BT-152)`, SCALE.rate),
    taxCategory: text(tax, "CategoryCode"),
    lineNet: amountOf(
      child(settlement, "SpecifiedTradeSettlementLineMonetarySummation"),
      "LineTotalAmount",
      `${label}: Nettobetrag (BT-131)`,
    ),
  };
}

/** BG-20/21 bzw. BG-27/28: `ChargeIndicator/Indicator` entscheidet Nachlass (false) oder Zuschlag (true). */
function allowanceChargeOf(entry: XmlNode, label: string) {
  const indicator = text(child(entry, "ChargeIndicator"), "Indicator");
  if (indicator !== "true" && indicator !== "false") {
    throw new AdapterError("schema_invalid", `${label}: ChargeIndicator fehlt oder ist ungültig.`);
  }

  const amount = decimalField(text(entry, "ActualAmount"), `${label}: Betrag`, SCALE.amount);
  if (amount === null) {
    throw new AdapterError("invalid_amount", `${label}: Betrag fehlt.`);
  }

  const tax = child(entry, "CategoryTradeTax");
  return {
    kind: indicator === "true" ? ("charge" as const) : ("allowance" as const),
    amount,
    category: text(tax, "CategoryCode"),
    rate: decimalField(text(tax, "RateApplicablePercent"), `${label}: Steuersatz`, SCALE.rate),
  };
}

function amountOf(node: XmlNode | null, name: string, label: string): string | null {
  return decimalField(text(node, name), label, SCALE.amount);
}

/** `xxxDateTime/udt:DateTimeString[@format]`. */
function dateOf(node: XmlNode | null, label: string): string | null {
  const value = child(node, "DateTimeString");
  return format102Field(ownText(value) ?? text(node, "DateTimeString"), attr(value, "format"), label);
}

/**
 * BT-110 kann zweimal stehen — einmal in Rechnungs-, einmal in Buchungswaehrung
 * (BT-111). Massgeblich ist der Wert in der Rechnungswaehrung.
 */
function taxTotalIn(summation: XmlNode | null, currency: string): string | null {
  const entries = children(summation, "TaxTotalAmount");
  if (entries.length === 0) return text(summation, "TaxTotalAmount");

  const match = entries.find((entry) => attr(entry, "currencyID") === currency) ?? entries[0];
  return ownText(match);
}

/** BT-31 (`schemeID="VA"`) bzw. BT-32 (`schemeID="FC"`) — so schreibt sie auch der eigene Generator. */
function taxRegistration(party: XmlNode | null, scheme: "VA" | "FC"): string | null {
  for (const registration of children(party, "SpecifiedTaxRegistration")) {
    const id = child(registration, "ID");
    if (attr(id, "schemeID") === scheme) return ownText(id);
  }
  return null;
}

/** BT-84: die erste IBAN unter den Zahlungsmitteln. */
function payeeIban(settlement: XmlNode | null): string | null {
  for (const means of children(settlement, "SpecifiedTradeSettlementPaymentMeans")) {
    const iban = text(child(means, "PayeePartyCreditorFinancialAccount"), "IBANID");
    if (iban) return iban;
  }
  return null;
}
