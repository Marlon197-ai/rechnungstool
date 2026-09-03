# 12 — Dashboard & Umsatz-Ansicht

**Status:** ✅

## Ziel
Nach diesem Paket beantwortet die App die zwei Fragen, für die man sie morgens öffnet: „Wie steht es gerade?" und „Wie entwickelt sich der Umsatz?". `/dashboard` ist die Landeseite mit Kennzahlen im aktiven Zeitraum (Nettoumsatz, enthaltene USt, Anzahl Rechnungen, Delta gegenüber dem Vorzeitraum), einem kompakten Umsatzverlauf und den letzten Rechnungen — plus der Primäraktion „Neue Rechnung". `/umsatz` ist die eigene Seite mit dem großen Chart: Balken je Periode, Vorzeitraum als gedämpfte Vergleichsserie, darunter die Zahlen je Periode als Tabelle. Beide Seiten teilen sich den Zeitfilter mit der Rechnungsliste (09) und zeigen ausschließlich Daten des aktiven Mandanten.

## Abhängigkeiten
- **Spec 09** (Rechnungsliste): liefert das URL-Param-Modul für den Zeitfilter (`von`/`bis`/Preset), das 12 unverändert konsumiert — der Filter-State ist geteilt, nicht nachgebaut (`rules/design-system.md`). Außerdem die Zielrouten der letzten Rechnungen (Entwurf → Editor, sonst → Detail).
- **Spec 07/08**: erst mit Finalisierung und Storno existieren die Zustände, die die Umsatzdefinition unterscheidet. Ohne 08 ist der Storno-Fall nicht verifizierbar.
- **Spec 03** (Shell): `/dashboard` und `/umsatz` ersetzen die dortigen Platzhalter; `/` leitet weiterhin auf `/dashboard`.
- **Spec 01** (Schema): `invoices.total_net/total_tax/total_gross` (`numeric(14,2)`), `issue_date date`, Index `invoices_org_issue_idx (organization_id, issue_date)`, `status`-Enum.

## Umsatzdefinition (verbindlich, Guideline 018)
Der Umsatz ist **die Summe von `total_net` über alle Rechnungen mit `status <> 'draft'`**, aggregiert über `issue_date` (013).

- **Nicht** `status = 'finalized'`: Beim Storno wechselt das Original auf `cancelled`, während der Storno-Beleg als eigene Rechnung `finalized` mit negativen Beträgen bleibt (010). Ein Filter auf `finalized` würde das Original herausnehmen, den negativen Gegenbeleg aber behalten — der Umsatz würde doppelt gemindert.
- Stornos verrechnen sich damit **netto in der Periode ihres eigenen `issue_date`**. Storniert man im Januar 2027 eine Rechnung aus 2026, bleibt die 2026er-Zahl unverändert und der Abzug erscheint 2027. Das ist gewollt: rückwirkend veränderliche Perioden wären mit GoBD-Disziplin unvereinbar.
- **Entwürfe zählen nie** (017).
- Hauptgröße ist **netto**; `total_tax` wird als eigene Kennzahl daneben ausgewiesen, nie in den Umsatz addiert.
- Dieselbe Definition gilt für die Kennzahlen der Rechnungsliste (09) — es gibt genau eine Umsatzquelle, nämlich die SQL-Funktionen aus diesem Paket.

## Out of Scope
- **Zahlungsstatus, offene Posten, Fälligkeiten, Mahnwesen** → nicht im Produkt. Zahlungen sind out of scope, deshalb gibt es auch kein Grün (`rules/design-system.md`).
- **Auswertungen nach Kunde, Position, Steuersatz oder Land** → Backlog. Hier nur die Zeitachse.
- **CSV-/Excel-Export der Umsatzzahlen** → Backlog. Der Export in 09 betrifft Rechnungsdateien, nicht Auswertungen.
- **Umschalter Rechnungs-/Leistungs-/Zahldatum** → bewusst ausgeschlossen (013). `service_date` wird erfasst, aber nicht aggregiert.
- **Prognosen, Zielwerte, Vorjahresvergleich über mehr als einen Vorzeitraum** → Backlog.
- **Mehrwährung** → EUR fest (Backlog).
- **Rechnungsliste, Detailansicht, Downloads** → 09. Das Dashboard zeigt eine Kurzliste und verlinkt dorthin, es baut keine zweite Tabelle mit eigener Logik.
- **Import-Zustände im Dashboard** (laufende/fehlgeschlagene Jobs) → 10/11.

