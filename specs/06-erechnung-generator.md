# 06 — E-Rechnung-Generator (CII + PDF/A-3b)

**Status:** ✅

## Ziel
Nach diesem Paket erzeugt die App aus einem `InvoiceDraft` (plus den in 05 berechneten Summen) die beiden E-Rechnungs-Formate: **XRechnung** als reines CII-XML und **ZUGFeRD** als PDF/A-3 mit eingebettetem CII-XML. Beide teilen sich **einen** CII-Serialisierer mit Profil-Flag (Guideline 006a); der Unterschied liegt nur im Guideline-URN und in wenigen XRechnung-Pflichtfeldern. Der Generator rechnet nicht und erfindet nichts — er mappt ausschließlich. Die erzeugten Artefakte sind KoSIT- und (für ZUGFeRD) veraPDF-valide; das ist mit den echten Prüftools nachgewiesen, nicht behauptet.

## Abhängigkeiten
- **Spec 05** (`InvoiceDraft` + Steuer-Engine + gespeicherte Entwurfszeile): der Generator konsumiert `InvoiceDraft` und die berechneten Summen/`tax_breakdown`. Er ist die nächste Stufe nach dem Adapter und kennt die Quelle nicht.
- **Verifikations-Voraussetzung (lokal):** KoSIT-Validator (≥ v1.6.0, Config-Release `2026-01-31`) und veraPDF müssen für die Verifikation **lokal** verfügbar sein (Java). Das ist derselbe Werkzeugsatz, der in 07/15 als produktiver Laufzeit-Container/Gate steht — hier nur als Prüfwerkzeug.

## Out of Scope
- **Finalisieren, Nummernvergabe, Verkäufer-Snapshot füllen, KOSIT als Laufzeit-Gate, Vorschau-Schritt vor dem Point-of-no-Return** → 07. Der Generator nimmt die Verkäuferdaten als Eingabe (live aus dem Profil für Vorschau; Snapshot beim Finalisieren) — er entscheidet nicht, wann welche Quelle gilt.
- **Speicherung/Download der Artefakte** (Supabase Storage, Export-Buttons, Formatwahl-UI pro Rechnung) → 07/09. Spec 06 liefert Bytes (Buffer), keine Persistenz.
- **Produktiver Validierungs-Container + dessen Deployment** → 07/15. Hier nur die lokale Nutzung derselben Tools.
- **Kleinunternehmer „sonstige Rechnung" als reines PDF ohne XML** → 13. Hier entsteht der reguläre E-Rechnungs-Pfad (auch für Kleinunternehmer als **`E`**/0 % mit § 19-Hinweis als Befreiungsgrund BT-120 im XML). *Korrigiert: hier stand `Z`; guidelines 019a hat das per KoSIT-Lauf widerlegt.*
- **ZUGFeRD EXTENDED, Reverse Charge (AE), innergemeinschaftlich (K), UBL-Serialisierung** → später. Zielprofil ist ausschließlich **EN 16931 (COMFORT)**; XRechnung wird als CII ausgeliefert.

