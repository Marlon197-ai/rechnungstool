# Format-Recherche — EN 16931 / XRechnung / ZUGFeRD

Grundlage für Spec 05 (Steuer-Engine) und Spec 06 (Generator).
**Quellenpriorität:** Wo möglich die KoSIT-Prüfregeln selbst (`tools/bin/kosit/config/`)
statt Bibliotheks-Dokumentation — das ist genau der Maßstab, gegen den validiert wird.
Ergänzend Context7 (`/horstoeko/zugferd`, `/pretix/python-drafthorse`).

Stand: 26.07.2026 · Validator 1.6.2 · Config-Release `v2026-01-31` · XRechnung 3.0.2

---

## 1 Rundung — aus dem Schematron, nicht aus dem Gedächtnis

Das EN-16931-Schematron (`EN16931-CII-validation.xsl`) benutzt durchgängig das Idiom
`round(x * 10 * 10) div 100`. XPath-`round()` rundet auf die nächste Ganzzahl und bei
exakt `.5` **zur nächsthöheren Zahl (Richtung +∞)**. Das ist *half-up*.

| Regel | Assertion (gekürzt) | Bedeutung |
|---|---|---|
| BR-CO-10 | `LineTotalAmount = round(sum(…/LineTotalAmount) * 100) div 100` | BT-106 = Σ Positions-Netto (BT-131), auf 2 NK |
| BR-CO-13 | `TaxBasisTotalAmount = round((LineTotal − AllowanceTotal + ChargeTotal) * 100) div 100` | BT-109 |
| BR-CO-14 | `TaxTotalAmount = round(sum(ApplicableTradeTax/CalculatedAmount) * 100) div 100` | BT-110 = Σ Gruppensteuer (BT-117) |
| BR-CO-17 | `abs(CalculatedAmount) ± 1 ⋛ round(abs(BasisAmount) * (rate div 100) * 100) div 100` | BT-117 = BT-116 × Satz, auf 2 NK — mit ±1,00 Toleranz |
| BR-S-09 | analog für Kategorie `S` | dito |

**Festlegung für die Engine:**
- Decimal, **`ROUND_HALF_UP`**, Skala 2 — an genau drei Stellen:
  1. Positions-Netto `menge × einzelpreis` → 2 NK (BT-131)
  2. Gruppensteuer `Basis × Satz` → 2 NK (BT-117); Basis ist die **ungerundete Summe der
     bereits gerundeten Positions-Netto** → keine Doppelrundung
  3. Summen als Σ der bereits gerundeten Werte
- Die ±1,00-Toleranz in BR-CO-17 wird **nicht** ausgenutzt. Exakte Rundung ist strenger
  als die Regel und damit immer konform.

## 2 Codelisten