## Akzeptanzkriterien

### Aggregation (Datenbank)
- [x] Migration legt `public.revenue_series(p_from date, p_to date, p_bucket text)` und `public.revenue_totals(p_from date, p_to date)` an, beide `security invoker` mit fixiertem `search_path` — RLS des aufrufenden Nutzers greift unverändert.
- [x] Beide Funktionen filtern `status <> 'draft'`, aggregieren über `issue_date` und summieren `total_net`, `total_tax`, `total_gross` sowie `count(*)`. Kein Betrag wird in JS/TS nachgerechnet, keine Rechnungszeile wird zum Aggregieren in den Client geladen.
- [x] `revenue_series` liefert **lückenlose** Perioden über `generate_series` — Perioden ohne Rechnung erscheinen mit `0`, nicht als fehlender Punkt.
- [x] Bucket-Ableitung aus der Zeitraumlänge: **≤ 31 Tage → Tag**, **≤ 26 Wochen → Woche**, sonst **Monat**. Die Ableitung liegt in genau einer Funktion im TS-Code und ist unit-getestet (Grenzen 31/32 Tage, 182/183 Tage) — seit dem Review 03.09.2026 in `tests/revenue.test.ts` und damit in `npm test`, nicht mehr nur im Skript (S5).
- [x] Der Zeitraum ist **nach oben begrenzt**: `MAX_RANGE_DAYS` = 3.653 Tage (GoBD-Aufbewahrungsfrist, als Monatsachse 120 Perioden), gekappt wird das Anfangsdatum. `revenue_series` hat zusätzlich einen eigenen, weiter gefassten Riegel (4.018 Tage). Ohne beides erzeugte ein freier Zeitraum bis `9999-12-31` 119.988 Perioden (Review 03.09.2026, S1).
- [x] Datumsangaben aus der URL werden **kalendarisch** geprüft, nicht nur auf ihr Format: `2026-13-45` und `0001-01-01` fallen auf den Default zurück, statt in Postgres `22008`/`22009` auszulösen (Review 03.09.2026, S2).
- [x] Der Vorzeitraum ist das unmittelbar vorangehende, **gleich lange** Fenster (`von - (bis - von + 1 Tag)` … `von - 1 Tag`) und wird mit denselben Funktionen und demselben Bucket geholt.
- [x] `get_advisors` meldet keine neuen Security-Findings (insbesondere kein `function_search_path_mutable`).

### `/dashboard`
- [x] KPI-Zeile im aktiven Zeitraum: **Nettoumsatz**, **enthaltene USt**, **Anzahl Rechnungen** (nicht-Entwurf), jeweils mit **Delta in % zum Vorzeitraum** (Auf-/Abwärts-Indikator, neutral eingefärbt — kein Grün/Rot-Ampelmuster). Beträge in deutscher Notation mit `tabular-nums`.
- [x] Delta bei Vorzeitraum-Umsatz `0`: kein `Infinity`, kein `NaN` — es wird „—" bzw. „kein Vorzeitraum" angezeigt.
- [x] Kompakter Umsatzverlauf (Mini-Chart, gleiche Datenquelle wie `/umsatz`) mit Link „Umsatz ansehen" → `/umsatz` **unter Mitnahme des aktiven Zeitfilters** (gleiche URL-Params).
- [x] Liste der **letzten 8 Rechnungen** (nach `issue_date` desc, inkl. Entwürfe, Status als Punkt + Label): Klick auf Entwurf → Editor (05), Klick auf finalisiert/storniert/Storno → Detailansicht (09). Kein Bulk, keine Filter, keine Sortierung — die vollständige Liste ist 09.
- [x] Primäraktion **„Neue Rechnung"** sichtbar ohne Scrollen.
- [x] Empty State für den frischen Account: keine KPI-Kacheln mit „0,00 €"-Rauschen, sondern ein eigener Zustand mit Text und nächster Aktion.