## Akzeptanzkriterien
- [x] Ein **CII-Serialisierer mit Profil-Flag** (`zugferd_en16931` | `xrechnung_cii`) in `src/lib/invoice/generate/cii/` erzeugt aus `InvoiceDraft` + Summen deterministisches CII-XML (xmlbuilder2). Der `GuidelineSpecifiedDocumentContextParameter`-URN und die XRechnung-Zusatzpflichtfelder (Leitweg-ID BT-10, Verkäufer-Kontakt BG-6, Käufer-E-Mail) werden je Profil korrekt gesetzt.
- [x] Die XRechnung-XML validiert **fehlerfrei** gegen den KoSIT-Validator (Config `2026-01-31`, XRechnung 3.0.x) — Ausgabe gezeigt, keine Schematron-Fehler.
- [x] Die ZUGFeRD-Ausgabe ist ein **PDF/A-3b** (veraPDF fehlerfrei) mit **eingebettetem** CII-XML. Das extrahierte XML validiert seinerseits fehlerfrei gegen KoSIT (EN-16931-Profil).
- [x] PDF/A-3-Mechanik korrekt: Subset-Fonts **vollständig eingebettet** (keine Standard-14), sRGB-**ICC-OutputIntent** vorhanden, XMP mit `pdfaid:part=3`/`conformance=B` **und** ZUGFeRD-Extension-Schema (`DocumentType`, `DocumentFileName`, `Version`, `ConformanceLevel`); Anhang mit `AFRelationship=/Alternative`, Eintrag im `/AF`-Array, korrekter Dateiname (`factur-x.xml`, ab ZUGFeRD 2.1 mit Factur-X vereinheitlicht).
- [x] Das menschenlesbare PDF stellt die Rechnung vollständig dar: Verkäufer, Käufer, Positionen, **Steueraufschlüsselung pro Gruppe**, Summen — mit `tabular-nums` und deutscher Notation (`1.234,56 €`, `TT.MM.JJJJ`), visuell in der Linie „helles Blatt" (design-system/§4). Im Kleinunternehmer-Fall trägt der Beleg zusätzlich den § 19-Hinweis.
- [x] Die Beträge im XML und im PDF stimmen **exakt** mit der Steuer-Engine aus 05 überein (keine Neuberechnung, kein Drift) und mit einer unabhängig gerechneten Referenz auf den Cent.
- [x] Die verwendete Format-/Guideline-Version wird als Konfiguration gepflegt (`generate/profiles.ts`, nicht hart im Code verstreut) und vom Assembler je erzeugtem Dokument als `specVersion` mitgeliefert. **Der Schreibvorgang in `invoices.spec_version` gehört zu 07** — die Formatwahl pro Rechnung und jede Persistenz sind in dieser Spec ausdrücklich Out of Scope. Die Spalte existiert seit 01.
- [x] Gleiche Eingabe → byte-stabiles XML (abgesehen von bewusst variablen Feldern wie Zeitstempeln), damit die Ausgabe testbar ist. *Gilt nachweislich auch für das PDF.*
- [x] Der Generator enthält **keine** Rechenlogik und keine Persistenz; er wirft einen klaren Fehler, wenn ein Pflichtfeld des gewählten Profils fehlt (statt stumm unvollständiges XML zu erzeugen).
- [x] `npm run typecheck`, `npm run build`, `npm run lint` grün.

## Tasks
1. **Context7 (Pflicht):** ZUGFeRD 2.x EN-16931-CII-Struktur + Guideline-URN; XRechnung 3.0.x CII-CIUS-URN + XRechnung-Pflichtfelder (BT-10, BG-6, Käufer-E-Mail); PDF/A-3-Einbettung (`AFRelationship`, `/AF`, XMP `pdfaid` + ZUGFeRD-Extension-Schema, Anhang-Dateiname), sRGB-OutputIntent, `unit_code`. KoSIT-/veraPDF-Aufruf. Nichts davon aus dem Gedächtnis.
2. **Dependencies:** `xmlbuilder2` und `@cantoo/pdf-lib` ergänzen; eine subsetfähige Schrift + sRGB-ICC-Profil als gebündelte Assets ablegen (Deployment-`includeFiles` → 15 notieren).
3. **CII-Serialisierer** (`generate/cii/`): Profil-Flag, versionierte URN-Konfiguration, Mapping `InvoiceDraft`+Summen → CII. Harte Fehler bei fehlenden Profil-Pflichtfeldern.
4. **PDF/A-3b-Builder** (`generate/pdf/`): programmatisches Layout des Belegs, Font-Einbettung (Subset), sRGB-OutputIntent, XMP inkl. ZUGFeRD-Extension-Schema, XML-Anhang als `Alternative`.
5. **Assembler** (`generate/index.ts`): `GenerationInput` (Draft + aufgelöster Verkäufer + Summen) → `{ xrechnungXml }` bzw. `{ zugferdPdf }`. Keine Berechnung.
6. **Fixtures** (repräsentative Drafts: einfach 19%, gemischt 19/7, Kleinunternehmer `E`/0 %) → beide Formate erzeugen.
7. **Lokale Prüf-Harness:** KoSIT-Validator (Config `2026-01-31`) + veraPDF gegen die Fixtures laufen lassen; Skript unter `supabase/`-Analogon bzw. `tools/`/`scripts/` ablegen. Derselbe Toolsatz wird in 07 zum Laufzeit-Gate.
8. **Verifikation** nach `rules/verification.md`, Typ „E-Rechnung-Erzeugung".

