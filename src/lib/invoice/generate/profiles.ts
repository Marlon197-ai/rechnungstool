/**
 * Format- und Guideline-Versionen — **eine** gepflegte Stelle.
 *
 * Spec 06, AK: "Die verwendete Format-/Guideline-Version wird als Konfiguration
 * gepflegt (nicht hart im Code verstreut) und pro Rechnung festgehalten
 * (`spec_version`)." Das adressiert Risiko 3 der Discovery: XRechnung und
 * ZUGFeRD veroeffentlichen jaehrlich neue Fassungen, und eine im Serialisierer
 * verstreute URN findet beim Versionswechsel niemand wieder.
 *
 * Die URNs sind **nicht** aus dem Gedaechtnis, sondern aus der
 * KoSIT-Konfiguration abgelesen, gegen die validiert wird
 * (`references/format-research.md` §3):
 *   scenarios.xml                        -> EN16931 (CII), XRechnung (CII)
 *   XRechnung-CII-validation.xsl, BR-DE-21 -> $XR-CIUS-ID
 */

export const INVOICE_PROFILES = ["zugferd_en16931", "xrechnung_cii"] as const;
export type InvoiceProfile = (typeof INVOICE_PROFILES)[number];

export type ProfileConfig = {
  /** ram:GuidelineSpecifiedDocumentContextParameter/ram:ID (BT-24) */
  guidelineId: string;
  /** Wird pro Rechnung in `invoices.spec_version` festgehalten. */
  specVersion: string;
  /** Menschenlesbarer Name fuer Logs und UI. */
  label: string;
  /**
   * Verlangt das Profil eine Leitweg-ID (BT-10)? Fuer XRechnung ja (BR-DE-15),
   * fuer ZUGFeRD EN 16931 nein.
   */
  requiresBuyerReference: boolean;
  /** Verlangt das Profil BG-16 "PAYMENT INSTRUCTIONS"? (XRechnung: BR-DE-1) */
  requiresPaymentMeans: boolean;
  /** Verlangt das Profil den Verkaeufer-Kontakt BG-6? (XRechnung: BR-DE-2) */
  requiresSellerContact: boolean;
  /**
   * Verlangt das Profil die elektronische Adresse des Erwerbers (BT-49)?
   * XRechnung 3.0 uebernimmt dafuer `PEPPOL-EN16931-R010` ("Buyer electronic
   * address MUST be provided"); ohne Vorpruefung meldet das erst KoSIT.
   * BT-34 des Verkaeufers deckt schon `requiresSellerContact` ab (BR-DE-7,
   * dieselbe E-Mail).
   */
  requiresBuyerElectronicAddress: boolean;
  /**
   * BT-23 Geschaeftsprozesskennung, oder `null`, wenn das Profil sie nicht
   * verlangt.
   *
   * XRechnung erzwingt sie ueber die uebernommene PEPPOL-Regel
   * `PEPPOL-EN16931-R001` ("Business process MUST be provided") — vom
   * KoSIT-Validator im Szenario "EN16931 XRechnung (CII)" gemeldet. Fuer
   * ZUGFeRD bleibt sie bewusst leer: Die Kennung behauptet einen konkreten
   * PEPPOL-Abrechnungsprozess, und den gibt es bei einer ZUGFeRD-Rechnung
   * ausserhalb des PEPPOL-Netzes nicht.
   */
  businessProcessId: string | null;
};