### `/umsatz`
- [x] Zeitfilter identisch zu 09 (Presets Heute/Woche/Monat/Jahr als Segmented Control + freier Zeitraum), Default **laufendes Jahr**, State in der URL — Reload und Deep-Link stellen denselben Zustand her.
- [x] Chart: **Balken je Periode** (Nettoumsatz), Gradient-Fill, gedämpftes Grid, weiche Achsen; deutsche Notation an Achse und Tooltip. Perioden mit `0` sind als leere Periode sichtbar.
- [x] **Vergleich zum Vorzeitraum** als gedämpfte Sekundärserie, per Toggle an-/abschaltbar (Zustand in der URL), mit Legende. Der Tooltip zeigt beide Werte plus die Differenz.
- [x] Negative Perioden (Storno-Überhang) werden korrekt **unter der Nulllinie** gerendert; die Achse skaliert entsprechend.
- [x] KPI-Zeile wie im Dashboard (Netto, USt, Anzahl, Delta), passend zum Filter.
- [x] Tabelle „Umsatz je Periode" unter dem Chart: Periode, Netto, USt, Brutto, Anzahl — Summenzeile am Ende, `tabular-nums`, Werte stimmen exakt mit dem Chart überein.
- [x] Empty State für leeren Zeitraum („keine Rechnungen in diesem Zeitraum") — kein leerer Chart-Rahmen ohne Erklärung.

### Übergreifend
- [x] **Storno-Verrechnung nachgewiesen:** Original und Storno im **selben** Bucket → Periode auf `0`; Original und Storno in **verschiedenen** Buckets → erste Periode unverändert, zweite negativ.
- [x] **RLS:** ein zweiter Mandant/Nutzer sieht ausschließlich seine eigenen Zahlen; direkter Funktionsaufruf mit fremdem Kontext liefert leer, nicht fremde Summen.
- [x] **Kleinunternehmer** (13, `total_tax = 0`): USt-Kennzahl zeigt `0,00 €` und keinen Fehler — keine Sonderlogik nötig.
- [x] Keine Beträge, keine Käufernamen, keine Mandanten-IDs in Logs (`rules/security.md`).
- [x] Visual Verification (Light **und** Dark): Dashboard gefüllt/leer, `/umsatz` gefüllt/leer, Vergleich an/aus, Chart mit negativer Periode, Tooltip, Hover/Focus auf Filter und Toggle, Ladezustand, Fehlerzustand.
- [x] `npm run typecheck`, `npm run build`, `npm run lint` grün.

## Tasks
1. **Context7 (Pflicht):** Recharts-Kompatibilität mit React 19 / Next 16 (Client-Component-Grenze, `"use client"`, SSR/Hydration) und die aktuelle API für Balken mit Gradient-Fill, zweiter Serie, Tooltip. Ergänzend: Supabase-RPC-Aufruf typisiert aus Server Components, `security invoker` + `search_path` bei SQL-Funktionen. Nichts davon aus dem Gedächtnis ableiten.
2. **Migration `revenue_functions`:** `revenue_series` und `revenue_totals` wie oben, inkl. `generate_series`-Auffüllung und `date_trunc` je Bucket. Typen anschließend via MCP neu generieren (`src/lib/supabase/types.ts`).
3. **Umsatz-Datenschicht** (`src/lib/revenue/`): Bucket-Ableitung aus dem Zeitraum, Vorzeitraum-Berechnung, typisierte RPC-Wrapper, Delta-Berechnung inkl. Nullfall. Reine Funktionen, unit-getestet — hier liegt die einzige Rechenlogik außerhalb der DB (Delta, Periodenlängen), Beträge selbst kommen fertig aus SQL.
4. **Guideline 018** in `guidelines.md` eintragen (Umsatzdefinition), 017 als „präzisiert durch 018" markieren, Kennzahl-Formulierung in `specs/09-rechnungsliste-export.md` angleichen.
5. **`/umsatz`** (Server Component): Filter aus den URL-Params (Modul aus 09), beide Serien laden, Chart als Client Component mit Props, Vergleichs-Toggle, KPI-Zeile, Periodentabelle, Empty State.
6. **`/dashboard`** (Server Component): KPI-Zeile, Mini-Chart (dieselbe Datenschicht), letzte 8 Rechnungen, „Neue Rechnung", Empty State für den frischen Account.
7. **Verifikation** nach `rules/verification.md`, Typ „Schema/RLS" + „UI-Komponente".

## Validation
- **Numerische Gegenprobe:** Testdaten über mehrere Monate anlegen (Entwürfe, finalisierte, ein Storno-Paar). Manuell gerechnete Referenzsumme gegen `revenue_totals` und gegen die UI-Kennzahl stellen — alle drei identisch, auf den Cent. Ausgabe zeigen.
- **Entwürfe:** Entwurf mit hohem Betrag anlegen → keine Kennzahl und keine Chart-Periode ändert sich.
- **Storno:** (a) Original und Storno im selben Monat → Monat `0,00 €`. (b) Original Dezember, Storno Januar → Dezember unverändert, Januar negativ, Balken unter der Nulllinie. Beides per SQL und in der UI geprüft.
- **Buckets:** Zeiträume von 31, 32, 182, 183 und 400 Tagen durchspielen → Tag/Woche/Woche/Monat/Monat, Periodenzahl stimmt, keine Lücken.
- **Vorzeitraum:** Preset „Jahr" → Vergleich ist das Vorjahr in gleicher Länge; freier Zeitraum von 17 Tagen → Vergleich sind die 17 Tage davor. Delta gegen Handrechnung.
- **Nullfall:** Zeitraum ohne Vorperiodendaten → Delta „—", kein `NaN`/`Infinity` im DOM.
- **RLS:** zweiter Mandant → eigene Zahlen; `select * from revenue_totals(...)` im fremden Kontext liefert Nullwerte/leer, nie fremde Summen. Nachweis mit beiden Kontexten.
- **Empty States:** frischer Account (`/dashboard`) und leerer Zeitraum (`/umsatz`) zeigen ihren jeweiligen Zustand.
- **Advisors:** `get_advisors` (security + performance) ohne neue Findings.
- **Visual Verification Loop** (`browser-use --headed`, Light + Dark) über alle oben gelisteten Zustände; Screenshots gegen `rules/design-system.md` (Farben, Radien, Motion, Elevation, `tabular-nums`) — Abweichungen benennen, nicht wegrunden.
- **Build-Gate:** `npm run typecheck`, `npm run build`, `npm run lint` grün — Ausgabe zeigen.
- Danach die Checkliste aus `rules/verification.md` durchlaufen.

## Relevante Rules/Skills
- `rules/design-system.md` — Umsatz-Ansicht als eigene Seite mit hochwertigem Chart (Gradient-Fill, weiche Achsen, gedämpftes Grid), Zeitfilter geteilt mit dem Dashboard, `tabular-nums` bei jedem Betrag, Status als Punkt + Label, Empty States, deutsche Notation, kein Grün.
- `rules/invoicing.md` — Beträge deterministisch mit Decimal, nie Float; Entwürfe sind kein Umsatz; Storno ist ein eigener Beleg mit negativen Beträgen.
- `rules/security.md` — RLS pro Mandant auch bei SQL-Funktionen (`security invoker`, fixierter `search_path`), keine PII/Beträge in Logs, kein Service-Role-Key im Client.
- `rules/verification.md` — Typ „Schema/RLS" + „UI-Komponente".
- `guidelines.md` — **018** (Umsatzdefinition), 013 (`issue_date` als Aggregationsdatum), 017 (eine Liste, Kennzahlen ohne Entwürfe), 010 (Storno als eigene Rechnung), 012 (Mandanten-Scope).
- Context7 MCP — Pflicht bei Recharts/React 19, Supabase-RPC-Typisierung und SQL-Funktions-Sicherheit.

## Debrief

**Die Hälfte des Pakets stand schon.** `revenue_totals` und Guideline 018 waren mit Spec 09 entstanden, weil die Liste dieselbe Zahl braucht — die Spec beschreibt beide Funktionen als neu. Zu bauen war deshalb nur die Zeitachse. Das hat eine Entscheidung erzwungen, die die Spec offenließ: `getRevenueTotals` lag in `lib/invoice/queries.ts` und wurde mit einem `InvoiceFilter` aufgerufen, während 12 einen nackten Zeitraum braucht. Zwei Hüllen um dieselbe SQL-Funktion wären zwei Stellen gewesen, an denen die Definition auseinanderlaufen kann; die Hülle ist deshalb nach `lib/revenue/queries.ts` gewandert, und 09 ruft sie mit seinem Filter als optionalem Argument.

**Die teuerste Entscheidung war, nicht zu glätten.** Bis dahin gab eine fehlgeschlagene Abfrage `0,00 €` zurück. Das sieht aus wie ein umsatzfreier Monat — der Nutzer hat keine Möglichkeit, das eine vom anderen zu unterscheiden, und trägt eine falsche Zahl weiter. Seitdem wirft die Datenschicht, und `(app)/error.tsx` fängt es sichtbar ab. Der Preis: Die Rechnungsliste aus 09 zeigt bei einem Ausfall der Kennzahlen jetzt eine Fehlerseite statt einer Liste mit Nullen. Das ist die richtige Seite des Handels, aber es ist einer.

**Zwei Prüfungen waren falsch gestellt, beide aus derselben Familie wie am 31.07.** Die eine suchte nach dem Wort „Vorzeitraum" — und fand den Schalter „Vorzeitraum vergleichen", war also im ausgeschalteten Zustand gar nicht grün zu bekommen; sie sucht jetzt den Legendeneintrag mit dem Zeitraum in Klammern. Die andere ist die schwerere: In `12-umsatz.test.sql` standen die Vergleiche zunächst als `<>`. Fehlt die erwartete Periode, ist die Variable NULL, `NULL <> 200` ergibt NULL, die `if`-Bedingung greift nicht — **grün, obwohl die Zeile fehlt**. Alle Vergleiche stehen jetzt als `is distinct from`, und dass das den Unterschied macht, belegt eine eigene Abfrage (`<>` → NULL, `is distinct from` → true) statt einer Behauptung.

**Ein echter Befund in der Oberfläche, und er kam aus dem Test.** Der Leerzustand hing an `hasRevenue(aktuell) || hasRevenue(vorzeitraum)`. Mit eingeschaltetem Vergleich zeigte ein leerer November drei Kacheln voller Nullen, nur weil im Oktober ein Storno lag — genau das „0,00 €-Rauschen", das die Spec ausschließt. Beim Lesen des Codes war das nicht aufgefallen; rot wurden zwei e2e-Prüfungen.

**Was der Lauf über die Zahlen bewiesen hat.** Handrechnung, `revenue_totals`, Summe der Chart-Perioden und die Summenzeile der Tabelle stimmen auf den Cent überein (8.290,00 € netto aus neun Belegen). Ein Entwurf über 50.000,00 € liegt im selben Zeitraum und taucht in keiner der vier Größen auf. Das Storno-Paar vom Juni hebt sich in seinem Monat auf, ohne aus der Anzahl zu verschwinden (zwei Belege, Netto 0). Und das Paar über den Jahreswechsel zeigt, was 018 verlangt: Der Dezember bleibt bei 400,00 €, der Abzug erscheint im Januar 2027 — als Balken unter der Nulllinie, mit gezeichneter Nulllinie und passend skalierter Achse.

**Was in `learning.md` gehört:** `rm -rf .next` macht `npm run typecheck` rot, ohne dass Code fehlt — `RouteContext` ist ein generierter Typ aus `.next/types`. Die Regel vom 31.07. („Build-Gate ans Ende, `.next` zwischen build und dev löschen") bekommt damit eine Ergänzung: Innerhalb des Gates kommt `build` **vor** `typecheck`.

**Was bewusst so ist und auffallen wird:** Perioden mit `0` haben im Chart keinen sichtbaren Balken, sondern eine Lücke — ihre Kategorie steht auf der Achse (alle zwölf Monatsbeschriftungen sind da) und ihre Zeile in der Tabelle. Ein Stummel-Balken für „null Umsatz" wäre eine Aussage, die nicht stimmt. Und der Vergleich ordnet Perioden **über die Position** zu, nicht über das Datum: Bei ungleicher Periodenzahl bleibt der Vergleichswert leer statt falsch zugeordnet.

**Was offen bleibt:** unverändert der Worker als Prozess (Spec 10). Neu im Bestand: das Testkonto `leer@example.test` — für den Leerzustand des Dashboards braucht es einen Mandanten ohne jede Rechnung, und finalisierte Rechnungen lassen sich nicht nachträglich entfernen, ohne den GoBD-Trigger abzuschalten.

## Nachlese — Review 03.09.2026

Fünf Befunde, alle behoben. Der Kern hat gehalten: Umsatzdefinition an genau einer Stelle, `security invoker` mit fixiertem `search_path`, kein Betrag in JS gerechnet, keine PII in Logs, Fehlergrenze ohne Meldungstext. `get_advisors` (security + performance) meldet zu beiden Funktionen nichts.

**S1 — der freie Zeitraum war nach oben offen.** Die Bucket-Ableitung deckelt Tag (≤ 31) und Woche (≤ 182); **Monat war unbegrenzt**, und die Formatprüfung ließ jedes Jahr von `0001` bis `9999` durch. `?range=custom&from=0001-01-01&to=9999-12-31` ergab 119.988 Perioden — gemessen, nicht geschätzt —, die `/umsatz` serverseitig zu Tabellenzeilen rendert und an Recharts reicht, bei eingeschaltetem Vergleich zweimal. Das ist nicht nur Selbstschaden: Ein Link genügt, um die Last bei jedem angemeldeten Nutzer auszulösen. Dieselbe Familie wie S2/S3 aus dem 09er-Review (`SEARCH_MAX`, `PAGE_MAX`) — nur an der Stelle, die 12 hinzugefügt hat.

**S2 — formatgültige Nicht-Daten.** `2026-13-45` passt auf die Regex, ist aber kein Datum. JS rollte es still weiter, Postgres wies es ab; die Ansicht endete in der Fehlergrenze, wo `filters.ts` im eigenen Kommentar eine „langweilige Liste" zusichert. Zwei Auslegungen derselben Zeichenkette sind der eigentliche Befund, die Fehlerseite nur ihr sichtbarer Teil.

**S3 — der Leerzustand des Dashboards konnte lügen.** `hasAnyInvoice` verschluckte `error` und antwortete `false`. Ein Nutzer mit 200 Rechnungen las bei einem Ausfall „Noch keine Rechnungen. Erste Rechnung erstellen." — dieselbe Glättung, die dieses Paket für die Beträge ausdrücklich verworfen hat, nur schwerer: Sie fälscht nicht eine Kachel, sondern tauscht die Seite aus und lädt zum Doppelschreiben ein.

**S4 — und der Befund im Befund.** `12-umsatz.test.sql` lief nicht in der CI. Beim Aufnehmen stellte sich heraus, dass es seit `spec05_integrity_hardening` (03.08.2026) bereits im **Setup** scheitert: Festschreiben verlangt seitdem Positionen und Steueraufschlüsselung. Das Skript war einen Monat lang wirkungslos, und niemand konnte es merken. Spec 08 hatte dasselbe Problem am 06.08. bemerkt — weil sein Skript in der CI liegt. Das ist das dritte Mal in dieser Familie; die Konsequenz steht in `learning.md` und gehört nach `rules/verification.md`.

**S5 — unit-getestet, aber ungeschützt.** Die Bucket-Grenzen standen nur in `scripts/check-revenue.ts`, das weder `npm test` noch die CI aufruft.

**Was dabei liegen blieb:** Bei der Verifikation der reparierten Fixtures fiel der transaktionale Rahmen des Skripts weg; der Lauf hinterließ einen Testmandanten mit 7 Rechnungen in der Dev-Datenbank. Bewusst stehen gelassen — Entfernen ginge nur durch Abschalten des GoBD-Triggers, und dieselbe Entscheidung hat das Paket schon einmal getroffen, als es für den Leerzustand lieber ein eigenes Konto anlegte.

**Nicht behoben, weil außerhalb dieses Pakets:** `listInvoicePage` (Spec 09) glättet einen Abfragefehler zu einer leeren Liste — derselbe Mechanismus wie S3, eine Route weiter. Gehört in ein 09er-Review, nicht hierher.