- **`unit_code`** — UN/ECE Rec 20. Default `C62` („one/piece", einheitenlose Stückzahl);
  bestätigt in drafthorse (`billed_quantity = (Decimal("5"), "C62")`) und ZUGFeRD-Beispielen.
- **`tax_category`** (UNTDID 5305) — BR-DE-16 listet die für XRechnung zugelassenen Codes
  explizit: `S`, `Z`, `E`, `AE`, `K`, `G`, `L`, `M`.
  MVP nutzt `S` (Regelsatz 19/7) und **`E`** (Kleinunternehmer, 0 % mit Befreiungsgrund BT-120).
  Die zunächst angenommene Variante `Z` ist am 27.07.2026 durch KoSIT-Läufe widerlegt worden:
  **BR-Z-10** verbietet `Z` jeden Befreiungsgrund, **BR-E-10** verlangt ihn für `E` — der
  § 19-Hinweis ist deshalb nur mit `E` strukturiert abbildbar. Belege und Tabelle: guidelines 019a.
- **`document_type`** — BR-DE-17 erlaubt `326, 380, 384, 389, 381, 875, 876, 877`.
  MVP: `380` (Rechnung), `384` (Storno, Spec 08).
- **Beträge**: 2 Nachkommastellen; Mengen ebenfalls 2 (ZUGFeRD-Default `getQuantityDecimals() = 2`).

## 3 Guideline-URNs (`GuidelineSpecifiedDocumentContextParameter/ram:ID`)

Direkt aus `resources/xrechnung/3.0.2/xsl/XRechnung-CII-validation.xsl` bzw. `scenarios.xml`:

```
XR-MAJOR-MINOR-VERSION = '3.0'
XR-CIUS-ID      = urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0
XR-EXTENSION-ID = …#conformant#urn:xeinkauf.de:kosit:extension:xrechnung_3.0
```

| Profil | URN |
|---|---|
| `zugferd_en16931` (COMFORT) | `urn:cen.eu:en16931:2017` |
| `xrechnung_cii` | `urn:cen.eu:en16931:2017#compliant#urn:xeinkauf.de:kosit:xrechnung_3.0` |

BR-DE-21 prüft genau diesen Wert. Beide URNs gehören in die versionierte Konfiguration
(Spec 06, AK „Format-/Guideline-Version als Konfiguration"), nicht verstreut in den Code.

## 4 XRechnung-Zusatzpflichten über EN 16931 hinaus (BR-DE-*)

Relevant für den Profil-Flag im Serialisierer:

| Regel | Anforderung | Konsequenz für den Generator |
|---|---|---|
| **BR-DE-15** | `BuyerReference` (BT-10, Leitweg-ID) vorhanden und nicht leer | Pflichtfeld im Profil `xrechnung_cii` → harter Fehler, wenn leer |
| **BR-DE-2 / 5 / 6 / 7** | Verkäufer-Kontakt BG-6 mit Name (BT-41), Telefon (BT-42), E-Mail (BT-43) | kommt aus dem Profil (Spec 04, `getProfileReadiness`) |
| **BR-DE-1** | „PAYMENT INSTRUCTIONS" (BG-16) muss vorhanden sein — `SpecifiedTradeSettlementPaymentMeans` | ⚠ Zahlungen sind projektweit out of scope. Auflösung siehe unten |
| **BR-DE-23-a** | **nur** bei BT-81 ∈ {30, 58} ist BG-17 „CREDIT TRANSFER" (IBAN) Pflicht | ⇒ mit BT-81 = `1` („Instrument not defined") ist BR-DE-1 erfüllt, **ohne** Bankverbindung |
| **BR-DE-17** | `ExchangedDocument/TypeCode` aus der Liste oben | 380 |
| **BR-DE-16** | Kategoriecode aus `S,Z,E,AE,K,G,L,M` | S/Z |
| — | `XR-EMAIL-REGEX = ^[^@\s]+@([^@.\s]+\.)+[^@.\s]+$` | Käufer-/Verkäufer-E-Mail muss passen |
| — | `XR-TELEPHONE-REGEX = .*([0-9].*){3,}.*` | Telefon braucht ≥ 3 Ziffern |

**Entscheidung zu BR-DE-1:** Zahlungsbedingungen und Bankverbindung bleiben out of scope
(Spec 05 „Out of Scope"). Trotzdem verlangt XRechnung BG-16. Der Generator setzt deshalb
`TypeCode = 1` („Instrument not defined") — das erfüllt BR-DE-1, löst BR-DE-23-a
nachweislich **nicht** aus und behauptet keine Zahlungsart, die es nicht gibt.

## 5 Dokumentstruktur CII (Kurzreferenz)

```
rsm:CrossIndustryInvoice
├── rsm:ExchangedDocumentContext
│   └── ram:GuidelineSpecifiedDocumentContextParameter/ram:ID   ← Profil-URN
├── rsm:ExchangedDocument
│   ├── ram:ID (BT-1)  ram:TypeCode (BT-3)  ram:IssueDateTime (BT-2)
│   └── ram:IncludedNote (BT-22)
└── rsm:SupplyChainTradeTransaction
    ├── ram:IncludedSupplyChainTradeLineItem            (je Position, BG-25)
    │   ├── ram:AssociatedDocumentLineDocument/ram:LineID (BT-126)
    │   ├── ram:SpecifiedTradeProduct/ram:Name           (BT-153)
    │   ├── ram:SpecifiedLineTradeAgreement/ram:NetPriceProductTradePrice/ram:ChargeAmount (BT-146)
    │   ├── ram:SpecifiedLineTradeDelivery/ram:BilledQuantity unitCode (BT-129/130)
    │   └── ram:SpecifiedLineTradeSettlement
    │       ├── ram:ApplicableTradeTax (TypeCode=VAT, CategoryCode, RateApplicablePercent)
    │       └── ram:SpecifiedTradeSettlementLineMonetarySummation/ram:LineTotalAmount (BT-131)
    ├── ram:ApplicableHeaderTradeAgreement
    │   ├── ram:BuyerReference (BT-10)                   ← XRechnung-Pflicht
    │   ├── ram:SellerTradeParty (BG-4, inkl. BG-6 DefinedTradeContact)
    │   └── ram:BuyerTradeParty  (BG-7)
    ├── ram:ApplicableHeaderTradeDelivery
    │   └── ram:ActualDeliverySupplyChainEvent/ram:OccurrenceDateTime (BT-72)
    └── ram:ApplicableHeaderTradeSettlement
        ├── ram:InvoiceCurrencyCode (BT-5)
        ├── ram:SpecifiedTradeSettlementPaymentMeans/ram:TypeCode (BT-81)  ← BR-DE-1
        ├── ram:ApplicableTradeTax (je Steuergruppe, BG-23)
        │   └── CalculatedAmount BT-117 · TypeCode · ExemptionReason BT-120
        │       · BasisAmount BT-116 · CategoryCode BT-118 · RateApplicablePercent BT-119
        └── ram:SpecifiedTradeSettlementHeaderMonetarySummation (BG-22)
            LineTotalAmount BT-106 · TaxBasisTotalAmount BT-109
            · TaxTotalAmount BT-110 (@currencyID) · GrandTotalAmount BT-112
            · DuePayableAmount BT-115
```

Reihenfolge der Kindelemente ist im CII-XSD **sequenzverbindlich** — Abweichung ist ein
struktureller Fehler, kein Schematron-Hinweis.

## 6 Werkzeuge (lokal, nicht im Repo versioniert)

| Werkzeug | Version | Pfad |
|---|---|---|
| Temurin JDK | 21.0.11+10 | `tools/bin/jdk-21.0.11+10/` |
| KoSIT-Validator | 1.6.2 (standalone) | `tools/bin/kosit/validator-1.6.2-standalone.jar` |
| KoSIT-Config XRechnung | 3.0.2 / `v2026-01-31` | `tools/bin/kosit/config/` |
| veraPDF | 1.30.2 (greenfield) | `tools/bin/verapdf/verapdf.bat` |

`tools/bin/` ist gitignored — die Binaries werden über `tools/setup-validators.*` neu
beschafft, nicht eingecheckt. Java 8 war auf dem Rechner vorhanden, reicht dem
KoSIT-Validator aber nicht; deshalb das portable JDK 21.

## 7 Dokumentstruktur UBL (Kurzreferenz)

Quelle: die **lokal vorliegenden UBL-2.1-XSDs** der KoSIT-Konfiguration
(`tools/bin/kosit/config/resources/ubl/2.1/xsd/`) und die beiden Schematron-XSLs
(`EN16931-UBL-validation.xsl`, `resources/xrechnung/3.0.2/xsl/XRechnung-UBL-validation.xsl`).
Nicht aus dem Gedaechtnis und nicht aus Context7 — der war am 19./20.09.2026 nicht
erreichbar (siehe Spec 17, Debrief Punkt 4).

**Namensraeume** (belegt in `EN16931-UBL-validation.xsl`):

```
ubl = urn:oasis:names:specification:ubl:schema:xsd:Invoice-2
cn  = urn:oasis:names:specification:ubl:schema:xsd:CreditNote-2
cac = urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2
cbc = urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2
```

Der **Root** ist `Invoice` oder `CreditNote` im jeweiligen Namensraum — genau die
Erkennung, die Spec 18 fuer den Upload verlangt.

```
Invoice | CreditNote
├── cbc:CustomizationID                     ← Profil-Kennung (Gegenstueck zum CII-URN)
├── cbc:ID (BT-1)
├── cbc:IssueDate (BT-2)
├── cbc:InvoiceTypeCode | cbc:CreditNoteTypeCode (BT-3)
├── cbc:DocumentCurrencyCode (BT-5)
├── cbc:BuyerReference (BT-10)              ← BR-DE-15, XRechnung-Pflicht
├── cac:InvoicePeriod/cbc:StartDate · cbc:EndDate       (BG-14)
├── cac:OrderReference/cbc:ID (BT-13)
├── cac:AccountingSupplierParty/cac:Party               (BG-4)
│   ├── cac:PartyLegalEntity/cbc:RegistrationName (BT-27)   ← BR-06
│   ├── cac:PartyTaxScheme/cbc:CompanyID (BT-31/32)
│   └── cac:PostalAddress/…
├── cac:Delivery/cbc:ActualDeliveryDate (BT-72)
├── cac:PaymentMeans/cac:PayeeFinancialAccount/cbc:ID (BT-84)
├── cac:TaxTotal/cac:TaxSubtotal                        (BG-23)
│   └── cbc:TaxableAmount BT-116 · cbc:TaxAmount BT-117
│       · cac:TaxCategory/cbc:ID BT-118 · cbc:Percent BT-119
│       · cac:TaxCategory/cbc:TaxExemptionReason BT-120
├── cac:LegalMonetaryTotal                              (BG-22)
│   └── cbc:LineExtensionAmount BT-106 · cbc:TaxExclusiveAmount BT-109
│       · cbc:TaxInclusiveAmount BT-112 · cbc:PayableAmount BT-115
└── cac:InvoiceLine | cac:CreditNoteLine                (je Position, BG-25)
    ├── cbc:ID (BT-126)
    ├── cbc:InvoicedQuantity | cbc:CreditedQuantity @unitCode (BT-129/130)
    ├── cbc:LineExtensionAmount (BT-131)
    ├── cac:Item/cbc:Name (BT-153)
    ├── cac:Item/cac:ClassifiedTaxCategory/cbc:ID · cbc:Percent
    └── cac:Price/cbc:PriceAmount (BT-146)
```

**Unterschied zu CII, der den Adapter betrifft:** Die Steuersumme steht in UBL auf
`cac:TaxTotal` **und** je Gruppe auf `cac:TaxSubtotal`; die Gesamtsteuer (BT-110) ist
`cac:TaxTotal/cbc:TaxAmount` und nicht Teil von `LegalMonetaryTotal`. Eine Gutschrift
ist ein **eigener Wurzeltyp** (`CreditNote`) mit `cbc:CreditedQuantity` statt
`cbc:InvoicedQuantity` — nicht, wie in CII, dasselbe Dokument mit anderem `TypeCode`.

### 7.1 ZUGFeRD-Profil: warum strukturell erkannt wird, nicht per URN-Liste

`GuidelineSpecifiedDocumentContextParameter/ram:ID` wird gelesen und **unveraendert
gespeichert**. Die Entscheidung „dieser Beleg hat keine Positionen" faellt aber nicht
ueber eine Liste von Profil-URNs, sondern ueber das Dokument selbst: kein
`ram:IncludedSupplyChainTradeLineItem` ⇒ keine Positionen.

Grund: Lokal belegbar sind nur die URNs fuer EN 16931 und XRechnung (§3). Die URNs fuer
MINIMUM und BASIC WL liessen sich ohne Context7 nicht aus einer normativen Quelle
belegen — und eine geratene Allowlist waere genau die Fehlerklasse, die guidelines 016
verbietet. Die strukturelle Pruefung ist ohnehin schaerfer: Sie greift auch bei einem
Profil, das wir noch nicht kennen. Dass MINIMUM und BASIC WL keine Rechnungen im Sinne
des deutschen Steuerrechts sind, ist in `references/discovery.md` §68-69 belegt.
