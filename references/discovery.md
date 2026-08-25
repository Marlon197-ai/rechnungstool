# Discovery — Phase 1

Konsolidierte Findings aus vier parallelen Recherchen (23.07.2026). Nichts hier ist verbindlich — verbindliche Regeln stehen in `rules/`, Entscheidungen in `guidelines.md`. Dieses Dokument ist die Grundlage für die Sparringssession (Phase 2) und den Arbeitspaket-Schnitt (Phase 4).

Recherchiert wurde ausschließlich gegen aktuelle Primärquellen (WebFetch und die lokalen Next-Docs unter `node_modules/next/dist/docs/`), nicht aus Modellgedächtnis. Jede Empfehlung trägt ihre Quelle. Wo eine Aussage unbelegt blieb, ist sie als Einschätzung gekennzeichnet.

## Die drei Findings, die die Architektur berühren

Alles Weitere ist Detail — diese drei entscheiden über den Zuschnitt des Projekts:

1. **Vercel erreicht Ollama nicht.** Guideline 005 beschreibt das Ziel (lokales Modell, Endpoint nicht öffentlich), aber nicht den Weg. Eine Vercel-Function kann `localhost:11434` beim User prinzipiell nicht ansprechen. Empfehlung aus Abschnitt 3: ein **pull-basierter lokaler Worker**, der `import_jobs` abonniert — keine eingehende Verbindung, kein offener Port, und die Timeout-Frage entfällt vollständig.
2. **Das KOSIT-Gate braucht Java, Vercel hat keins.** Guideline/`rules/invoicing.md` fordern KOSIT-Validierung als Pflicht-Gate vor `finalized`. KoSIT-Validator und veraPDF sind Java-Tools; weder Vercel-Functions noch Supabase Edge Functions (Deno) führen sie aus. Entweder ein zusätzlicher Validierungs-Container — oder das Gate degradiert zu einem reinen CI-Check.
3. **PDF/A-3b lässt sich in reinem JS erzeugen, aber nicht in reinem JS verifizieren.** Es gibt in Node keinen PDF/A-Validator. Ohne den Container aus Punkt 2 bauen wir die ZUGFeRD-Ausgabe blind.

Punkt 2 und 3 haben dieselbe Lösung. Punkt 1 ist unabhängig davon.

---

## 1 — UX-Patterns bei Rechnungs-/Billing-Tools

Untersucht: lexoffice (Lexware Office), sevDesk, FastBill, Stripe Invoicing, Invoice Ninja.

### Kern-Erkenntnisse