## Validation
- **KoSIT (XRechnung):** XRechnung-XML jeder Fixture gegen KoSIT `2026-01-31` — Report zeigen, null Schematron-Fehler.
- **veraPDF + KoSIT (ZUGFeRD):** PDF/A-3b-Report von veraPDF (fehlerfrei), eingebettetes XML extrahieren und erneut gegen KoSIT validieren. Beide Ausgaben zeigen, nicht zusammenfassen.
- **PDF/A-Mechanik:** stichprobenartig prüfen, dass Fonts eingebettet, OutputIntent gesetzt, XMP/`/AF`/`AFRelationship` korrekt sind (z. B. via veraPDF-Feature-Report bzw. PDF-Struktur-Dump).
- **Betragskorrektheit:** die im XML/PDF ausgewiesenen Positions-, Gruppen- und Gesamtbeträge gegen die 05-Engine **und** eine unabhängige Handrechnung — auf den Cent.
- **Profil-Diff:** identischer Draft → beide Profile; Unterschied beschränkt sich auf URN + XRechnung-Zusatzfelder, nicht auf die fachlichen Werte.
- **Fehlerfall:** Pflichtfeld (z. B. Leitweg-ID bei XRechnung) fehlt → klarer Fehler, kein unvollständiges XML.
- **Build-Gate:** `npm run typecheck`, `npm run build`, `npm run lint` grün — Ausgabe zeigen.
- Danach die Checkliste aus `rules/verification.md` durchlaufen.

## Relevante Rules/Skills
- `rules/invoicing.md` — Dual-Format aus einem fachlichen Kern, KOSIT-Validierung als Pflicht (Gate-Nutzung productionsseitig in 07), `InvoiceDraft` als einzige Eingabe.
- `rules/code-conventions.md` — Generator mappt nur (keine Berechnung), Beträge stammen aus der Decimal-Engine, kein `any`, externe Bibliotheken gekapselt.
- `rules/design-system.md` — Beleg-Layout „helles Blatt", `tabular-nums`, deutsche Notation.
- `rules/security.md` — keine PII/Beträge in Logs; erzeugte Dateien sind Daten.
- `rules/verification.md` — Typ „E-Rechnung-Erzeugung": KOSIT-Ausgabe zeigen, PDF/A-3-Konformität + eingebettetes XML, Beträge gegen unabhängige Referenz.
- `guidelines.md` 006 (Dual-Format), 006a (ein CII-Kern, COMFORT, `buyerReference`/`sellerContact`), 009 (Validierungs-Container als Gate).
- `references/discovery.md` §§ „E-Rechnung in Node/TS" — Bibliotheks-Empfehlungen (xmlbuilder2, @cantoo/pdf-lib), PDF/A-3-Details (§78/79), Risiken 1–3/5.
- Context7 MCP — Pflicht bei ZUGFeRD/XRechnung-URNs, CII-Feldern, PDF/A-3-Einbettung, veraPDF/KoSIT.

## Debrief

**Der Prüfmaßstab war die bessere Quelle als die Dokumentation.** Die Spec verlangte Context7 für URNs, Pflichtfelder und PDF/A-Details. Ergiebiger war, die KoSIT-Konfiguration selbst zu lesen (`tools/bin/kosit/config/`) — also genau das Regelwerk, gegen das am Ende validiert wird. Der Rundungsmodus ließ sich so aus dem Schematron **ableiten** (`round(x*100) div 100` ist half-up) statt aus einer Bibliotheks-Doku zu übernehmen, und drei Pflichtfelder standen in keiner Übersichtsdoku, sondern fielen erst im Validatorlauf auf: **BR-CO-25** (Fälligkeitsdatum *oder* Zahlungsbedingungen bei positivem Zahlbetrag), **BR-DE-1** (XRechnung verlangt BG-16 Payment Instructions) und **PEPPOL-EN16931-R001** (BT-23 Geschäftsprozesskennung). Alle drei betreffen Zahlungen — projektweit out of scope, vom Format aber trotzdem verlangt.