export const PROFILE_CONFIG: Record<InvoiceProfile, ProfileConfig> = {
  // ZUGFeRD 2.x, Profil EN 16931 (COMFORT). Guidelines 006a: Zielprofil ist
  // ausschliesslich COMFORT, EXTENDED ist out of scope.
  zugferd_en16931: {
    guidelineId: "urn:cen.eu:en16931:2017",
    specVersion: "zugferd-2.3:en16931",
    label: "ZUGFeRD 2.x (EN 16931 / COMFORT)",
    requiresBuyerReference: false,
    requiresPaymentMeans: false,
    requiresSellerContact: false,
    requiresBuyerElectronicAddress: false,
    businessProcessId: null,
  },

  // XRechnung 3.0 als CII (guidelines 006a: UBL ist nicht verpflichtend).
  xrechnung_cii: {
    guidelineId:
      "urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0",
    specVersion: "xrechnung-3.0.2:cii",
    label: "XRechnung 3.0 (CII)",
    requiresBuyerReference: true,
    requiresPaymentMeans: true,
    requiresSellerContact: true,
    requiresBuyerElectronicAddress: true,
    businessProcessId: "urn:fdc:peppol.eu:2017:poacc:billing:01:1.0",
  },
};

/**
 * BT-20 Zahlungsbedingungen.
 *
 * Zahlungen sind projektweit out of scope (Spec 05, "Out of Scope"), aber
 * EN 16931 laesst das nicht offen: **BR-CO-25** verlangt, dass bei positivem
 * Zahlbetrag (BT-115) entweder ein Faelligkeitsdatum (BT-9) **oder**
 * Zahlungsbedingungen (BT-20) vorhanden sind. Vom KoSIT-Validator gemeldet,
 * nicht aus der Doku abgeleitet.
 *
 * Von den beiden Moeglichkeiten ist BT-20 die ehrlichere: Ein erfundenes
 * Faelligkeitsdatum waere eine inhaltliche Aussage ueber einen Sachverhalt, den
 * die App gar nicht kennt. Ein neutraler Bedingungstext ist eine
 * Standardformulierung und behauptet keine Frist, die niemand vereinbart hat.
 *
 * Sobald echte Zahlungsbedingungen dazukommen (Backlog), ersetzt der
 * Nutzertext diesen Rueckfall.
 */
export const DEFAULT_PAYMENT_TERMS = "Zahlbar sofort ohne Abzug.";

/**
 * `spec_version` des Ausgabepfads „sonstige Rechnung" (Spec 13).
 *
 * Bewusst **kein** Format-Profil aus `PROFILE_CONFIG`: Ein PDF ohne
 * eingebettetes XML folgt keiner EN-16931-Guideline und traegt kein BT-24. Was
 * die Zeile festhalten soll, ist deshalb die einzige Zusicherung, die dieser
 * Beleg wirklich gibt — seine PDF/A-Konformitaetsstufe, gepruefte durch
 * veraPDF.
 */
export const PDF_ONLY_SPEC_VERSION = "pdf/a-3b:ohne-xml";

/**
 * Dateiname des eingebetteten XML im PDF/A-3.
 *
 * Ab ZUGFeRD 2.1 ist der Name mit Factur-X vereinheitlicht: `factur-x.xml`.
 * Der aeltere Name `zugferd-invoice.xml` gilt nur fuer ZUGFeRD 1.0. Der Name
 * ist normativ — Empfangssysteme suchen genau danach.
 */
export const ZUGFERD_ATTACHMENT_NAME = "factur-x.xml";

/** ZUGFeRD-XMP-Extension-Schema: Wert von `fx:ConformanceLevel`. */
export const ZUGFERD_CONFORMANCE_LEVEL = "EN 16931";

/** ZUGFeRD-XMP-Extension-Schema: Wert von `fx:Version`. */
export const ZUGFERD_VERSION = "1.0";

/** UNTDID 4461. `1` = "Instrument not defined".
 *
 *  Zahlungen sind projektweit out of scope, XRechnung verlangt BG-16 aber
 *  trotzdem (BR-DE-1). Code 1 erfuellt die Regel und loest BR-DE-23-a
 *  ausdruecklich **nicht** aus — die verlangt BG-17 (IBAN) nur bei den
 *  Ueberweisungscodes 30 und 58. So behauptet der Beleg keine Zahlungsart,
 *  die es nicht gibt. Siehe references/format-research.md §4. */
export const PAYMENT_MEANS_UNDEFINED = "1";