- **Erstellungs-Flow ist überall eine lange Seite, kein Wizard.** lexoffice: Kunde → Rechnungsdetails → Positionen (inline, mit Duplizieren/Verschieben/Rabatt) → „Weiter zur Vorschau" → „Abschließen und Speichern". Die Vorschau ist ein eigener expliziter Schritt vor dem Point-of-no-Return. ([help.lexware.de](https://help.lexware.de/de-form/articles/547986-rechnung-oder-teilrechnung-erstellen-schritt-fur-schritt))
- **Die Konsequenz steht im Button-Label**, nicht im Kleingedruckten: „Abschließen und Speichern … um die Rechnung zu finalisieren und eine finale Rechnungsnummer zu vergeben". Danach empfiehlt lexoffice ausdrücklich Storno + Duplizieren statt Nachbearbeitung, „um steuerlich relevante Risiken durch nachträgliche Änderungen zu vermeiden". ([help.lexware.de](https://help.lexware.de/de-form/articles/547986-rechnung-oder-teilrechnung-erstellen-schritt-fur-schritt))
- **Widerspruch zu unserer Annahme:** lexoffice vergibt die Rechnungsnummer **bereits beim Entwurf** und akzeptiert Lücken — „Lücken in der Nummerierung sind zulässig, entscheidend ist die Eindeutigkeit", mit manuell zurücksetzbarem „Nächster Wert". Unser gapless-Ziel ist damit strenger als der deutsche Marktführer. ([help.lexware.de](https://help.lexware.de/de-form/articles/548053-nummernkreise-einstellen-und-rechnungsnummern-vergeben))
- **Zwei konkurrierende Storno-Modelle.** lexoffice setzt einen sichtbaren **Stornostempel** auf die Originalrechnung und erzeugt *keinen* neuen Beleg; der Verweis auf die Altrechnung landet manuell im Einleitungstext der duplizierten Neurechnung. sevDesk erzeugt eine **Stornorechnung mit eigener Nummer aus demselben Nummernkreis**, mit Bezug zur Originalrechnung, und setzt das Original auf Status „Storno". ([lexware](https://help.lexware.de/de-form/articles/548199-abgeschlossene-rechnungen-stornieren-und-neu-ausstellen), [sevdesk](https://hilfe.sevdesk.de/de/articles/9154465-stornorechnung-erstellen))
- **Storno steht nirgends als Primär-Button.** lexoffice: „Weitere Aktionen" (Drei-Punkte-Menü). sevDesk: „Mehr" → „Rechnung stornieren", plus eigener Listen-Reiter „Storno". ([lexware](https://help.lexware.de/de-form/articles/548199-abgeschlossene-rechnungen-stornieren-und-neu-ausstellen), [sevdesk](https://hilfe.sevdesk.de/de/articles/9154465-stornorechnung-erstellen))
- **Stripe modelliert genau fünf Status** — `draft, open, paid, uncollectible, void` — mit hartem Bruch bei `finalize`: Nummer wird vergeben, Kundendaten werden eingefroren (`customer_name`, `customer_address` „können nicht mehr geändert werden"), Betragsänderung nur noch via Credit Note, Kundenwechsel nur via void → duplicate. Begründung explizit: „gesetzliche Aufbewahrungsvorschriften". ([docs.stripe.com](https://docs.stripe.com/invoicing/integration/workflow-transitions))
- **Listen-UX bei Stripe = Tabs/Chips oben + konfigurierbare Spalten** („Edit columns"), Filter nach Status/Erstelldatum/Fälligkeit, CSV-Export, Aktionen im Overflow-Menü. Ein Klick auf einen Draft öffnet direkt das Bearbeitungsformular — Entwürfe sind Arbeit, keine Lesezeile. ([docs.stripe.com](https://docs.stripe.com/invoicing/dashboard/manage-invoices))
- **Import-Review ist bei sevDesk ein Split-View:** „links den Beleg hochladen und rechts alle dazugehörigen Informationen eintragen"; die Erkennung füllt Datum, Betrag, Belegnummer, Lieferant, Kategorie vor. lexoffice nutzt dafür einen expliziten Zwischenstatus **„Zu prüfen"** — Review ist ein eigener Zustand, kein Modal. ([sevdesk](https://hilfe.sevdesk.de/de/articles/9453113-belege-erfassen), [lexware](https://help.lexware.de/de-form/articles/548870-die-automatische-inhaltserkennung))
- **Zeitraum-Auswahl:** Stripe Home nutzt drei Dropdowns — Preset/Custom-Range, Zeiteinheit (Tag/Woche/Monat, automatisch an den Range angepasst) und **Vergleichszeitraum**. lexoffice ist radikal simpler: vier Presets (dieses/letztes Jahr, dieser/letzter Monat), kein Custom Range. ([stripe](https://support.stripe.com/questions/dashboard-home-page-charts-for-business-insights?locale=en-GB), [lexware](https://help.lexware.de/de-form/articles/548134-verstehen-was-ihr-dashboard-zeigt-so-werden-die-werte-berechnet))
- **Das Berechnungsdatum ist eine bewusste UI-Einstellung**, kein Implementierungsdetail: lexoffice lässt zwischen Beleg-, Leistungs- und Zahldatum wählen — die Dashboard-Zahlen ändern sich je nach Wahl. ([lexware](https://help.lexware.de/de-form/articles/548134-verstehen-was-ihr-dashboard-zeigt-so-werden-die-werte-berechnet))
- **FastBill definiert den Point-of-no-Return anders:** Rücksetzen in den Entwurf ist möglich, „solange die Rechnung noch nicht heruntergeladen oder versendet wurde" — Download/Versand ist dort die Grenze, und die Nummer bleibt beim Zurücksetzen erhalten. ([support.fastbill.com](https://support.fastbill.com/hc/de/articles/201715057-Rechnungen-bearbeiten-in-den-Entwurf-versetzen))
- Invoice Ninja zeigt das klassische OSS-Listenmuster: Checkbox-Spalte links, Bulk-Button oben mit Zähler (Download PDF, Email, Mark Sent), Status-Filter-Dropdown, Sortierung per Spaltenklick. ([invoice-ninja](https://invoice-ninja.readthedocs.io/en/latest/invoices.html))

### Pattern-Vergleich

| Tool | Erstellungs-Flow | Listen-Filter | Status-Darstellung | Umsatz-Ansicht |
|---|---|---|---|---|
| lexoffice | Eine lange Seite, Inline-Positionen, expliziter Vorschau-Schritt, „Abschließen und Speichern" | Belegliste mit Statusfilter; Aktionen im „Weitere Aktionen"-Menü | Status-Label (Entwurf/Offen/Bezahlt) + **Stornostempel** auf dem Dokument | Einnahmen/Ausgaben-Grafik, 4 feste Presets, wählbares Berechnungsdatum |
| sevDesk | Formular; Storno/Gutschrift abhängig vom Status | **Reiter je Status** inkl. „Storno" + Filter-Button oben rechts | Entwurf / offen / fällig / bezahlt / Storno | BWA/Cashflow-Reports als eigener Bereich |
| FastBill | Formular; „zurück in Entwurf" solange nicht versendet | Rechnungsliste nach Status | Entwurf vs. festgeschrieben/versendet | (unbelegt) |
| Stripe Invoicing | Draft → Edit-Form → `finalize`; Draft-Klick öffnet direkt den Editor | **Tabs/Chips** + Edit columns + CSV-Export; Overflow-Menü je Zeile | 5 harte Status als Badges, Substatus (Past due, Retrying) | Gross/Net Volume, Preset + Custom Range, Zeiteinheit, **Vergleichszeitraum** |
| Invoice Ninja | Formular | Filter-Dropdown (Draft/Viewed/Partial/Paid/Unpaid/Overdue/Archived) | Status als Filterwerte, Spaltensortierung | (unbelegt) |

### Empfehlungen für unser Projekt

1. **Eine lange Seite statt Wizard.** lexoffice und Stripe kommen beide ohne Multi-Step aus; bei 5–8 Kopffeldern plus Positionsliste erzeugt ein Wizard nur Klick-Overhead.
2. **Expliziter Vorschau-Schritt vor dem Finalisieren**, mit dem Finalisieren-Button erst *auf* der Vorschau. Bei uns doppelt wertvoll, weil ZUGFeRD-PDF und XML gleichzeitig entstehen und der Schritt unumkehrbar ist.
3. **Konsequenz ins Button-Label und in einen Bestätigungsdialog** („Abschließen und Rechnungsnummer vergeben" + Dialog „danach nur noch per Storno korrigierbar"). Stripe und lexoffice begründen die Unveränderbarkeit offen mit Compliance — dieser Ton ist der richtige.
4. **Nummernvergabe erst beim Finalisieren — bewusst strenger als lexoffice.** Vergabe im Entwurf würde Lücken durch verworfene Entwürfe garantieren und unseren gapless-Anspruch sofort brechen. Guideline 007 bleibt damit bestätigt.
5. **Storno-Modell von sevDesk, nicht von lexoffice:** eigene Stornorechnung mit eigener Nummer aus demselben Kreis, maschinenlesbarer Bezug zur Originalrechnung, Original auf Status „storniert". Ein bloßer Stornostempel ohne Gegenbeleg lässt sich in EN 16931 nicht sauber abbilden.
6. **Storno nie als Primär-Button** — Overflow-Menü in Detailansicht und Zeile, Bestätigungsdialog nennt Nummer und Betrag der Zielrechnung.
7. **Maximal vier Status: Entwurf · Final · Storniert · Stornorechnung**, als farbcodierte Badges. Stripes Zahlungsstatus (`paid`, `open`, `uncollectible`) bewusst **nicht** übernehmen — Payments sind out of scope, und ein „offen"-Badge ohne Zahlungserfassung wäre eine Lüge.
8. **Liste: Status-Chips + Suchfeld + Zeitraum-Preset**, kein ausklappbares Filter-Panel. Status ist bei Stripe wie sevDesk der dominante Filter; mehr ist bei Solo-Volumen Overkill.
9. **Genau eine Bulk-Aktion: „Ausgewählte herunterladen"** (Checkbox-Spalte + Zähler im Button). Bulk-Löschen darf ausschließlich Entwürfe treffen.
10. **Import-Review als Split-View mit eigenem Status „Zu prüfen":** Quelldokument links, extrahierte Felder rechts, unsichere Werte markiert und **leer statt geraten**. Deckt sich mit sevDesks Erfassungsmaske und lexoffices Review-Status.
11. **Umsatz-Ansicht: Presets (Tag/Woche/Monat/Jahr) + optionaler Vergleich zum Vorzeitraum als Sekundärlinie**, Balken für diskrete Perioden statt Linie. Ein freier Range-Picker ist im MVP verzichtbar (lexoffice beweist es), der Vergleichszeitraum verdient dagegen ein eigenes Control (Stripe).

---

## 2 — E-Rechnung-Erzeugung in Node/TypeScript

### Kern-Erkenntnisse

- **ZUGFeRD 2.5 ist die aktuelle Ausgabe** (technisch identisch mit Factur-X 1.09, empfohlener Einsatz ab 01.07.2026). Basis: UN/CEFACT CII **D22B**, abwärtskompatibel zu D16B. Fünf Profile: MINIMUM, BASIC WL, BASIC, EN 16931 (COMFORT), EXTENDED. Vorgänger 2.4 (04.12.2025, in Kraft 15.01.2026) und 2.3 bleiben gültig. ([ferd-net.de](https://www.ferd-net.de/publikationen-produkte/publikationen/detailseite/zugferd-25-deutsch))
- **MINIMUM und BASIC WL sind keine Rechnungen im Sinne des deutschen Steuerrechts.** Für uns ist **EN 16931 (COMFORT)** das Zielprofil, BASIC allenfalls die Untergrenze.
- **XRechnung: aktuell gültig ist 3.0.2**, letztes Bugfix-Bundle „Winter 2025/26" mit Gültigkeit ab 31.01.2026. Halbjährlicher Release-Zyklus mit Übergangsphase; **4.0 wird für Mitte/Ende 2026 erwartet**, ohne Datum von KoSIT. ([xeinkauf.de](https://xeinkauf.de/xrechnung/versionen-und-bundles/))
- **XRechnung erlaubt beide Syntaxen — UBL 2.1 und CII.** Der Sender wählt; Empfänger müssen beide verarbeiten. Es gibt **keine Pflicht, UBL zu erzeugen**. ([eu-rechnung.de](https://www.eu-rechnung.de/blog/zugferd-und-xrechnung-ubl-und-cii-als-technische-grundlage-der-e-rechnungsstandards))
- **KoSIT-Validierungskonfiguration aktuell: Release `2026-01-31`** (veröffentlicht 05.02.2026), deckt XRechnung 3.0.x ab, verlangt **KoSIT Validator ≥ v1.6.0** (Java-Standalone-JAR). ([github.com/itplr-kosit](https://github.com/itplr-kosit/validator-configuration-xrechnung/releases))
- **Rechtslage DE:** Empfangspflicht seit 01.01.2025 für alle inländischen B2B-Empfänger. **Ausstellungspflicht ab 01.01.2027** für Unternehmen > 800.000 € Vorjahresumsatz, **ab 01.01.2028 für alle**. ([e-rechnung.tools](https://www.e-rechnung.tools/ratgeber/e-rechnungspflicht))
- **Produktrelevante Sonderfälle:** Kleinbetragsrechnungen ≤ 250 € (§ 33 UStDV) dürfen weiterhin „sonstige Rechnung" sein; **Kleinunternehmer nach § 19 UStG sind von der Ausstellungspflicht befreit, müssen aber empfangen können**. ([kostenlose-erechnung.de](https://kostenlose-erechnung.de/ratgeber/e-rechnung-pflicht-faq-2026/))
- **EN 16931 schreibt keine Rundungs*methode* vor** — nur Dezimalstellen-Grenzen (BR-DEC-xx: max. 2 Nachkommastellen für Dokument-Summen und Zeilennettobeträge) und Konsistenzregeln (BR-CO-10/13/14/15). **BT-146 (Einzelpreis) hat keine Dezimalbeschränkung.** Für Deutschland gilt zusätzlich der UStAE: Steuerbetrag auf den Cent, kaufmännisch (HALF_UP). ([peppolvalidator.com](https://peppolvalidator.com/peppol-validation-errors/BR-DEC-09), [vatupdate.com](https://www.vatupdate.com/2025/09/04/understanding-rounding-rules-en-16931-standard-and-german-vat-application-decree/))
- **Die Schematron-Regeln rechnen selbst mit `round(x * 10 * 10) div 100`.** Wer pro Zeile auf 2 Stellen rundet und dann summiert, besteht BR-CO-10/13 zuverlässig; wer ungerundet summiert und erst am Ende rundet, riskiert 1-Cent-Fails. ([docs.peppol.eu](https://docs.peppol.eu/poacc/billing/3.0/rules/ubl-tc434/BR-CO-13/))
- **`pdf-lib` (1.17.1) ist seit Mai 2022 unveröffentlicht** — de facto verwaist. Lebender Fork: **`@cantoo/pdf-lib` 2.7.4 (16.07.2026, MIT)**.
- **Reines JS erzeugt PDF/A-3b, das in der Praxis akzeptiert wird — aber nicht zuverlässig strikt veraPDF-valide ist.** Belegter Erfahrungsbericht (20.04.2026): Standard-14-Fonts sind nicht eingebettet, OutputIntent/ICC fehlt oft → strikte Validierung scheitert, während Chorus Pro/Pennylane/Sellsy akzeptieren. ([dev.to](https://dev.to/erwanbargain/factur-x-en-16931-from-scratch-pdfa-3-cii-xml-in-nodejs-typescript-3pbe))
- **Für die XML-Nutzlast im PDF gilt `AFRelationship = /Alternative`**, Eintrag im `/AF`-Array des Katalogs, plus XMP mit `pdfaid:part=3`, `pdfaid:conformance=B` und der ZUGFeRD-Extension-Schema-Deklaration (`DocumentType`, `DocumentFileName`, `Version`, `ConformanceLevel`). Ein Tippfehler im Namespace ist ein Validierungsfehler. ([pdflib.com](https://www.pdflib.com/pdf-knowledge-base/xmp/xmp-in-pdfa/))

### Library-Bewertung

| Paket | Version + Datum | Lizenz | Deckt ab | Lücke | Verdikt |
|---|---|---|---|---|---|
| `@e-invoice-eu/core` | 3.1.1, 28.04.2026 | WTFPL | CII, UBL, XRechnung (beide Syntaxen), Factur-X/ZUGFeRD alle Profile, PDF/A-Transform, TS-Typen | PDF/A-Pfad laut README „not battle tested"; WTFPL juristisch unsauber; optional LibreOffice/Ghostscript | **prüfen — stärkster Kandidat** |
| `node-zugferd` | 0.1.1-beta.1, 07.08.2025 | MIT | ZUGFeRD/Factur-X CII, 5 Profile, zod-typisiert, XSD-Validierung, Attach an PDF/A-3b | beta, seit ~1 Jahr kein Release; nur CII; braucht Java für XSD | **prüfen (Referenz/Fallback)** |
| `@cantoo/pdf-lib` | 2.7.4, 16.07.2026 | MIT | PDF-Erzeugung, `attach()` mit `AFRelationship.Alternative`, XMP, Font-Subsetting | Kein PDF/A-Check, kein OutputIntent-Helper, keine ICC-Automatik | **nehmen** |
| `pdf-lib` | 1.17.1, 12.05.2022 | MIT | wie oben, älter | Unmaintained | **raus** |
| `pdfmake` | 0.3.11, 12.06.2026 | MIT | Deklaratives Layout, gute Tabellen | Kein PDF/A, keine Attachments, keine XMP-Kontrolle | **nur als Layout-Stufe prüfen** |
| `pdfkit` | 0.19.1, 10.06.2026 | MIT | Layout, `pdf.file()` Attachments, Subsetting | PDF/A-3 nicht out-of-the-box | **raus** |
| `@pdfme/generator` | 5.10.1, 16.07.2026 | MIT | Template-PDFs, Designer-UI | Kein PDF/A, kein AF/XMP | **raus** |
| `xmlbuilder2` | 4.0.3, 01.12.2025 | MIT | Deterministische XML-Serialisierung, Namespaces | Kein Schema-Wissen | **nehmen** |
| `fast-xml-parser` | 6.1.12, 23.07.2026 | MIT | Parsen + Bauen, sehr schnell | Namespace-Handling schwächer | **nehmen (Tests/Parsen)** |
| `decimal.js` | 10.6.0, 06.07.2025 | MIT | Arbitrary precision, alle Rounding-Modes | Keine Währungssemantik | **nehmen** |
| `big.js` | 7.0.1, 19.06.2025 | MIT | Minimal | Weniger Modi | Alternative |
| `dinero.js` | 2.0.0-alpha.1, 28.02.2026 | MIT | Geld-Objekte, Allocation | **seit Jahren alpha** | **raus** |
| `ubl-builder` | 1.4.5, 28.02.2026 | ISC | UBL-2.1-Bau | Kein XRechnung-CIUS, kein EN-16931-Wissen | **nur bei UBL-Eigenbau** |
| `xrechnung-generator` | 1.1.0, 15.01.2025 | MIT | UBL-XRechnung | Kaum Aktivität, 3.0.2 unklar | **raus** |
| Mustang (Java) | aktiv | APL 2.0 | Validierung (ZUV/veraPDF + Schematron), CII↔UBL, PDF/A-1→A-3 | Java, nicht auf Vercel | **nehmen — als Gate/Container** |
| KoSIT Validator + Config | v1.6.0 / Config 2026-01-31 | APL 2.0 | Normative XRechnung-Validierung, UBL + CII | Java-JAR, Sekunden Startzeit | **nehmen — Pflicht-Gate** |

### Empfehlungen für unser Projekt

1. **ZUGFeRD-Pfad:** CII-XML deterministisch selbst serialisieren (`xmlbuilder2`), Layout-PDF mit `@cantoo/pdf-lib`, XML als `AFRelationship.Alternative` anhängen, XMP mit ZUGFeRD-Extension-Schema setzen. **Vollständig eingebettete Subset-Fonts und sRGB-ICC-OutputIntent sind Pflicht** — die Standard-14-Fonts sind der Hauptgrund für veraPDF-Fails.
2. **XRechnung-Pfad: CII ausliefern, nicht UBL.** XRechnung erlaubt beides, und CII teilen wir uns mit ZUGFeRD — damit entfällt ein zweites Datenmodell vollständig. Ein UBL-Serialisierer kann später als zweites Backend nachgerüstet werden, alternativ Mustang zur CII→UBL-Konvertierung.
3. **Guideline 006a — gemeinsamer Kern: ja, ein CII-Serialisierer mit Profil-Flag.** ZUGFeRD-EN16931 und XRechnung-CII sind beide EN-16931-CIUS auf identischer Syntax; sie unterscheiden sich im `GuidelineSpecifiedDocumentContextParameter`-URN und in wenigen zusätzlichen Pflichtfeldern der XRechnung (Leitweg-ID BT-10, Verkäufer-Kontaktdaten, Käufer-E-Mail). **Konsequenz für `InvoiceDraft`:** optionale Felder `buyerReference` und `sellerContact` aufnehmen.
4. **KOSIT-Gate dreistufig:** (a) **CI verpflichtend** — KoSIT Validator v1.6.0 + Config `2026-01-31` über eine Fixture-Sammlung, Build bricht bei jedem Schematron-Fehler. (b) **Runtime-Gate** — Java läuft weder auf Vercel-Functions noch in Supabase Edge Functions (Deno); deshalb ein kleiner Container (Fly.io/Railway/Cloud Run) mit KoSIT + Mustang + veraPDF als interner Validierungsdienst, den die Route vor dem Statuswechsel auf `finalized` synchron aufruft. (c) **Zweitmeinung** — EU-Testbed-Validator, nicht als Primär-Gate (externer Dienst ohne SLA, keine XRechnung-CIUS-Abdeckung).
5. **Decimal-Setup:** `decimal.js` mit `Decimal.set({ precision: 30, rounding: Decimal.ROUND_HALF_UP })`. Algorithmus: Zeilennetto = `menge × einzelpreis`, **sofort auf 2 Stellen HALF_UP gerundet** (BT-131); Summe der gerundeten Zeilennetti = BT-106; pro Steuersatz-Gruppe die gerundeten Zeilennetti summieren, Steuer = `basis × satz` auf 2 Stellen HALF_UP (BT-117); BT-110 = Summe der Gruppensteuern. Einzelpreis (BT-146) darf mehr Stellen haben — als String durchreichen, nie `parseFloat`.
6. **`@e-invoice-eu/core` evaluieren, bevor wir selbst bauen** — deckt CII, UBL, XRechnung und Factur-X-PDF/A ab, nutzt bereits `@cantoo/pdf-lib` + `xmlbuilder2`, ist TS-nativ. Blocker: WTFPL-Lizenz und die Selbsteinschätzung „PDF/A transform not battle tested". Ein Spike von 1–2 Tagen mit veraPDF-Gegencheck entscheidet: nehmen oder als Referenzimplementierung lesen.

### Risiken

1. **PDF/A-3b-Validität in Serverless (hoch — wahrscheinlichster Blocker).** Reines JS kann strukturell alles erzeugen, aber es gibt in Node **keinen** PDF/A-Validator — veraPDF ist Java. Ohne Gegenprüfung bauen wir blind. *Mitigation:* veraPDF in denselben Validierungs-Container wie KoSIT, PDF/A-3b-Prüfung als hartes Gate vor `finalized`. Fallbacks: Ghostscript im Container als PDF/A-Konverter, oder Mustang „PDF/A-1 → PDF/A-3".
2. **Fonts/ICC blähen Cold-Start und Bundle (mittel).** Subset-Fonts (200 KB+) und sRGB-ICC müssen im Function-Bundle liegen. *Mitigation:* `includeFiles` in `vercel.json` — oder das PDF-Rendering gleich in denselben Container verlagern wie die Validierung, dann ist Vercel nur noch UI/API.
3. **Versionsdrift XRechnung 4.0 / ZUGFeRD 2.5 (mittel).** Ein hart kodierter Guideline-URN veraltet. *Mitigation:* Profil-URNs und Schematron-Version als versionierte Konfiguration, KoSIT-Config als gepinnte Abhängigkeit; **jede erzeugte Rechnung speichert die verwendete Spec-Version** (GoBD-relevant).
4. **1-Cent-Abweichungen in BR-CO-Regeln (mittel).** Klassiker bei Nachkomma-Mengen und Rabatten. *Mitigation:* der „round-per-line-then-sum"-Algorithmus plus Property-Based-Tests (fast-check) gegen den KoSIT-Validator in CI.
5. **Bibliotheks-Lock-in im Compliance-Pfad (niedrig-mittel).** `node-zugferd` ist beta und stagniert, `@e-invoice-eu` hat WTFPL. *Mitigation:* die CII-Serialisierung selbst besitzen, Libraries nur für PDF-Mechanik — dann bleibt ein Austausch lokal begrenzt.

---

## 3 — Lokale LLM-Dokument-Extraktion

### Kern-Erkenntnisse

- **Ollamas Vision-Landschaft hat sich 2026 komplett gedreht.** Aktuell: `qwen3.5` (0.8b–122b, alle mit Vision, 256K Kontext), `qwen3.6` (27b/35b), `glm-ocr`, `minicpm-v4.5/4.6`, `deepseek-ocr`, `qwen3-vl` (2b–235b). LLaVA, Llama-Vision und Pixtral sind praktisch obsolet. ([ollama.com](https://ollama.com/search?c=vision), abgerufen 23.07.2026)
- **„PDF→JSON" sind zwei getrennte Aufgaben:** (a) Document Parsing (Seite→Markdown: GLM-OCR, MinerU, DeepSeek-OCR) und (b) schema-getriebene Feldextraktion (NuExtract3). Für unseren `InvoiceDraft` brauchen wir (b) — oder (a) plus Text-LLM als zwei Stufen. ([marktechpost.com](https://www.marktechpost.com/2026/07/04/structured-pdf-to-json-a-guide-to-open-source-extraction-models-in-2026/))
- **OmniDocBench v1.7 (30.04.2026)** führt MinerU2.5-Pro (95.75), GLM-OCR (95.22), PaddleOCR-VL-1.5 (94.93) — spezialisierte Parsing-VLMs schlagen generelle VLMs. Metrik ist Edit-Distance/TEDS/CDM, **nicht Feldgenauigkeit**. ([github.com/opendatalab](https://github.com/opendatalab/OmniDocBench))
- **NuExtract3 (4B, Apache-2.0)** ist das einzige Modell, das explizit auf „Dokument + Schema → JSON" trainiert ist: 0.651 ± 0.019 auf ~600 Dokumenten inkl. Rechnungen, vs. Qwen3.5-9B 0.479. ([huggingface.co](https://huggingface.co/numind/NuExtract3))
- **Ollama unterstützt Structured Outputs nativ** (`format` = JSON Schema, constrained decoding → malformed JSON mechanisch unmöglich), **auch mit Vision-Modellen**, und über den OpenAI-kompatiblen `response_format`. ([docs.ollama.com](https://docs.ollama.com/capabilities/structured-outputs))
- **Ollamas `/v1/chat/completions` kann Vision (nur base64), Streaming, JSON-Mode, Tools — aber KEINE `logprobs`.** Das schließt die naheliegende Confidence-Strategie aus. ([docs.ollama.com](https://docs.ollama.com/openai))
- **Logprobs taugen ohnehin kaum als Confidence-Signal:** auf DocILE (55 Rechnungsfelder) erreicht `logprob_mean` nur 0.705 ROC AUC. Multi-Signal (Selbstauskunft 0.75 + semantische Konsistenz über Mehrfachläufe 0.78 + Token-Probs 0.76) kommt kombiniert auf ~0.82. ([arxiv.org](https://arxiv.org/pdf/2606.24420))
- **Der Cloud-Abstand ist real, aber kleiner als erwartet und aufgabenabhängig:** Gemini 2.5 Pro erreicht 96.50% auf Clean Invoices / 92.71% Scanned Invoices; gleichzeitig schlägt das offene dots.ocr (3B) GPT-5.4 bei Tabellen-TEDS deutlich (88.6% vs. 72.0%) — genau der Teil, der bei Rechnungspositionen zählt. ([codesota.com](https://www.codesota.com/ocr/best-for-invoices))
- **Hybrid Text-first/Vision-second ist belegte Best Practice:** Textextraktion genügt bei standardisierten, textbasierten Rechnungen zu deutlich geringerer Latenz; Vision nur bei komplexen Layouts, Scans, Handschrift. ([arxiv.org](https://arxiv.org/pdf/2509.04469))
- **`unpdf` ist die serverless-taugliche Wahl** für Textextraktion (kein natives Binary, serverless-Build von PDF.js). `pdf-parse` gilt als unmaintained. Für PDF→Bild: `pdfjs-dist` + `@napi-rs/canvas` (prebuilt, keine System-Deps) statt `canvas`/GraphicsMagick. ([unjs.io](https://unjs.io/packages/unpdf/))
- **Spotlighting/Datamarking ist die einzige Härtung mit publizierten Zahlen:** senkt die Attack-Success-Rate von ~50% auf <3% bzw. 40%→0% — deutlich besser als reines Delimiting, weil es die Tokenisierung des Injection-Triggers zerstört. Kein Modell ist immun; lokal schützt nur die Daten. ([ceur-ws.org](https://ceur-ws.org/Vol-3920/paper03.pdf))
- **Vercel-Timeouts sind kein Problem mehr:** Fluid Compute gibt allen Plänen 300 s Default, Pro bis 800 s. Das eigentliche Problem ist nicht die Zeit, sondern dass Vercel `localhost:11434` beim User nie erreicht. ([vercel.com](https://vercel.com/docs/functions/configuring-functions/duration))
- **Zod 4 hat `z.toJSONSchema()` nativ**; `zod-to-json-schema` wird seit November 2025 nicht mehr gepflegt. ([zod.dev](https://zod.dev/json-schema))

### Modell-Vergleich

| Modell | Größe/Quant | Ollama-Tag | VRAM | Doc-Benchmark | Lizenz | Verdikt |
|---|---|---|---|---|---|---|
| Qwen3.5-9B (VL) | 9B, Q4_K_M ~6.6 GB | `qwen3.5:9b` | ~10–12 GB | 0.479 (NuMind-Extraktion) | Apache-2.0 | **Erstwahl.** Vision, 256K Kontext, Structured Outputs, Ollama-nativ |
| NuExtract3 | 4B, GGUF Q4 ~3 GB | kein offizieller Tag (offiziell vLLM) | ~6–8 GB | **0.651** auf ~600 Docs inkl. Rechnungen | Apache-2.0 | **Fachlich bester Kandidat**, Ollama-Integration ist Handarbeit |
| Qwen3.5-4B | 4B, ~3.4 GB | `qwen3.5:4b` | ~6 GB | keine Rechnungszahlen | Apache-2.0 | Fallback für 8-GB-GPUs |
| GLM-OCR | 0.9B, 2.2 GB | `glm-ocr` | ~3–4 GB | **95.22** OmniDocBench v1.7 | Open | **Erstwahl als Stufe 1** (Seite→Markdown), ~1.25 s/Seite |
| DeepSeek-OCR(-2) | 3B MoE | `deepseek-ocr` | ~6 GB | 91.09 | MIT | Stark bei langen Docs, für 1-Seiter Overkill |
| MinerU2.5-Pro | ~1.2B | nein (vLLM) | ~6 GB | **95.75** (#1) | custom | Bestes Parsing, Lizenz prüfen, kein Ollama |
| Qwen3-VL-8B | 8B, 6.1 GB | `qwen3-vl:8b` | ~12 GB | OCR 32 Sprachen | Apache-2.0 | Solide, von Qwen3.5 überholt |
| MiniCPM-V 4.5 | 8B | `minicpm-v4.5` | ~10 GB | historisch OCRBench-SOTA | custom | Zweitmeinung |

VRAM = Ollama-Downloadgröße + ~30–50% für KV-Cache und Vision-Encoder bei hochauflösenden Seitenbildern. 8 GB → nur 4B-Klasse; 12 GB → 9B Q4; 16–24 GB → Luft für 27B. CPU-only mit einem 9B-VLM ist realistisch mehrere Minuten pro Seite — als Dev-Fallback tolerierbar, als Produktivpfad nicht.

### Empfehlungen für unser Projekt

1. **Modellwahl: Erstwahl `qwen3.5:9b`** (Apache-2.0, Ollama-nativ, Vision + Constrained Decoding, ~12 GB VRAM) — einziger Kandidat, der offiziell in Ollama liegt, Vision *und* Structured Outputs kann und auf eine übliche Consumer-GPU passt. **Zweitwahl NuExtract3-4B** — fachlich vorn und halb so groß, aber offizieller Weg ist vLLM. Konkret: mit `qwen3.5:9b` starten, NuExtract3 hinter einem Env-Flag als evaluierbaren Zweitpfad halten.
2. **Serving: Ollama.** vLLM lohnt erst ab ~5 parallelen Nutzern und läuft auf Windows nur über WSL. Einziger echter Verlust: keine logprobs. Falls NuExtract3 später gewinnt, wird vLLM auf dem EU-Server nachgezogen — die OpenAI-kompatible Client-Schicht bleibt identisch.
3. **PDF-Pipeline zweigleisig, Text-first.** Stufe A: `unpdf.extractText()`. Heuristik für den Pfadentscheid: < ~150 Zeichen pro Seite, oder > 30% leere Seiten, oder kein Treffer auf Ankerbegriffe (`Rechnung|Invoice|Betrag|MwSt|USt|Gesamt`) → Vision-Pfad. Stufe B: `pdfjs-dist` + `@napi-rs/canvas` → PNG bei 150–200 DPI, max. Kantenlänge ~1600 px.
4. **JSON-Erzwingung: `z.toJSONSchema()` (Zod 4) → Ollama `format`.** Constrained Decoding macht Syntaxfehler unmöglich; validiert wird trotzdem **immer** nochmal mit demselben Zod-Schema (Datumsformat, Steuersatz ∈ {0, 7, 19}, Menge > 0). Schema zusätzlich als Text in den Prompt, `temperature: 0`. Retry max. 2× — Versuch 2 mit den Zod-Fehlermeldungen als Korrekturhinweis, Versuch 3 mit reduziertem Schema (nur Pflichtfelder), danach Job → `needs_manual_entry`. **Wichtig: Beträge und Summen sind gar nicht Teil des Schemas** — nur `quantity`, `unitPrice`, `taxRate` pro Position.
5. **Prompt-Härtung: Spotlighting/Datamarking + Output-Constraining.** (a) Dokumenttext nie roh einbetten, sondern datamarked (Leerzeichen durch ein seltenes Sentinel-Zeichen ersetzt) in `<untrusted_document>`-Tags kapseln. (b) Constrained Decoding ist selbst die stärkste Härtung: ein Modell, das nur Tokens des `InvoiceDraft`-Schemas emittieren darf, kann keine Anweisung ausführen — der Angreifer kann bestenfalls Feldwerte fälschen. (c) Gegen im Bild versteckte Instruktionen (weiße Schrift, Mikrotext) hilft Datamarking **nicht**; es bleiben Pflicht-Review, kein Tool-/Netzwerkzugriff im Extraktions-Call, und ein Plausi-Check gegen die eigenen Stammdaten.
6. **Confidence: kein Logprob-Signal verfügbar, also konsistenzbasiert.** Praktikabel: **Zweitpass-Konsistenz** — dieselbe Seite zweimal extrahieren (temperature 0 und 0.3), abweichende Felder im Review-UI gelb markieren. Das ist mit 0.78 AUC das stärkste Einzelsignal der Studie. Ergänzend deterministische Regel-Confidence (USt-IdNr. fehlt, Datum nicht parsebar, Positionssumme weicht > 1 Cent von einer im Dokument gefundenen Gesamtsumme ab → rot).
7. **Markdown-Parser: rein deterministisch, kein LLM.** Schnitt: **YAML-Frontmatter** für Kopfdaten + **genau eine Markdown-Tabelle** mit fixen Spaltenüberschriften für die Positionen. Parsing via `gray-matter`/`yaml` + `remark`/`mdast` (AST statt Regex). Zahlen: eigener Parser für deutsche Notation (`1.234,56 €` → Decimal), niemals `parseFloat`. Bei Abweichung **hart scheitern** mit Zeilennummer + Link aufs Template — deterministisch heißt auch deterministisch scheitern.

### Risiken

1. **„Ollama läuft lokal, App läuft auf Vercel" — das größte Architekturproblem, und Timeouts sind dabei die Nebensache.** Fluid Compute gibt 300 s (Pro 800 s), das reicht. Aber eine Vercel-Function kann `http://localhost:11434` beim User prinzipiell nicht erreichen. Drei Optionen:
   - **(a) Reverse-Tunnel** (Cloudflare Tunnel + Access Service Token) — schnell, macht den Endpoint aber faktisch doch erreichbar und widerspricht Guideline 005.
   - **(b) Pull-basierter lokaler Worker** — ein kleiner Node-Prozess beim User abonniert `import_jobs` via Supabase Realtime, zieht die Datei aus Storage, ruft Ollama lokal, schreibt das Ergebnis zurück. Keine eingehende Verbindung, kein offener Port, passt exakt zur bestehenden Status-Maschine, und die Timeout-Frage entfällt vollständig.
   - **(c) EU-Server** mit GPU, Ollama nur im privaten Netz, Vercel via VPN/Allowlist.

   **Empfehlung: (b) für den Solo-MVP, (c) als Produktivziel — beide nutzen denselben Worker-Code.** Konsequenz für `import_jobs`: der Zustand `extracting` braucht `claimed_by` + `claimed_at` mit Lease-Timeout, damit ein abgestürzter Worker den Job wieder freigibt.
2. **Benchmark-Zahlen messen nicht unsere Aufgabe.** OmniDocBench misst Seitenrekonstruktion, nicht Feldgenauigkeit; NuMinds Benchmark ist herstellereigen. *Mitigation:* 20–30 echte anonymisierte Rechnungen als Golden Set, Feldgenauigkeit pro Feld messen, bevor ein Modell festgeschrieben wird.
3. **Quantisierungsverlust trifft genau die kritischen Felder.** Q4_K_M kostet berichtete 3–5% auf OCR-lastigen Tasks — ein falsch gelesener Cent-Betrag ist aber kein 3%-Problem, sondern ein Totalausfall. *Mitigation:* Q8 wählen, wenn VRAM reicht; Betragsfelder immer als Zweitpass-Kandidat; Pflicht-Review bleibt Pflicht.
4. **Im Bild versteckte Prompt-Injection ist nicht technisch lösbar.** *Mitigation:* Constrained Decoding + kein Tool-Zugriff + Pflicht-Review + Stammdaten-Plausi. Akzeptiertes Restrisiko: gefälschte Feldwerte, die der User im Review übersieht.
5. **Windows-Dev vs. Linux-Server-Drift** bei `@napi-rs/canvas` (Font-Rendering, GPU-Backends). *Mitigation:* Snapshot-Tests der PDF→PNG-Stufe auf fixen Test-PDFs.

---

## 4 — Supabase Auth, Storage und GoBD-Unveränderbarkeit in Next.js 16

### Kern-Erkenntnisse

- **Verifizierte Versionen:** `next@16.2.11`, React 19.2.4 (aus `package.json` und `node_modules/next/package.json` dieses Projekts). Aktuell auf npm: **`@supabase/ssr@0.12.3`** (14.07.2026), `@supabase/supabase-js@2.110.8` (21.07.2026). **`@supabase/auth-helpers-nextjs` ist auf npm als deprecated markiert** — nicht verwenden.
- **`middleware.ts` heißt in Next 16 `proxy.ts`.** Datei- und Exportname sind umbenannt, `middleware` ist deprecated. **Der Proxy läuft ausschließlich in der Node.js-Runtime**; ein `export const runtime` wirft dort einen Fehler. Config-Flags heißen jetzt `skipProxyUrlNormalize`. (`node_modules/next/dist/docs/01-app/02-guides/upgrading/version-16.md`, `.../03-file-conventions/proxy.md`)
- **Async Request APIs sind in Next 16 hart:** synchroner Zugriff auf `cookies()`, `headers()`, `params`, `searchParams` wurde vollständig entfernt — `await cookies()` ist Pflicht.
- **Supabase empfiehlt inzwischen `supabase.auth.getClaims()` statt `getUser()`** für Server-seitigen Schutz: es verifiziert die JWT-Signatur gegen die veröffentlichten Public Keys bei jedem Aufruf. `getSession()` bleibt im Servercode **verboten**. `getUser()` nur, wenn man den aktuellen Auth-Server-Zustand wirklich braucht (z. B. „ist die Session serverseitig widerrufen?"). (Supabase-Docs `auth/server-side/creating-a-client`)
- **Neuer `setAll`-Vertrag seit `@supabase/ssr` 0.10.0:** `setAll(cookiesToSet, headers)` — das zweite Argument enthält `Cache-Control`/`Expires`/`Pragma`, die auf die Response gesetzt werden **müssen**. Sonst kann ein CDN eine `Set-Cookie`-Response cachen und **Sessions zwischen Nutzern leaken**. Genau das fehlt in praktisch allen kursierenden Blogpost-Snippets.
- **Vercel Fluid Compute:** Supabase-Client niemals im Modulscope halten — Instanzen werden über Requests hinweg wiederverwendet, Sessions leaken. Immer pro Request neu erzeugen.
- **Env-Keys sind neu:** offizielle Beispiele nutzen `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` (`sb_publishable_…`) statt `ANON_KEY`; Secret-Keys heißen `sb_secret_…`.
- **Storage kennt native Bucket-Restriktionen:** `allowedMimeTypes` und `fileSizeLimit` beim `createBucket` (serverseitig geprüft), plus globales Projektlimit (Free 50 MB). Dateinamen sind auf einen Zeichensatz beschränkt — **Umlaute und Slashes muss die App selbst sanitisieren**.
- **Signed URLs sind nicht widerrufbar.** `createSignedUrl(path, seconds)` wird mit einem separaten Storage-Key signiert; weder Key-Rotation noch Logout invalidieren sie. Kurze Lifetimes sind die einzige Kontrolle.
- **Realtime: Supabase empfiehlt für DB-Änderungen inzwischen Broadcast statt Postgres Changes** („recommended method for scalability and security") — via Trigger + `realtime.broadcast_changes()` auf einen privaten Topic, plus RLS-Policy auf `realtime.messages`, Client mit `{ config: { private: true } }`.
- **Migrationen:** Supabase CLI mit `supabase/migrations/` im Repo ist der dokumentierte Weg. Remote-Änderungen außerhalb von Migrationen brechen `db push` — „the golden rule: never change the remote database directly".
- **RLS-Details:** Views umgehen RLS (werden als `security definer` vom `postgres`-User erstellt). `auth.uid()` immer als `(select auth.uid())` wrappen (InitPlan/Performance). Für UPDATE braucht es zusätzlich eine SELECT-Policy.

### Code-Muster

#### (a) `src/proxy.ts` + `src/lib/supabase/proxy.ts`

```ts
// src/proxy.ts
import { type NextRequest } from 'next/server'
import { updateSession } from '@/lib/supabase/proxy'

export async function proxy(request: NextRequest) {
  return await updateSession(request)
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)'],
}
```

```ts
// src/lib/supabase/proxy.ts
import { createServerClient } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'

export async function updateSession(request: NextRequest) {
  let supabaseResponse = NextResponse.next({ request })

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet, headers) {
          cookiesToSet.forEach(({ name, value }) => request.cookies.set(name, value))
          supabaseResponse = NextResponse.next({ request })
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          )
          // Pflicht seit @supabase/ssr 0.10: Cache-Header gegen CDN-Session-Leak
          Object.entries(headers).forEach(([k, v]) => supabaseResponse.headers.set(k, v))
        },
      },
    }
  )

  // Zwischen createServerClient und getClaims() KEIN Code.
  const { data } = await supabase.auth.getClaims()
  const claims = data?.claims

  if (!claims && !request.nextUrl.pathname.startsWith('/login')
      && !request.nextUrl.pathname.startsWith('/auth')) {
    const url = request.nextUrl.clone()
    url.pathname = '/login'
    return NextResponse.redirect(url)
  }

  return supabaseResponse // exakt dieses Objekt zurückgeben
}
```

**Die 5 häufigsten Fehler:**
1. Am Ende ein neues `NextResponse.next()` erzeugen, ohne die Cookies zu kopieren → User werden zufällig ausgeloggt.
2. `getSession()` statt `getClaims()` → Auth spoofbar, das Cookie wird ungeprüft geglaubt.
3. `cookies` als `{ get, set, remove }` (altes `auth-helpers`-API) → Chunked Cookies brechen, Session bleibt hängen.
4. Matcher schließt zu viel aus (z. B. `api`) → Server Actions posten auf ihre eigene Route; ist die ausgeschlossen, läuft dort kein Refresh.
5. Code zwischen Client-Erzeugung und `getClaims()` → Refresh-Race, sporadische Logouts.

#### (b) Unveränderbarkeit + erlaubte Statusübergänge

```sql
create type invoice_status as enum ('draft','finalized','cancelled');

create or replace function public.enforce_invoice_immutability()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then
      raise exception 'GoBD: finalisierte Rechnung % darf nicht geloescht werden', old.id
        using errcode = '42501';
    end if;
    return old;
  end if;

  -- draft -> draft: alles erlaubt
  if old.status = 'draft' and new.status = 'draft' then
    return new;
  end if;

  -- draft -> finalized: Festschreibung
  if old.status = 'draft' and new.status = 'finalized' then
    return new;
  end if;

  -- finalized -> cancelled: NUR Storno-Felder duerfen sich aendern
  if old.status = 'finalized' and new.status = 'cancelled' then
    if (to_jsonb(new) - 'status' - 'cancelled_at' - 'cancelled_by_invoice_id')
       is distinct from
       (to_jsonb(old) - 'status' - 'cancelled_at' - 'cancelled_by_invoice_id') then
      raise exception 'GoBD: beim Storno duerfen nur Storno-Felder geaendert werden'
        using errcode = '42501';
    end if;
    return new;
  end if;

  raise exception 'GoBD: unzulaessiger Statusuebergang % -> %', old.status, new.status
    using errcode = '42501';
end;
$$;

create trigger trg_invoices_immutable
  before update or delete on public.invoices
  for each row execute function public.enforce_invoice_immutability();

-- Positionen: nach Finalisierung komplett eingefroren
create or replace function public.enforce_item_immutability()
returns trigger language plpgsql security definer set search_path = '' as $$
declare s public.invoice_status;
begin
  select i.status into s from public.invoices i
   where i.id = coalesce(new.invoice_id, old.invoice_id);
  if s <> 'draft' then
    raise exception 'GoBD: Positionen einer festgeschriebenen Rechnung sind unveraenderbar'
      using errcode = '42501';
  end if;
  return coalesce(new, old);
end; $$;

create trigger trg_items_immutable
  before insert or update or delete on public.invoice_items
  for each row execute function public.enforce_item_immutability();
```

**Trigger, nicht RLS** — das ist der entscheidende Punkt: RLS wird von `service_role` (BYPASSRLS) und vom Tabellen-Owner umgangen, Trigger feuern immer. RLS bleibt zusätzlich für die Mandantentrennung (`user_id`) und als zweite Schicht (`with check (status = 'draft')` beim UPDATE).

#### (c) Gapless Rechnungsnummer, atomar

```sql
create table public.invoice_counters (
  user_id uuid not null references auth.users(id) on delete restrict,
  prefix  text not null,
  year    int  not null,
  last_value bigint not null default 0,
  primary key (user_id, prefix, year)
);
alter table public.invoice_counters enable row level security; -- keine Policy = kein Direktzugriff

create or replace function public.finalize_invoice(p_invoice_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := (select auth.uid());
  v_year int; v_prefix text; v_n bigint; v_number text;
begin
  if v_user is null then raise exception 'not authenticated' using errcode = '42501'; end if;

  perform 1 from public.invoices
   where id = p_invoice_id and user_id = v_user and status = 'draft' for update;
  if not found then raise exception 'invoice not found or not draft' using errcode='42501'; end if;

  select extract(year from issue_date)::int into v_year
    from public.invoices where id = p_invoice_id;
  select coalesce(invoice_prefix, 'RE') into v_prefix
    from public.profiles where user_id = v_user;

  insert into public.invoice_counters (user_id, prefix, year, last_value)
  values (v_user, v_prefix, v_year, 1)
  on conflict (user_id, prefix, year)
  do update set last_value = public.invoice_counters.last_value + 1
  returning last_value into v_n;   -- Zeilen-Lock bis COMMIT => serialisiert

  v_number := format('%s-%s-%s', v_prefix, v_year, lpad(v_n::text, 4, '0'));

  update public.invoices
     set invoice_number = v_number, status = 'finalized', finalized_at = now()
   where id = p_invoice_id;

  return v_number;
end;
$$;

revoke all on function public.finalize_invoice(uuid) from public, anon;
grant execute on function public.finalize_invoice(uuid) to authenticated;
```

`INSERT … ON CONFLICT DO UPDATE RETURNING` hält den Zähler-Row-Lock bis zum COMMIT — nebenläufige Finalisierungen desselben Users serialisieren sich, und bei Rollback wird die Nummer zurückgerollt, also **lückenlos**. Sequences sind hier falsch (nicht transaktional). `set search_path = ''` plus qualifizierte Namen sind bei `SECURITY DEFINER` Pflicht, sonst Schema-Hijacking.

### Empfehlungen für unser Projekt

1. **`proxy.ts` statt `middleware.ts`**, Node-Runtime, obiges Muster 1:1 inklusive `Object.entries(headers)`. Die kursierenden Blogposts zeigen `middleware.ts` mit einarmigem `setAll` ohne Cache-Header — das ist ein CDN-Session-Leak.
2. **Auth-Guard dreistufig, aber genau eine Sicherheitsgrenze.** Proxy = optimistischer Redirect (UX). Die belastbaren Grenzen sind (a) **RLS in Postgres** und (b) ein **DAL** (`src/lib/auth/require-user.ts` mit `React.cache` + `getClaims()`), das jede Server Action und jeder Page-Load aufruft. **Layouts sind wegen Partial Rendering kein Guard**; Server Actions sind eigene POST-Endpoints und müssen selbst prüfen.
3. **Datenmodell-Kritik — `invoices` fehlt der immutable Snapshot.** `buyer jsonb` ist gut, aber es fehlt **`seller jsonb`** (Verkäufer-Stammdaten zum Zeitpunkt der Festschreibung). Sonst ändert eine spätere Adressänderung in `profiles` rückwirkend den Inhalt einer finalisierten Rechnung → GoBD-Verstoß. Ebenfalls fehlen: `tax_totals jsonb` (Steueraufschlüsselung je Satz, EN 16931 BG-23), `payment_terms`/`due_date`, `document_type` (380 Rechnung / 384 Korrektur), `xml_hash`/`pdf_hash` (Integritätsnachweis), `notes`.
4. **Storno sauber modellieren.** `replaces_invoice_id` reicht nicht: Storno ist eine **eigene Rechnung** (eigene Nummer, negative Beträge, `document_type = 384`). Empfehlung: `cancels_invoice_id` auf der Stornorechnung + `cancelled_at`/`cancelled_by_invoice_id` auf dem Original, und exakt diese zwei Felder als einzige im Trigger erlaubte Änderung. Keine separate `cancellations`-Tabelle — sie würde jede Statusabfrage verdoppeln. *(Deckt sich mit Abschnitt 1, Empfehlung 5.)*
5. **Storage:** privater Bucket `invoices`, Pfad `{user_id}/{invoice_id}/{kind}.{ext}`, Policy `bucket_id = 'invoices' and (storage.foldername(name))[1] = (select auth.jwt() ->> 'sub')` für INSERT/SELECT, **kein UPDATE/DELETE für `authenticated`**. Bucket mit `allowedMimeTypes: ['application/pdf','text/markdown','text/plain']` und `fileSizeLimit: '10MB'` anlegen. Dateinamen selbst normalisieren (`[a-z0-9._-]`), Signed URLs serverseitig mit 60–300 s.
6. **`import_jobs` über Realtime Broadcast**, nicht Postgres Changes: Trigger `after update` → `realtime.broadcast_changes('import_job:' || new.id, …)`, RLS-Policy auf `realtime.messages`, Client mit `private: true`. `token_usage jsonb` ist in Ordnung, darf aber keine Prompt- oder PII-Inhalte enthalten.
7. **DSGVO vs. GoBD:** `invoices.user_id` **nicht** `on delete cascade`, sondern `on delete restrict` — oder FK auf eine eigene `accounts`-Tabelle mit `deleted_at`, die ihrerseits `auth.users` referenziert. Wichtig: **fällt der `auth.users`-Eintrag weg, greift keine Policy mehr — die Zeilen sind für niemanden mehr sichtbar**, bleiben aber vorhanden (Aufbewahrung erfüllt). Empfehlung: `profiles` anonymisieren, `invoices` unverändert lassen, Account soft-deleten.
8. **Migrations-Disziplin:** Supabase CLI ist die Wahrheitsquelle. Jede Änderung als `supabase migration new …` ins Repo, lokal per `supabase db reset` verifiziert, per `supabase db push` deployed. Den MCP `apply_migration` nur für Exploration — und danach sofort `supabase db pull` + Commit, sonst driftet die Remote-History und `db push` bricht.
9. **`invoice_items`** braucht `position int not null` (Zeilenreihenfolge, BT-126), `unit_code` (UN/ECE Rec 20, z. B. `H87`), `tax_category` (`S`/`AE`/`Z`) und `numeric(19,4)` statt blankem `numeric`, dazu `unique (invoice_id, position)`.

### Risiken

1. **Session-Leak über CDN/Fluid Compute** — `Set-Cookie` in einer gecachten Response. *Mitigation:* Cache-Header aus `setAll` setzen, Client nie modulglobal, `export const dynamic = 'force-dynamic'` auf authentifizierten Routen.
2. **Signed URLs sind nicht widerrufbar** — ein geleakter Link auf eine Rechnung bleibt bis zum Ablauf gültig. *Mitigation:* max. 5 Minuten Lifetime; besser: Download nur über einen eigenen Route Handler mit Auth-Check, der die Datei serverseitig streamt, statt eine URL herauszugeben.
3. **Nummernkreis-Lücken durch fehlgeschlagene Nachverarbeitung** (Nummer vergeben, PDF-Generierung crasht). *Mitigation:* Nummernvergabe und PDF/XML-Erzeugung in derselben Transaktion, bzw. Nummer erst nach erfolgreicher Generierung committen; Retry ohne neue Nummer. **Berührt direkt das KOSIT-Gate aus Abschnitt 2** — die Reihenfolge Validierung → Nummer → Commit muss stimmen.
4. **Trigger-Umgehung über Dashboard/SQL-Editor** (läuft als `postgres`, also Owner). *Mitigation:* Änderungen ausschließlich über Migrationen, `alter table … force row level security`, Advisor-Checks im Verifikationsschritt.
5. **Falscher Proxy-Matcher schließt Server Actions aus** → kein Session-Refresh in Mutationen, sporadische Logouts. *Mitigation:* Matcher nur statische Assets ausschließen, Auth zusätzlich im DAL.

---

## Offene Fragen für die Sparringssession (Phase 2)

Gesammelt aus allen Abschnitten, thematisch gruppiert. Wird in Phase 2 in 2–3 Runden abgearbeitet.

### Architektur (die schwerwiegendsten zuerst)
1. **Extraktions-Topologie:** lokaler Worker-Prozess (Empfehlung), Reverse-Tunnel oder EU-GPU-Server? Ersteres verlangt, dass der User neben Ollama noch einen zweiten Prozess startet.
2. **Validierungs-Container:** Ist ein zusätzlicher Container (Fly.io/Railway/Cloud Run) für KoSIT + veraPDF + Mustang akzeptabel, oder bleibt die Architektur Vercel-only? Vercel-only bedeutet: KOSIT nur als CI-Gate — mit dem Risiko, dass ungültige Rechnungen finalisiert werden.
3. **`@e-invoice-eu/core` (WTFPL) im kommerziellen Produkt** — akzeptabel, oder bauen wir die Serialisierung grundsätzlich selbst?

### Format und Recht
4. **XRechnung als CII (Empfehlung) oder UBL?** Gibt es bekannte Empfänger/Portale, die auf UBL bestehen?
5. **ZUGFeRD-Zielprofil EN 16931 (COMFORT) fix, oder EXTENDED wählbar?** EXTENDED verdoppelt den Mapping-Aufwand.
6. **Kleinbetragsrechnungen ≤ 250 € und Kleinunternehmer-Fälle** als „sonstige Rechnung" (reines PDF ohne XML) unterstützen, oder immer E-Rechnung erzwingen?

### Produkt und UX
7. **Storno-Modell:** separate Stornorechnung mit eigener Nummer (sevDesk, Empfehlung) oder Stornovermerk am Original ohne Gegenbeleg (lexoffice)?
8. **Point-of-no-Return:** beim Klick „Abschließen" (Empfehlung) oder erst beim ersten Download/Export (FastBill-Logik)?
9. **Berechnungsdatum der Umsatz-Ansicht:** fest Rechnungsdatum, fest Leistungsdatum, oder umschaltbar (lexoffice)?
10. **Storno-Zählung im Umsatz:** negative Beträge im selben Chart, komplett herausgerechnet, oder separat ausgewiesen?
11. **Entwürfe im Dashboard:** in der Hauptliste mit Badge mischen (Stripe) oder eigener Bereich?

### LLM-Setup
12. **Verfügbares VRAM auf der Dev-Maschine?** Entscheidet zwischen `qwen3.5:4b` (8 GB), `qwen3.5:9b` (12 GB) und Q8-Quantisierung.
13. **NuExtract3 im MVP evaluieren** (fachlich besser, aber vLLM/WSL), oder erst nach dem ersten funktionierenden Durchstich?
14. **Doppelte Inferenz pro Dokument** für die Zweitpass-Confidence akzeptabel? Lokal kostenlos, verdoppelt aber die Wartezeit.
15. **Markdown-Parser: hart scheitern oder bei Abweichung automatisch in den LLM-Pfad umschalten?** Ersteres ist GoBD-freundlicher und debugbarer.

### Datenmodell und Auth
16. **Multi-Mandantenfähigkeit später?** Wenn ja, sollte `user_id` **sofort** durch `organization_id` + `memberships` ersetzt werden — nachträglich ist das eine schmerzhafte RLS-Migration über alle Tabellen.
17. **DSGVO-Löschantrag:** Account soft-delete + Rechnungen 10 Jahre archiviert (Empfehlung), oder Export + harte Löschung mit dokumentiertem Restrisiko?
18. **Import-Quelldateien (Original-Uploads):** ebenfalls 10 Jahre aufbewahren, oder nach Bestätigung des Imports löschen?
19. **Rechnungsnummer — Jahr aus `issue_date` oder aus `finalized_at`?** Beeinflusst den Zählerschlüssel. Präfix pro Nutzer konfigurierbar (`profiles.invoice_prefix`) ist gesetzt.
20. **E-Mail-Bestätigung beim Sign-Up aktiv?** Falls ja, brauchen wir `/auth/confirm` plus angepasstes Auth-Template (`token_hash`-Flow). Für Dev ist Confirm laut Preflight aus.