**Daraus folgte eine Haltungsfrage, keine technische.** Für BR-CO-25 hätte ein erfundenes Fälligkeitsdatum genügt. Das wäre eine inhaltliche Aussage über einen Sachverhalt gewesen, den die App nicht kennt. Stattdessen ein neutraler Bedingungstext (BT-20 „Zahlbar sofort ohne Abzug.") und für BG-16 der Code `1` („Instrument not defined"), der BR-DE-23-a bewusst **nicht** auslöst — der Beleg behauptet damit keine Zahlungsart und keine Frist, die niemand vereinbart hat. Die Begründungen stehen bei den Konstanten in `generate/profiles.ts`, nicht nur hier.

**Byte-Stabilität war nicht geschenkt.** Sie gilt jetzt auch für das PDF, und das erzwang zwei Dinge: eine feste Sortierung der Steuergruppen (die kam schon aus 05, hoher Satz zuerst) und ein deterministisches Erzeugungsdatum im PDF. Ohne beides hinge die Reproduzierbarkeit an der Eingabereihenfolge der Positionen bzw. an der Uhr — und ein Artefakt, das sich bei gleicher Eingabe unterscheidet, ist im GoBD-Kontext schwer zu verteidigen.

**Nachtrag — Review vom 03.08.2026.** Fünf Befunde, alle behoben (`scripts/check-spec06-fixes.ts`, 35 Checks; Details im Changelog). Sie lagen ausnahmslos dort, wo **weder KoSIT noch veraPDF hinsehen** — im Blatt und in den Metadaten:

- **Das PDF hatte keinen Seitenumbruch.** Ab 21 Positionen fehlte der Gesamtbetrag, ab 27 fehlten Positionen; alles wurde auf eine Seite gezeichnet, `y` lief ins Negative. Beide Prüftools blieben grün. Damit fiel genau das auseinander, was ZUGFeRD zusammenhalten soll: Bild und Daten. AK „Das menschenlesbare PDF stellt die Rechnung **vollständig** dar" galt faktisch nur für kurze Rechnungen.
- **Das XMP wurde Latin-1 kodiert** (pdf-lib schreibt String-Inhalte byteweise), obwohl XMP UTF-8 sein muss. Folge nicht nur „Müller" → „M?ller", sondern eine **umgangene Maskierung**: `ļ` (U+013C) passierte die Escaping-Funktion und wurde zum Byte `<`. Über den Weg ließ sich beliebiges XML in die Metadaten des archivierten Belegs schreiben. veraPDF meldete nichts.
- **Unzulässige XML-Zeichen** liefen bis in die Datei und scheiterten erst im KoSIT-Lauf mit `SXXP0003` — einer Meldung ohne Feld- und Zeichenangabe. Das AK verlangt einen klaren Fehler; die Prüfung deckte fehlende Felder ab, ungültige *Inhalte* nicht.
- **`wrap()` brach nur an Leerzeichen.** Eine 50-stellige Artikelnummer belegt 304 pt in einer 192 pt breiten Spalte und lief quer über Menge, Einzelpreis und Betrag.
- **Zeichen ohne Glyphe verschwanden lautlos.** `drawText` wirft nicht, es zeichnet `.notdef` — ein Beleg an einen chinesischen Kunden zeigte BT-44 gar nicht an, während das XML den Namen korrekt trug.

**Die Lehre daraus ist dieselbe wie bei 05, nur an anderer Stelle:** Die Fixtures heißen `Lieferant GmbH` und `Kunden AG Mitte` und haben ein bis zwei Positionen — reines ASCII, kurze Belege. Genau die beiden Achsen, auf denen alle fünf Befunde liegen, kamen im Prüfmaterial nicht vor. Byte-Stabilität kann so etwas nie zeigen: Die Ausgabe war stabil, nur stabil unvollständig. Ein Prüfmaßstab ist nur so gut wie die Eingaben, die man ihm vorlegt.

**Offen für 07, bewusst:** `invoices.spec_version` wird noch nicht geschrieben. Der Generator liefert den Wert je Dokument mit; der Schreibvorgang braucht die Formatwahl pro Rechnung, und die ist hier Out of Scope. Ebenso: Der PDF-Beleg zeigt derzeit die Rechnungsnummer als Platzhalter `RE-2026-0001`, weil die Vergabe zum Finalisieren gehört.
