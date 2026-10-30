# 13 — Kleinunternehmer-Modus & PDF-Rechnung

**Status:** ✅ (Code vollständig; verifiziert am 13.08.2026, `scripts/e2e-pdf-only.ts` am 29.10.2026 gegen den lokalen Stack grün — siehe Nachtrag am Ende. Die „offene Faktenfrage" unten ist **entschieden**: `E`, guidelines 019a. Befund B1 aus dem Verifikationslauf ist am 26.08.2026 behoben, siehe Changelog.)

## Ziel
Nach diesem Paket sind die beiden Fälle abgedeckt, in denen keine E-Rechnung entsteht oder entstehen muss (Guideline 011). Erstens ist der **Kleinunternehmer-Modus normativ nachgewiesen**: eine §-19-Rechnung ohne USt-Ausweis validiert mit dem korrekten Steuerkategorie-Code und Befreiungsgrund fehlerfrei gegen KoSIT — in beiden Formaten. Zweitens gibt es den zweiten Ausgabepfad **„sonstige Rechnung": dasselbe Beleg-PDF wie bei ZUGFeRD, nur ohne eingebettetes XML** — pro Rechnung wählbar, mit E-Rechnung als Default. Der PDF-Pfad hängt sich in dieselbe Finalisierungs-Maschinerie (07): gleiche gapless Nummer aus demselben Kreis, gleicher Snapshot, gleiche Archivierung, gleiche Unveränderbarkeit — nur mit veraPDF statt KoSIT als Gate.

## Abhängigkeiten
- **Spec 06** (Generator): liefert den PDF/A-3b-Builder und den CII-Serialisierer. 13 fügt dem Builder einen Modus ohne Anhang hinzu und ergänzt am CII-Mapping die Befreiungsfelder — es entsteht kein zweiter Generator.
- **Spec 07** (Finalisierung + Validierungs-Container): der PDF-only-Pfad ist ein Zweig **innerhalb** des dort gebauten gap-sicheren Flows, kein eigener. veraPDF läuft bereits im Container.
- **Spec 05** (`InvoiceDraft`, Steuer-Engine): erzwingt für Kleinunternehmer bereits 0 % und setzt den §19-Hinweis; 13 korrigiert ggf. den Kategoriecode und ergänzt die Ausgabepfad-Wahl im Formular.
- **Spec 04** (`is_small_business`, `small_business_note`): liefert Flag und Hinweistext; der Text wird hier zum Befreiungsgrund im XML.
- **Spec 08** (Storno): der Storno einer PDF-only-Rechnung muss demselben Pfad folgen.

## Offene Faktenfrage: `E` oder `Z` für § 19 (Pflicht-Klärung, kein Gedächtnis)
04/05/06 gehen aktuell von `tax_category = 'Z'` (zero rated) aus, Guideline 011 nennt `Z`/`AE`. Die UNTDID-5305-Liste kennt zusätzlich `E` (exempt from tax) mit Befreiungsgrund BT-120 (Freitext) bzw. BT-121 (VATEX-Code); die EN-16931-Regelgruppen BR-Z-* und BR-E-* stellen an beide **unterschiedliche** Anforderungen.

**Entschieden wird empirisch, nicht per Zitat:** Es werden beide Varianten derselben Kleinunternehmer-Fixture erzeugt und gegen KoSIT (Config `2026-01-31`, XRechnung 3.0.x **und** ZUGFeRD EN 16931) validiert. Die Variante, die fehlerfrei durchläuft, gewinnt; laufen beide durch, gewinnt `E` mit BT-120 (expliziter Befreiungsgrund statt „0 % Steuersatz", der fachlich etwas anderes aussagt). Das Ergebnis wird als Guideline **019a** nachgetragen (019 hält den Rest bereits fest); fällt es auf `E`, werden `guidelines.md` 011 sowie die betroffenen Zeilen in 05 (Steuer-Engine erzwingt `Z`) und 06 (Fixture `Z`/0 %) im selben Arbeitspaket angeglichen. Ohne diesen Nachweis gilt die Kleinunternehmer-Unterstützung als nicht erfüllt.

## Out of Scope
- **Reverse Charge (`AE`), innergemeinschaftliche Lieferung (`K`), Export (`G`), Nicht-Steuerbares (`O`)** → später. 013 klärt hier nur den §-19-Fall; Guideline 011 nennt `AE` als Beispiel, nicht als MVP-Umfang.
- **Empfang und Verarbeitung fremder E-Rechnungen** → nicht im Produkt (die Empfangspflicht gilt zwar auch für Kleinunternehmer, ist aber kein Feature dieser App).
- **Prüfung, ob der PDF-Pfad im Einzelfall rechtlich zulässig ist** (Empfängertyp, Betragsgrenze § 33 UStDV, Auslandsfall) → bewusst nicht. Die App weist auf die Konsequenz hin, entscheidet aber nicht über die Rechtslage des Nutzers.
- **Automatische Abschaltung des PDF-Pfads zur Vollpflicht 2028** → Backlog. Der Pfad läuft fachlich aus (011), das ist eine spätere Konfigurations-/Hinweisfrage.
- **Kleinbetragsrechnung mit reduziertem Pflichtfeldsatz (§ 33 UStDV)** → Backlog. Auch PDF-only-Rechnungen tragen hier den vollen Pflichtangabensatz.
- **Eigene Nummernkreise, eigener Status oder eigene Liste für PDF-Rechnungen** → nein, ausdrücklich. Gleicher Kreis, gleicher Status, gleiche Liste (09), gleiche Umsatzdefinition (018).

## Akzeptanzkriterien

### Kleinunternehmer (E-Rechnungs-Pfad)
- [x] Beide Kategoriecode-Varianten wurden erzeugt und gegen KoSIT validiert; die Reports **beider** Läufe liegen vor. Die gewählte Variante validiert **fehlerfrei** in XRechnung-CII **und** ZUGFeRD-EN-16931. — sechs Läufe statt vier (`E`+BT-120, `Z`+BT-120, `Z` ohne BT-120 × beide Formate), Rohberichte unter `out/spec13/`, reproduzierbar über `scripts/check-kleinunternehmer-kategorie.ts`.
- [x] Der Befreiungsgrund im XML stammt aus `small_business_note` (04) — kein zweiter, im Code hartkodierter §19-Text. Ist der Hinweistext leer, blockiert das Finalisieren mit klarer Meldung (statt XML ohne Befreiungsgrund zu erzeugen). — **Herkunft belegt** (DB-Test 5i, Fixture-Läufe). Die **Sperre** ist seit dem Review 03.09.2026 belegt und in `tests/mandatory-fields.test.ts` festgehalten: Ein leerer Hinweis — auch reiner Leerraum — blockiert **beide** Pfade, `erechnung` über BR-E-10 im CII-Serialisierer, `pdf_only` über § 14 Abs. 4 Nr. 8. Beide Meldungen entstehen vor dem RPC-Aufruf, es wird also keine Nummer gezogen; der DB-seitige Nachweis daran hängt weiter am E2E-Lauf (siehe `Umsetzung.md`).
- [x] Die Unterscheidung „keine Steuer erhoben" vs. „mit 0 % besteuert" liegt in **einer** Menge (`UNTAXED_CATEGORIES` in der Steuer-Engine) und steuert Beleg wie Pflichtangaben-Check gemeinsam. `Z` gehört nicht dazu: Satz und Betrag sind dort die Pflichtangabe, und BR-Z-10 verbietet den Hinweis (Review 03.09.2026, S1/S2).
- [x] Steueraufschlüsselung: **eine** Gruppe, Basis = Nettosumme, Steuerbetrag `0,00`, Kategoriecode wie entschieden, Steuersatz `0`. `total_tax = 0`, `total_gross = total_net` (Nachweis per `execute_sql`). — `13-pdf-only.test.sql` Abschnitt 5 (5d–5i).
- [x] Das Beleg-PDF weist **keine USt-Spalte und keinen USt-Betrag** aus, zeigt stattdessen den §19-Hinweis sichtbar unter den Summen. — **Befund B1 am 26.08.2026 behoben** (Commit `add48da`): `showsTax(totals)` in `pdf/build.ts` lässt Spalte und Steuerzeile nur entfallen, wenn **alle** Gruppen befreit sind; bei gemischten Sätzen bleibt der Beleg unverändert. Entschieden wurde für das Layout, nicht für eine Umformulierung des Kriteriums — „0,00 € Umsatzsteuer" liest sich wie „mit 0 % besteuert", und das ist § 19 gerade nicht. Nachgeprüft am erzeugten PDF (Textextraktion, 27.08.2026): `kleinunternehmer-e` ohne Spalte `USt.`, ohne Steuerzeile, mit § 19-Hinweis unter den Summen, Netto = Gesamt = 850,00 €; `einfach-19` und `gemischt-19-7` unverändert.
- [x] Guideline **019a** ist geschrieben (Kategoriecode mit Begründung + Report-Verweis); bei Ergebnis `E` sind 011, 05 und 06 angeglichen (inkl. Steuer-Engine und Fixtures). — `guidelines.md` 019a, 011 als überholt markiert, `SMALL_BUSINESS_CATEGORY = "E"` in `draft/schema.ts`, Fixture `kleinunternehmer-e`.

### Ausgabepfad „sonstige Rechnung" (PDF-only)
- [ ] Migration ergänzt `invoices.output_mode` (`erechnung` | `pdf_only`, Default `erechnung`, `not null`, Check-Constraint). Der Immutability-Trigger aus 01 schützt die Spalte nach dem Finalisieren wie jede andere.
- [ ] Die Wahl passiert **pro Rechnung im Formular** (05), vorbelegt mit E-Rechnung, mit einem Satz Erklärung. Sie ist nur im Entwurf änderbar.
- [ ] Der PDF-only-Pfad erzeugt **PDF/A-3b mit demselben Builder** wie 06 — es entfallen ausschließlich XML-Einbettung, `/AF`-Eintrag, `AFRelationship` und das ZUGFeRD-XMP-Extension-Schema. Layout, Fonts, OutputIntent, Beträge sind identisch.
- [ ] **Gate-Ersetzung, explizit:** Für `pdf_only` entfällt das KoSIT-Gate; an seine Stelle treten **veraPDF (PDF/A-3b fehlerfrei)** und der Pflichtangaben-Check (§ 14 UStG: Verkäufer, Käufer, Nummer, Datum, Leistungsbeschreibung, Entgelt, Steuerbetrag bzw. Befreiungshinweis, Steuernummer/USt-IdNr.). Kein Pfad finalisiert ohne Gate. `rules/invoicing.md` benennt diese Ausnahme ausdrücklich (sonst widerspricht 13 der Regel „kein Bypass").
- [ ] **Gap-Sicherheit gilt unverändert:** scheitert veraPDF oder der Pflichtangaben-Check im Preflight, wird **keine Nummer gezogen** (`invoice_counters.last_value` unverändert, Nachweis).
- [ ] Archiviert wird genau **eine** Datei (PDF). Es entsteht **kein** XML-Artefakt und kein leerer Storage-Platzhalter.
- [ ] Das Finalisieren-Modal (07) benennt bei `pdf_only` zusätzlich, dass keine E-Rechnung entsteht — in einem Satz, ohne Rechtsberatung.
- [ ] **Storno** (08) einer PDF-only-Rechnung erbt `output_mode` vom Original und läuft durch denselben Pfad: PDF-Storno ohne XML, eigene Nummer, negierte Beträge.
- [ ] **Liste/Detail (09):** PDF-only-Rechnungen erscheinen normal in der Liste (kein eigener Status, keine eigene Ansicht) und sind in der Detailansicht als „ohne XML" gekennzeichnet; angeboten wird dort nur der PDF-Download, nie ein toter XML-Button. Der Sammel-Download liefert für diese Rechnungen nur das PDF.
- [ ] **Umsatz (12/018):** PDF-only-Rechnungen zählen wie jede andere nicht-Entwurf-Rechnung — keine Sonderbehandlung, kein Filter.
- [ ] Kombination **Kleinunternehmer + PDF-only** funktioniert (der häufigste reale Fall) und ist verifiziert.
- [ ] `npm run typecheck`, `npm run build`, `npm run lint` grün.

## Tasks
1. **Context7 (Pflicht):** UNTDID-5305-Kategoriecodes und die EN-16931-Regelgruppen BR-E-* vs. BR-Z-* (welche Pflichtfelder je Kategorie: BT-120/BT-121, Steuersatz), Abbildung des Befreiungsgrunds in CII (`ApplicableTradeTax` → `ExemptionReason`/`ExemptionReasonCode`), sowie PDF/A-3b **ohne** eingebettete Datei (XMP ohne ZUGFeRD-Extension, kein `/AF` — bestätigen, dass das konform bleibt). Nichts aus dem Gedächtnis.
2. **Kleinunternehmer-Nachweis:** Fixture aus 06 in beiden Kategorie-Varianten erzeugen, KoSIT über beide × beide Formate laufen lassen, Reports sichern, Entscheidung treffen.
3. **Guideline 019a** nachtragen; bei Ergebnis `E`: Steuer-Engine (05) und Fixtures (06) angleichen, Migration nur falls ein Check-Constraint auf `tax_category` das erfordert.
4. **CII-Mapping ergänzen** (06er Serialisierer): Befreiungsgrund aus `small_business_note`, harter Fehler bei leerem Grund, wenn die gewählte Kategorie ihn verlangt.
5. **Migration `output_mode`** auf `invoices` (Default `erechnung`, Check, `not null`), Typen via MCP neu generieren, `get_advisors`.
6. **PDF-Builder-Modus** (`attachXml: false`): XML-Einbettung, `/AF`, `AFRelationship` und ZUGFeRD-XMP-Extension überspringen; identisches Layout. Ein Schalter, kein zweiter Codepfad.
7. **Finalisierungs-Verzweigung** (07er Route Handler): `output_mode` bestimmt Erzeugung, Gate (KoSIT vs. veraPDF + Pflichtangaben-Check) und Archivierung. Preflight-Reihenfolge und Gap-Sicherheit bleiben unverändert.
8. **Pflichtangaben-Check** (`src/lib/invoice/mandatory-fields.ts`): reine Funktion über `InvoiceDraft` + Verkäufer-Snapshot, liefert fehlende Felder als Liste. Unit-getestet, wird im Gate und im Formular-Banner genutzt.
9. **UI:** Ausgabepfad-Wahl im Formular (05), Hinweis im Finalisieren-Modal (07), Kennzeichnung + Download-Anpassung in der Detailansicht (09).
10. **Verifikation** nach `rules/verification.md`, Typ „E-Rechnung-Erzeugung" + „Schema/RLS".

## Validation
- **Kategorie-Entscheid:** vier KoSIT-Läufe (`E`/`Z` × XRechnung/ZUGFeRD) — Reports vollständig zeigen, nicht zusammenfassen. Entscheidung mit Begründung in 019a und im Debrief.
- **Kleinunternehmer-Beleg:** Rechnung mit `is_small_business` finalisieren → `execute_sql`: `total_tax = 0`, `total_gross = total_net`, `tax_breakdown` mit einer Gruppe und dem gewählten Code; extrahiertes XML enthält den Befreiungsgrund aus `small_business_note`; PDF zeigt keinen USt-Betrag, aber den §19-Hinweis.
- **Fehlender Befreiungsgrund:** Hinweistext leeren (DB-seitig) → Finalisieren scheitert mit klarer Meldung, **keine** Nummer gezogen.
- **PDF-only Happy Path:** Entwurf mit `output_mode = 'pdf_only'` finalisieren → veraPDF-Report fehlerfrei zeigen; im Storage liegt genau **eine** Datei; `number` gapless gesetzt; PDF enthält **kein** eingebettetes XML (Struktur-Dump zeigt kein `/AF`, kein `/EmbeddedFiles`).
- **Gate greift:** PDF-only-Entwurf mit fehlender Pflichtangabe (z. B. Steuernummer im Profil leer) → Abbruch mit Feldliste, `invoice_counters.last_value` unverändert; danach gültige Finalisierung → erwartete nächste Nummer, keine Lücke.
- **Kein stiller Bypass:** E-Rechnungs-Entwurf mit absichtlich ungültigem XML → scheitert weiterhin am KoSIT-Gate (Nachweis, dass 13 das bestehende Gate nicht aufgeweicht hat).
- **Storno:** PDF-only-Rechnung stornieren → Storno-Beleg ist ebenfalls PDF-only, eigene Nummer, negierte Beträge, Original `cancelled`.
- **Kombination:** Kleinunternehmer **und** `pdf_only` → PDF ohne USt, ohne XML, veraPDF grün.
- **Liste/Detail:** PDF-only-Rechnung in der Liste sichtbar; Detailansicht kennzeichnet „ohne XML" und bietet keinen XML-Download; Sammel-ZIP enthält für sie nur das PDF.
- **Umsatz:** PDF-only-Rechnung taucht in `revenue_totals` auf wie jede andere (018).
- **Immutability/RLS:** `output_mode` nach dem Finalisieren ändern → `42501`; zweiter Mandant sieht Rechnung und Artefakt nicht.
- **Visual Verification Loop** (`browser-use --headed`, Light + Dark): Ausgabepfad-Wahl im Formular (beide Zustände), Finalisieren-Modal mit PDF-only-Hinweis, Kleinunternehmer-Beleg als helles Blatt, Detailansicht mit „ohne XML", Fehlerzustand des Pflichtangaben-Checks.
- **Advisors:** `get_advisors` ohne neue Findings.
- **Build-Gate:** `npm run typecheck`, `npm run build`, `npm run lint` grün — Ausgabe zeigen.
- Danach die Checkliste aus `rules/verification.md` durchlaufen.

## Relevante Rules/Skills
- `rules/invoicing.md` — KOSIT als Pflicht-Gate **mit der hier eingeführten, ausdrücklich benannten Ausnahme** für `pdf_only` (veraPDF + Pflichtangaben-Check statt KoSIT); Nummernkreis gilt für beide Pfade; Unveränderbarkeit unverändert.
- `rules/code-conventions.md` — ein Builder mit Schalter statt zweitem Codepfad, keine Rechenlogik im Generator, reine Funktionen für den Pflichtangaben-Check.
- `rules/design-system.md` — Beleg als helles Blatt, `tabular-nums`, deutsche Notation, Finalisieren-Modal mit expliziter Konsequenz.
- `rules/security.md` — Artefakte mandantengetrennt, Signed URLs server-seitig, keine PII/Beträge in Logs.
- `rules/verification.md` — Typ „E-Rechnung-Erzeugung" (KoSIT-/veraPDF-Ausgabe zeigen) + „Schema/RLS".
- `guidelines.md` 011 (Kleinunternehmer-Modus + zweiter Ausgabepfad, Kostenrahmen: darf den E-Rechnungs-Pfad nicht verkomplizieren), **019** (Ausgabepfad pro Rechnung, PDF/A-3b ohne Anhang, veraPDF + Pflichtangaben statt KoSIT), **019a** (Kategoriecode — hier zu entscheiden), 009 (Container als Gate), 007 (Nummernkreis), 018 (Umsatzdefinition — PDF-only zählt normal).
- Context7 MCP — Pflicht bei UNTDID 5305, BR-E-*/BR-Z-*, Befreiungsgrund im CII, PDF/A-3b ohne Anhang.

## Debrief
_Nach Abschluss ausfüllen._ Was hat länger gedauert als gedacht, welche Annahme war falsch, was gehört daraus in `learning.md` oder `guidelines.md`?

## Nachlese — Review 03.09.2026

Die Sicherheitsarchitektur hat gehalten: kein Bypass (`finalizeInvoice` committet erst nach `preflight.ok`, `validateAll` hat für `pdf_only` keinen Zweig ohne Prüfung), `assertValidatorReady` scheitert geschlossen und prüft veraPDF ausdrücklich mit, `validatePdfA` verlangt ein explizites `PASS`, `output_mode` steckt im Fingerabdruck, und der Download-Handler weist `?format=xrechnung` für `pdf_only` **server-seitig** ab — nicht nur die Oberfläche.

Zwei echte Defekte, beide an derselben Stelle: Der Code behandelte **alle** befreiten Kategorien wie § 19, begründet ist das nur für `E`.

**S1 — `pdf_only` war für `Z`, `AE`, `K`, `G` eine Sackgasse.** `checkMandatoryFields` verlangte für jede Kategorie aus `EXEMPT_CATEGORIES` einen Befreiungsgrund; `exemptionReasonFor` liefert ihn ausschließlich für `E` bei aktivem Kleinunternehmer-Modus. Das Gate forderte also ein Feld, das das System nicht befüllen kann — und schickte den Nutzer über `source: "seller"` in Stammdaten, die es dort nicht gibt. Bei `Z` war es zusätzlich in sich widersprüchlich: **BR-Z-10 verbietet** genau den Hinweis, den § 14 hier verlangte. Dieselbe Rechnung ging als E-Rechnung glatt durch — exakt die Inkonsistenz, die `mandatory-fields.ts` beim Leistungszeitpunkt ausdrücklich vermeiden will.

**S2 — ein Beleg, der über die Umsatzsteuer gar nichts sagte.** `showsTax` ließ Spalte und Steuerzeile entfallen, sobald alle Gruppen befreit waren. Für `Z` ist `0 % / 0,00 €` aber die zutreffende Aussage, und weil für `Z` kein Befreiungsgrund gedruckt wird, trug das Blatt am Ende weder Spalte noch Betrag noch Hinweis — während das eingebettete XML die Gruppe `Z` mit 0 % führte. Gegen die echten Validatoren gemessen war dieser Beleg erzeugbar: KoSIT hielt ihn in **beiden** Formaten für gültig, veraPDF ebenso.

**Erreichbarkeit:** Formular und Import-Adapter erzeugen heute nur `S` oder `E`. Über PostgREST schon: `invoice_items_tax_category_valid` lässt alle acht Codes zu, und `invoice_items_all` schränkt weder auf `draft` noch auf Kategorien ein — dieselbe Klasse wie am 26.07.2026 („App-Validierung ist über PostgREST immer umgehbar").

**Behoben** durch **eine** neue Menge in der Steuer-Engine: `UNTAXED_CATEGORIES` = {`E`, `AE`, `K`, `G`} beantwortet „wird hier überhaupt Steuer erhoben?" und steuert seitdem Pflichtangaben-Check, USt-Spalte und die Beschriftung der Steuerzeile gemeinsam. `EXEMPT_CATEGORIES` bleibt daneben für die andere Frage — für welche Kategorien ein Befreiungsgrund überhaupt *vorgesehen* ist. `AE`/`K`/`G` bleiben blockiert (ein Beleg ohne vorgeschriebenen Hinweis wäre unvollständig), sagen aber jetzt, dass die Kategorie noch nicht unterstützt wird, statt in die Stammdaten zu zeigen.

Am erzeugten Blatt nachgemessen (Textextraktion): `einfach-19` und `gemischt-19-7` unverändert, `kleinunternehmer-e` weiterhin ohne USt-Spalte und ohne Steuerzeile (Befund B1 vom 26.08. bleibt eingelöst), `Z` neu mit „Umsatzsteuer 0 % auf 850,00 € · 0,00 €".

**S4 — `scripts/check-pdf-only.ts` läuft ab jetzt in der CI**, im Job `einvoice-fixtures`, weil es Java und veraPDF braucht. Es prüft die Bedingung, unter der es den zweiten Ausgabepfad überhaupt geben darf.

**S3 — `supabase/tests/13-pdf-only.test.sql` läuft seit dem 06.09.2026 in der CI** (PR #16), als eigener Schritt im Job `db`. Die Bestandsaufnahme, die dafür alle bis dahin ungenutzten SQL-Skripte einmal laufen ließ, hat das Skript **grün** angetroffen: Es war intakt und nur ungeschützt — die unterstellten Remote-Voraussetzungen (Storage, pg_cron) braucht es nicht, das Gate-Secret setzt der Job ohnehin. Damit sind alle 13 Skripte unter `supabase/tests/` an eine Pipeline gebunden.

**Offen und dokumentiert:** `scripts/e2e-pdf-only.ts` ist nach wie vor nie gelaufen (S5); die Entscheidung darüber steht in `Umsetzung.md`. Solange sie offen ist, bleibt Spec 13 auf 🚧. _(Erledigt am 29.10.2026, siehe unten.)_

## Nachtrag — E2E am 29.10.2026 (S5 erledigt)

**Gegen den lokalen Stack gelaufen, nicht gegen die Entwicklungsinstanz.** Das löst den Preis aus `Umsetzung.md` auf: Die festgeschriebenen Testbelege liegen in einer Datenbank, die `supabase db reset` wieder leert, und beide Nutzerschritte entfallen. Das Gate-Secret setzt das lokale Startskript passend zur Zeile in `private.gate_secrets`. Das Passwort der Testkonten wird je Lauf zufällig über die Admin-API gesetzt und nur als Prozessvariable an das Skript gereicht. Kein Wert lief durch Shell oder Transkript.

**Ergebnis:** `SPEC-13-E2E GRÜN`, 49 Prüfungen. Drei abgewiesene Versuche (Pflichtangabe, § 19 ohne Hinweis, E-Rechnung ohne BT-49 an KoSIT) verbrennen keine Nummer: Der Nummernkreis stand bei 0008, danach folgten PDF-only 0009, Kleinunternehmer 0010 und Storno 0011. Im Storage liegt genau ein PDF ohne `/EmbeddedFiles`, `/AF` und `AFRelationship`. Der XML-Download antwortet mit 404 und Begründung, ein fremder Mandant bekommt 404. Der Storno erbt `pdf_only` und negiert die Beträge (−238). Das ZIP enthält nur das PDF, der Umsatz steigt um drei Belege bzw. +200 netto, `output_mode` bleibt über PostgREST unveränderbar.

**Zwei Testfälle geschärft** — das Gate war dicht, aber sie prüften nicht, was ihr Name sagt:
- **Fall 1** ließ Straße, PLZ und Ort weg. Dann bricht schon `assertProfileRequirements` im Generator an BT-52/BT-53 ab, und der Pflichtangaben-Check nach § 14 — der Ersatz für KoSIT, um den es geht — läuft nie. Jetzt fehlt nur die Straße (nach EN 16931 optional, nach § 14 Pflicht), und das Skript verlangt, dass das Werkzeug `pflichtangaben` sie meldet.
- **Fall 3** hatte keine Leitweg-ID, scheiterte also ebenfalls vor KoSIT an BT-10. Das Suchmuster `XRechnung` hielt das für grün. Jetzt ist BT-10 gesetzt, und das Skript verlangt eine fehlgeschlagene Prüfung mit `engine === "kosit"`. KoSIT meldet „Buyer electronic address MUST be provided“.

**Beobachtung, kein Befund:** Fehlen mehrere Angaben zugleich, nennt die Meldung zuerst nur die der EN-16931-Vorprüfung. Die Straße meldet erst der nächste Versuch. Das Gate bleibt dicht, nur die Liste ist nicht auf einmal vollständig.

**Visual Loop nachgeholt:** Am 13.08. wurde bewusst nichts festgeschrieben. Die Detailansicht des festgeschriebenen Kleinunternehmer-Belegs (RE-2026-0010) ist jetzt in Light und Dark geprüft: „Ausgabe: Sonstige Rechnung (nur PDF)“, der Hinweis „kein XML … veraPDF und Pflichtangaben-Check statt KoSIT“, und das Herunterladen-Menü bietet unter „Archiviertes Dokument (ohne XML)“ nur „Rechnung (PDF)“ an. Das Blatt ist hell und trägt den § 19-Hinweis ohne USt-Zeile.

**Nebenbei bestätigt:** Die Ratenbegrenzung des Finalisierens greift. Drei Läufe direkt hintereinander bekamen HTTP 429 mit Wartezeit, eine Nummer wurde dabei nicht vergeben.
