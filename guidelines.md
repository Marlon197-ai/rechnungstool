# Architektur-Entscheidungen

Format je Eintrag: **Kontext / Entscheidung / Warum / Alternativen**. Einträge werden nicht gelöscht — überholte Entscheidungen werden als *überholt durch NNN* markiert.

---

## 001 — Stack

**Kontext:** Solo-Build, Erfahrung mit Next.js/Supabase/Vercel vorhanden. Finanzdaten, EU-Datenschutz, MVP-Tempo.

**Entscheidung:** Next.js 16 (App Router) + Supabase (EU-Region) + Vercel + lokales LLM via Ollama + npm. Standalone-App, kein Monorepo.

**Warum:** Ein einziger Deploy-Pfad, Auth/DB/Storage/Realtime aus einer Hand mit RLS als Sicherheitsfundament, und vorhandene Erfahrung schlägt theoretisch bessere Alternativen. Kein separater Backend-Service, solange Route Handler und Server Actions reichen.

**Alternativen:** Separates Backend (Nest/Fastify) — mehr Betrieb ohne Mehrwert im MVP. Turborepo von Anfang an — verworfen, kommt erst mit der Mobile-Phase.

---

## 002 — Eingabe-Adapter-Architektur

**Kontext:** Rechnungsdaten sollen aus Formular, Datei-Import und später aus einem CRM kommen.

**Entscheidung:** Jede Quelle liefert über einen Adapter dasselbe normalisierte `InvoiceDraft`. Nur `InvoiceDraft` geht in den Generator. Der CRM-Adapter wird im MVP nicht gebaut, aber die Schnittstelle muss ihn ohne Umbau aufnehmen.

**Warum:** Entkoppelt Eingabe von Erzeugung. Eine neue Quelle ist ein neuer Adapter, kein Umbau der Rechnungslogik. Außerdem gibt es damit genau eine Stelle, an der Steuer- und Summenberechnung passiert.

**Alternativen:** Pro Quelle ein eigener Pfad bis zur Ausgabe — schneller im ersten Feature, doppelte Rechenlogik und divergierendes Verhalten danach.

---

## 003 — Background-Jobs als selbstgebaute Status-Maschine

**Kontext:** Die LLM-Extraktion dauert länger als ein Request-Timeout erlaubt.

**Entscheidung:** Tabelle `import_jobs` als Status-Maschine. **Eine Stufe pro Request** über `/api/imports/[id]/advance`. Das Frontend triggert die nächste Stufe und abonniert den Status via Supabase Realtime. Kein Trigger.dev, kein Inngest im MVP.

**Warum:** Keine zusätzliche Infrastruktur, keine Daten bei einem weiteren Anbieter (DSGVO), und jede Stufe bleibt unter dem Serverless-Timeout. Jede Stufe ist idempotent, damit ein Retry sauber überschreibt.

**Alternativen:** Externe Job-Queue — besserer Komfort, aber ein weiterer Auftragsverarbeiter und mehr Betriebsfläche für einen einzigen Job-Typ.

---

## 004 — GoBD-Unveränderbarkeit auf DB-Ebene

**Kontext:** Finalisierte Rechnungen müssen unveränderbar sein.

**Entscheidung:** Kein UPDATE auf finalisierten Zeilen — erzwungen in Postgres über Policy bzw. Trigger, nicht nur in der App-Logik. Korrektur ausschließlich via Storno + Neuausstellung mit `replaces_invoice_id`.

**Warum:** App-Logik lässt sich umgehen, vergessen oder durch einen künftigen Code-Pfad aushebeln. Die Datenbank ist die einzige Stelle, an der die Garantie tatsächlich hält.

**Alternativen:** Prüfung nur im Server Action — reicht für den Happy Path, aber nicht als Compliance-Aussage.

---

## 005 — Lokale KI für die Extraktion

**Kontext:** Der PDF-Import braucht ein vision-fähiges Modell. Die Dokumente enthalten personenbezogene Finanzdaten.

**Entscheidung:** Selbstgehostetes Modell via Ollama, ausschließlich server-side, Endpoint nicht öffentlich erreichbar. Cloud-Fallback nur als bewusst konfigurierbare, standardmäßig deaktivierte Option.

**Warum:** Rechnungsinhalte verlassen die eigene Infrastruktur nicht — die stärkste DSGVO-Position, die hier möglich ist. Geringere Extraktionsqualität und höherer Betriebsaufwand werden dafür bewusst akzeptiert. Das Markdown-Template wird deterministisch geparst und braucht gar kein Modell.

**Alternativen:** Cloud-LLM als Default — bessere Qualität, aber Rechnungsinhalte bei einem Dritten und ein Auftragsverarbeitungsvertrag mehr.

---

## 006 — Dual-Format-Output: ZUGFeRD und XRechnung

**Kontext:** B2B-Empfänger erwarten meist ZUGFeRD, öffentliche Auftraggeber XRechnung.

**Entscheidung:** Beide Formate werden erzeugt, **pro Rechnung wählbar**. Der fachliche Kern wird einmal aus `InvoiceDraft` gebaut und für beide wiederverwendet. Ob dafür ein gemeinsamer CII-Kern reicht oder XRechnung eine eigene UBL-Serialisierung braucht, entscheidet die Discovery — das Ergebnis wird hier als 006a nachgetragen.

**Warum:** Sich auf ein Format festzulegen schließt eine ganze Empfängerklasse aus. Der gemeinsame Kern hält die Mehrkosten des zweiten Formats klein, solange das Datenmodell EN 16931 folgt.

**Alternativen:** Nur ZUGFeRD im MVP — weniger Arbeit, aber für öffentliche Auftraggeber unbrauchbar. Nur XRechnung — kein menschenlesbares PDF.

---

## 007 — Rechnungsnummern mit Präfix und Jahr

**Kontext:** GoBD verlangt gapless, sequenzielle Nummern.

**Entscheidung:** Format `<Präfix>-<Jahr>-<Zähler>`, z. B. `RE-2026-0001`. Präfix pro User konfigurierbar, Zähler jährlich zurückgesetzt. Vergabe **atomar in der Datenbank** und erst **beim Finalisieren**, nicht beim Anlegen des Entwurfs.

**Warum:** Vergabe in der App-Logik erzeugt unter Nebenläufigkeit Lücken oder Duplikate — beides ist ein GoBD-Problem. Vergabe erst beim Finalisieren verhindert, dass verworfene Entwürfe Lücken reißen.

**Alternativen:** Globaler fortlaufender Zähler ohne Präfix — einfacher, aber ohne Jahresbezug und weniger üblich in der Buchhaltungspraxis.

---

## 006a — Gemeinsamer CII-Kern für beide Formate

**Kontext:** Offen gelassen in 006: Reicht ein gemeinsamer Kern für ZUGFeRD und XRechnung, oder braucht XRechnung eine eigene UBL-Serialisierung? Die Discovery hat es beantwortet.

**Entscheidung:** **Ein CII-Serialisierer mit Profil-Flag.** XRechnung wird in CII-Syntax ausgeliefert, nicht in UBL. `InvoiceDraft` bekommt dafür die optionalen Felder `buyerReference` (Leitweg-ID, BT-10) und `sellerContact`. ZUGFeRD-Zielprofil ist EN 16931 (COMFORT).

**Warum:** XRechnung erlaubt ausdrücklich beide Syntaxen — der Sender wählt, Empfänger müssen beide verarbeiten. ZUGFeRD-EN16931 und XRechnung-CII sind beide EN-16931-CIUS auf identischer Syntax und unterscheiden sich nur im Guideline-URN und in wenigen Zusatzfeldern. Damit entfällt ein zweites Datenmodell vollständig. MINIMUM und BASIC WL scheiden aus, weil sie im deutschen Steuerrecht keine Rechnungen sind.

**Alternativen:** UBL für XRechnung — zwei Serialisierer, zwei Testmatrizen, kein fachlicher Gewinn. Nachrüstbar, falls ein Empfänger im Peppol-Umfeld auf UBL besteht; alternativ Mustang als CII→UBL-Konverter.

---

## 008 — Extraktion über einen pull-basierten lokalen Worker

**Kontext:** Guideline 005 fordert ein lokales Modell mit nicht öffentlich erreichbarem Endpoint. Eine Vercel-Function kann `localhost:11434` beim User aber prinzipiell nicht ansprechen — 005 beschrieb das Ziel, nicht den Weg.

**Entscheidung:** Ein eigenständiger Node-Worker läuft dort, wo auch Ollama läuft. Er abonniert `import_jobs` via Supabase Realtime, zieht die Quelldatei aus Storage, ruft Ollama lokal und schreibt das Ergebnis zurück. Die Vercel-Route macht nur noch Upload und Statuswechsel. `import_jobs` bekommt dafür `claimed_by` und `claimed_at` mit Lease-Timeout, damit ein abgestürzter Worker den Job wieder freigibt.

**Warum:** Keine eingehende Verbindung, kein offener Port, kein Tunnel — die stärkste Auslegung von 005. Nebeneffekt: die Serverless-Timeout-Frage entfällt vollständig, weil kein Request auf die Extraktion wartet. Derselbe Worker-Code läuft später unverändert auf einem EU-Server mit GPU.

**Alternativen:** Reverse-Tunnel (Cloudflare) — schnell, macht den Endpoint aber faktisch doch erreichbar und widerspricht 005. EU-GPU-Server sofort — sauber, aber laufende Kosten ab Tag eins; bleibt das Produktivziel.

---

## 009 — Validierungs-Container als Runtime-Gate

**Kontext:** KOSIT-Validierung ist Pflicht-Gate vor `finalized`. KoSIT-Validator und veraPDF sind Java-Tools und laufen weder auf Vercel-Functions noch in Supabase Edge Functions (Deno). Zusätzlich gilt: PDF/A-3b lässt sich in reinem JS erzeugen, aber in Node überhaupt nicht verifizieren.

**Entscheidung:** Ein Docker-Container (Fly.io/Railway/Cloud Run) mit KoSIT-Validator ≥ v1.6.0, Validierungskonfiguration `2026-01-31`, veraPDF und Mustang als interner HTTP-Dienst. Die Finalisierungs-Route ruft ihn synchron vor dem Statuswechsel. Zusätzlich läuft derselbe Validator in CI gegen eine Fixture-Sammlung; der Build bricht bei jedem Schematron-Fehler.

**Warum:** Ohne Runtime-Gate ist „KOSIT-validiert" eine Behauptung, keine Garantie — und PDF/A-3b bliebe dauerhaft ungeprüft. Beide Probleme haben dieselbe Lösung, also kostet der Container nur einmal.

**Alternativen:** Nur CI-Gate — keine zusätzliche Infrastruktur, aber ungültige Rechnungen können finalisiert werden. Erzeugung ebenfalls in den Container verlagern — löst zusätzlich das Font/ICC-Bundle-Problem auf Vercel; bleibt als Option offen, falls die Bundle-Größe zum Problem wird.

**Nachtrag 04.08.2026 — wo das Gate wirkt, und wodurch.** Ein Runtime-Gate in der Anwendung ist nur so stark wie der schmalste Weg an die Wirkung. `finalize_invoice` ist eine `SECURITY DEFINER`-RPC im Schema `public` und damit über `/rest/v1/rpc` für jede angemeldete Sitzung erreichbar — die Prüfung im Route Handler war zu umgehen, ohne RLS oder Trigger anzufassen. Die Datenbank kann KoSIT nicht ausführen (das ist ja der Grund für den Container), aber sie kann verlangen, dass der Aufruf **aus dem Serverpfad** kommt: App und Datenbank teilen ein Geheimnis in `private.gate_secrets`, das die Rolle `authenticated` nicht lesen kann, und `finalize_invoice` wie `cancel_invoice` weisen jeden Aufruf ohne es ab. Bewusst **kein** Service-Role-Key — der liefe an RLS und Immutability-Trigger vorbei und widerspräche `rules/security.md`; hier bleibt jeder Zugriff RLS-geprüft, es kommt nur eine Bedingung hinzu. Betriebliche Folge: `FINALIZE_GATE_SECRET` ist eine Pflicht-Env-Variable, und ohne sie lässt sich nichts festschreiben (fail closed, in beide Richtungen — App und DB).

---

## 010 — Storno als eigene Rechnung

**Kontext:** 004 legt Storno + Neuausstellung fest, aber nicht, ob der Storno ein eigener Beleg ist. Der Markt kennt beide Modelle.

**Entscheidung:** Der Storno ist eine **eigene Rechnung** mit eigener Nummer aus demselben Kreis, negativen Beträgen und `document_type = 384`. Sie trägt `cancels_invoice_id`; das Original bekommt `cancelled_at` und `cancelled_by_invoice_id` und geht auf Status `cancelled`. Der DB-Trigger erlaubt beim Übergang `finalized → cancelled` **ausschließlich** die Änderung dieser beiden Felder. Keine separate `cancellations`-Tabelle.

**Warum:** Nur ein eigener Gegenbeleg lässt sich in EN 16931 abbilden — ein Stornostempel auf dem Original ist kein maschinenlesbares Dokument. Außerdem bleibt so die Unveränderbarkeit aus 004 intakt: das Original wird nicht inhaltlich angefasst.

**Alternativen:** Stornovermerk am Original ohne Gegenbeleg (lexoffice-Modell) — weniger Datenmodell, aber nicht als E-Rechnung darstellbar. Separate `cancellations`-Tabelle — verdoppelt jede Statusabfrage ohne Gewinn.

---

## 011 — Nicht-E-Rechnungs-Fälle werden unterstützt

*Ausgabepfad und Gate präzisiert durch 019; Kategoriecode entschieden in 019a — **`E`**, nicht `Z`/`AE` wie unten angenommen.*

**Kontext:** § 19 UStG befreit Kleinunternehmer von der Ausstellungspflicht (nicht vom Empfang); Kleinbetragsrechnungen ≤ 250 € nach § 33 UStDV dürfen weiterhin „sonstige Rechnung" sein. Die allgemeine Ausstellungspflicht greift ab 01.01.2027 (> 800.000 € Vorjahresumsatz) bzw. 01.01.2028 (alle).

**Entscheidung:** Die App unterstützt beides: einen **Kleinunternehmer-Modus** (kein USt-Ausweis, `tax_category` `Z`/`AE` statt `S`, Pflicht-Hinweistext) und einen zweiten Ausgabepfad **„sonstige Rechnung" als reines PDF ohne XML**. E-Rechnung bleibt in beiden Fällen der Default.

**Warum:** Bewusst gegen den engeren Zuschnitt entschieden — die Fälle sind real, und der Kleinunternehmer-Modus greift ohnehin ins Datenmodell und in die Steuerberechnung ein, ist also nachträglich teurer als sofort.

**Kosten, bewusst akzeptiert:** Ein zweiter Ausgabepfad braucht eigene Verifikation und läuft mit der Vollpflicht 2028 fachlich aus. Der reine PDF-Pfad ist deshalb ein eigenes, spät eingeplantes Arbeitspaket und darf den E-Rechnungs-Pfad nicht verkomplizieren — er nutzt dasselbe Layout-PDF, überspringt nur XML-Einbettung und KOSIT-Gate.

---

## 012 — Mandanten ab Tag eins: `organization_id` statt `user_id`

**Kontext:** Der Kickoff-Scope sah eine Verkäufer-Identität pro User vor und listete Mandanten explizit als „draußen". Die Discovery hat gezeigt, dass eine nachträgliche Umstellung eine RLS-Migration über jede Tabelle plus Backfill bedeutet. Entscheidung in der Sparringssession revidiert.

**Entscheidung:** RLS läuft überall über `organization_id`, nicht über `user_id`. Es gibt `organizations`, `memberships (user_id, organization_id, role)` und `profiles` als Stammdaten **pro Organisation**, nicht pro User. Nummernkreise sind mandantenspezifisch: der Zählerschlüssel wird `(organization_id, prefix, year)`. Die UI bekommt einen Mandanten-Umschalter; Dashboard und Umsatz-Ansicht filtern auf den aktiven Mandanten. Jeder Sign-Up legt automatisch eine erste Organisation an.

**Warum:** Der teure Teil ist das RLS-Modell, nicht die UI — und der ist jetzt fast gratis, nachträglich aber schmerzhaft. `role` wird im Schema mitgeführt, aber im MVP nicht ausgewertet: jedes Mitglied hat volle Rechte. Damit sind Team-Features später eine Auswertung statt einer Migration.

**Kosten, bewusst akzeptiert:** Stammdaten-Verwaltung, Nummernkreise, Dashboard und Umsatz-Ansicht brauchen alle einen Mandanten-Kontext. Das ist eine spürbare MVP-Erweiterung gegenüber dem Kickoff. Gegenmaßnahme: der Umschalter ist die letzte UI-Arbeit, nicht die erste — bis dahin arbeitet alles gegen die automatisch angelegte erste Organisation.

**Alternativen:** Bei `user_id` bleiben — einfachste Policies, aber eine Migration über alle Tabellen, sobald ein zweiter Mandant gebraucht wird. Nur vorbereiten ohne UI — hätte den Umschalter gespart, aber der User will es im MVP nutzbar.

---

## 013 — Umsatz zählt zum Rechnungsdatum

**Kontext:** lexoffice lässt zwischen Beleg-, Leistungs- und Zahldatum wählen; die Dashboard-Zahlen ändern sich entsprechend. Es ist eine Produktentscheidung, keine Implementierungsfrage.

**Entscheidung:** Die Umsatz-Ansicht aggregiert **fest über `issue_date`** (Rechnungsdatum). Kein Umschalter im MVP.

**Warum:** Deckt sich mit der Soll-Versteuerung als Regelfall, braucht genau einen Index und macht jede Kennzahl eindeutig. `service_date` wird trotzdem erfasst und in die E-Rechnung geschrieben (BT-72) — die Umstellung auf einen Umschalter bleibt damit jederzeit möglich, ohne Daten nachzuziehen.

**Alternativen:** Leistungsdatum fest — betriebswirtschaftlich präziser, weicht bei Jahresübergängen ab. Umschaltbar — mehr Aufwand in Query und UI; im Backlog, falls der Bedarf entsteht.

---

## 014 — Extraktionsmodell und Aufbewahrung der Quelldateien

**Kontext:** Die Modellwahl war laut Kickoff in Phase 1 festzulegen. Verfügbar sind ≥ 12 GB VRAM.

**Entscheidung:** Erstwahl **`qwen3.5:9b`** (Apache-2.0, Ollama-nativ, Vision + Structured Outputs) — **Q8 statt Q4, wenn das VRAM reicht**. `NuExtract3-4B` bleibt hinter einem Env-Flag als evaluierbarer Zweitpfad. Vor dem Festschreiben eines Modells wird ein Golden Set aus 20–30 echten, anonymisierten Rechnungen aufgebaut und die Feldgenauigkeit pro Feld gemessen. **Hochgeladene Quelldateien werden 10 Jahre aufbewahrt**, parallel zur Rechnung.

**Warum:** Q4_K_M kostet berichtete 3–5% auf OCR-lastigen Tasks — bei einem Cent-Betrag ist das kein 3%-Problem, sondern ein Totalausfall. Die Quelldatei ist der Nachweis, woher die Rechnungsdaten stammen, und damit bei einer Prüfung wertvoll; sie fällt ohnehin unter dieselbe Aufbewahrungslogik wie die Rechnung.

**Kosten, bewusst akzeptiert:** Mehr Storage und ein größerer Datenbestand, der bei einem DSGVO-Löschantrag mitbehandelt werden muss. Die Quelldateien liegen deshalb im selben mandantengetrennten Bucket-Pfad wie die Rechnungsdateien und unterliegen derselben Soft-Delete-Regel.

**Alternativen:** Nach Bestätigung löschen — Datenminimierung, aber kein Nachweis bei Extraktionsstreit. 30-Tage-Fenster — Kompromiss, braucht einen geplanten Bereinigungs-Job.

---

## 015 — Löschung: Soft-Delete plus Archiv

*Ablauf, Umfang und Admin-Pfad präzisiert durch 020.*

**Kontext:** GoBD verlangt 10 Jahre Aufbewahrung für finalisierte Rechnungen, die DSGVO gibt ein Löschrecht. Beides gilt gleichzeitig.

**Entscheidung:** Bei einem Löschantrag wird der Account soft-deleted (`accounts.deleted_at`), `profiles` anonymisiert, `invoices` und die zugehörigen Dateien bleiben **10 Jahre unverändert** liegen. FKs auf `auth.users` sind `on delete restrict`, nicht `cascade`. Der Zugriff auf archivierte Daten im Prüfungsfall läuft über einen dokumentierten, protokollierten Admin-Pfad — nicht über die normale Anwendung.

**Warum:** Erfüllt beide Pflichten, ohne dass eine die andere bricht. Datenminimierung greift dort, wo sie darf: die personenbezogenen Stammdaten des Kontoinhabers werden anonymisiert, die Rechnungen selbst sind gesetzlich aufbewahrungspflichtig und damit von der Löschung ausgenommen.

**Fallstrick, explizit:** Fällt der `auth.users`-Eintrag weg, greift **keine RLS-Policy mehr** — die Zeilen sind für niemanden mehr sichtbar, existieren aber weiter. Das ist datenschutzrechtlich brauchbar, aber es heißt auch: ohne den Admin-Pfad sind die Daten faktisch unerreichbar. Der Pfad ist deshalb Teil des Arbeitspakets, nicht eine spätere Ergänzung.

**Alternativen:** Export + harte Löschung — sauber aus DSGVO-Sicht, verlagert die Aufbewahrungspflicht aber auf den User und lässt beim Betreiber ein dokumentiertes Restrisiko.

---

## 016 — Import-Pipeline: deterministisch scheitern, konsistenzbasiert prüfen

**Kontext:** Zwei Detailfragen aus der Discovery, die zusammengehören, weil beide festlegen, wie ehrlich die Pipeline über ihre eigene Unsicherheit ist.

**Entscheidung:**
- Der Markdown-Parser **scheitert hart** bei jeder Abweichung vom Template — Fehlermeldung mit Zeilennummer und Link auf das Template, kein Fuzzy-Fallback und kein automatischer Wechsel in den LLM-Pfad.
- Die LLM-Extraktion läuft als **Zweitpass**: dieselbe Seite zweimal (temperature 0 und 0.3), abweichende Felder werden im Review-UI markiert. Ergänzend deterministische Regel-Confidence (USt-IdNr. fehlt, Datum nicht parsebar, Positionssumme weicht > 1 Cent von einer im Dokument gefundenen Gesamtsumme ab).

**Warum:** Für beide gilt derselbe Grund — es muss jederzeit erkennbar sein, woher ein Wert stammt und wie sicher er ist. Ein stiller Fallback in den LLM-Pfad würde genau das verwischen. Der Zweitpass ist mit 0.78 ROC AUC das stärkste Signal, das ohne Logprobs erreichbar ist; Ollamas OpenAI-Endpoint liefert keine.

**Kosten, bewusst akzeptiert:** Der Import dauert doppelt so lange. Lokal kostet das nur Wartezeit, keine Tokens.

**Alternativen:** Automatisch in den LLM-Pfad umschalten — komfortabler, aber der User weiß dann nicht mehr, ob ein Wert geparst oder geraten wurde. Nur Regel-Confidence — halbe Wartezeit, aber subtile Lesefehler bleiben unmarkiert.

---

## 017 — Rechnungsliste: eine Liste, Status-Chips als Filter

*Kennzahl-Definition präzisiert durch 018.*

**Kontext:** Drei Muster im Markt — eine Liste mit Chips (Stripe), Entwürfe getrennt, oder Reiter je Status (sevDesk).

**Entscheidung:** Eine Tabelle für alles. Status-Chips oben als Filter, Suchfeld, Zeitraum-Preset. Ein Klick auf einen Entwurf öffnet direkt den Editor, ein Klick auf eine finalisierte Rechnung die Detailansicht. Die Kennzahlen über der Liste zählen **ausschließlich finalisierte Rechnungen** — Entwürfe sind kein Umsatz. Genau eine Bulk-Aktion: „Ausgewählte herunterladen"; Bulk-Löschen trifft nur Entwürfe.

**Warum:** Wenigste Navigation, und Status ist ohnehin der dominante Filter. Dass Entwürfe im selben Raster erscheinen, aber nicht in die Kennzahlen zählen, ist die einzige Stelle, an der es ein Missverständnis geben kann — deshalb sind die Kennzahlen explizit als „finalisiert" beschriftet.

**Alternativen:** Entwürfe getrennt — klarere Trennung von Arbeit und Archiv, ein Navigationsschritt mehr. Reiter je Status — explizitester Zustand, aber die Gesamtübersicht geht verloren.

---

## 018 — Umsatz: Netto über alle nicht-Entwürfe, Storno verrechnet sich

**Kontext:** 017 formuliert die Kennzahlen als „zählt ausschließlich finalisierte Rechnungen". Mit 010 stimmt das nicht mehr: beim Storno wechselt das **Original** auf `cancelled`, während der **Storno-Beleg** eine eigene, `finalized` Rechnung mit negativen Beträgen ist. Ein Filter auf `finalized` nähme das Original heraus, behielte den negativen Gegenbeleg und würde den Umsatz doppelt mindern. Offen war außerdem Discovery-Frage 10 (Storno im Umsatz) und die Netto-/Brutto-Frage.

**Entscheidung:** Umsatz ist die **Summe `total_net` über alle Rechnungen mit `status <> 'draft'`**, aggregiert über `issue_date` (013). Stornos verrechnen sich netto **in der Periode ihres eigenen `issue_date`**, nicht rückwirkend beim Original. `total_tax` wird als eigene Kennzahl ausgewiesen und nie in den Umsatz addiert. Die Aggregation lebt in zwei SQL-Funktionen (`revenue_series`, `revenue_totals`, `security invoker`) — Dashboard, Umsatz-Ansicht **und** die Kennzahlen der Rechnungsliste nutzen dieselbe Quelle. Vergleichsgröße ist das unmittelbar vorangehende, gleich lange Fenster.

**Warum:** Nur so zeigen Liste und Umsatz-Ansicht dieselbe Zahl. Die periodengerechte Verrechnung hält vergangene Perioden stabil — ein 2027 ausgestellter Storno darf die 2026er-Zahl nicht nachträglich ändern, sonst widerspricht die Auswertung der GoBD-Disziplin aus 004. Netto ist der buchhalterische Umsatzbegriff; die USt ist ein durchlaufender Posten.

**Kosten, bewusst akzeptiert:** Der ausgewiesene Umsatz einer Periode kann negativ sein, wenn Stornos die Neuausstellungen überwiegen. Das ist korrekt, muss im Chart aber unter der Nulllinie darstellbar sein.

**Alternativen:** Stornierte Paare komplett herausrechnen — „bereinigter" Umsatz, macht vergangene Perioden aber rückwirkend veränderlich. Storno separat ausweisen — transparenter, gibt der Frage „was ist mein Umsatz?" jedoch zwei Antworten. Brutto als Hauptgröße — konsistent zur Liste, aber falsch beschriftet.

---

## 019 — Ausgabepfad pro Rechnung, PDF-only mit eigenem Gate

**Kontext:** 011 hat den zweiten Ausgabepfad („sonstige Rechnung" als reines PDF) beschlossen, aber offen gelassen, wo er gewählt wird, welches PDF er liefert und was an die Stelle des KOSIT-Gates tritt. Letzteres ist keine Detailfrage: `rules/invoicing.md` verbietet jeden Bypass des Gates.

**Entscheidung:**
- Der Ausgabepfad (`invoices.output_mode`: `erechnung` | `pdf_only`) wird **pro Rechnung im Formular** gewählt, Default `erechnung`, nur im Entwurf änderbar. Kein Profil-Schalter, keine harte Zulässigkeitsprüfung durch die App.
- PDF-only liefert **PDF/A-3b aus demselben Builder** wie ZUGFeRD; es entfallen ausschließlich XML-Einbettung, `/AF`, `AFRelationship` und das ZUGFeRD-XMP-Extension-Schema.
- Statt KoSIT gilt für `pdf_only` ein **gleichwertig hartes Gate: veraPDF (PDF/A-3b) + Pflichtangaben-Check (§ 14 UStG)**. Kein Pfad finalisiert ohne Gate; Gap-Sicherheit, Nummernkreis, Snapshot, Archivierung und Unveränderbarkeit sind identisch.

**Warum:** Die E-Rechnungspflicht trifft inländisches B2B — B2C, Auslandsfälle, § 19 und Kleinbeträge nach § 33 UStDV sind legitime PDF-Fälle, und die App kennt den Empfängertyp nicht zuverlässig genug für einen harten Gate. Ein Profil-Schalter wäre für den Kleinunternehmer mit einem B2B-Kunden falsch. Ein Schalter im bestehenden Builder hält die Auflage aus 011 ein, den E-Rechnungs-Pfad nicht zu verkomplizieren.

**Offen:** ~~Welcher UNTDID-5305-Code für § 19 gilt.~~ → **entschieden in 019a** (Spec 05, vorgezogen: die Steuer-Engine musste die Kategorie kennen).

**Alternativen:** Harter Gate auf `is_small_business` oder ≤ 250 € — sperrt den größten legitimen Fall (B2C) aus. PDF/A-2b — formal sauberer ohne Anhänge, kostet einen zweiten Konformitätspfad ohne praktischen Gewinn. Einfaches PDF — spart Aufwand, verliert jedes Gate und schwächt die 10-Jahres-Aufbewahrung.

---

## 019a — § 19 UStG bekommt Steuerkategorie `E`, nicht `Z`

*Nachtrag zu 011 und 019. Vorgezogen von Spec 13 nach Spec 05 — die Steuer-Engine musste die Kategorie kennen, bevor sie den ersten Betrag rechnen konnte.*

**Kontext:** 011 hatte `Z`/`AE` angenommen, 019 die Frage ausdrücklich offen gelassen und eine **empirische** Entscheidung über KoSIT-Läufe beider Varianten in beiden Formaten verlangt — nicht per Zitat. `Z` (zero rated) und `E` (exempt from VAT) unterliegen im EN-16931-Schematron gegenläufigen Regeln.

**Entscheidung:** Der Kleinunternehmer-Modus nutzt **`E` mit Befreiungsgrund BT-120**. Der § 19-Hinweis aus den Stammdaten ist dieser Befreiungsgrund; er ist damit strukturiert im XML und nicht bloß Freitext. Konstante: `SMALL_BUSINESS_CATEGORY` in `src/lib/invoice/draft/schema.ts`. `Z` bleibt im Schema zugelassen (BR-DE-16 listet es), wird vom Kleinunternehmer-Pfad aber nicht verwendet; die Engine setzt für `Z` bewusst **keinen** Befreiungsgrund.

**Warum — gemessen, nicht abgeleitet** (Validator 1.6.2, Config-Release `v2026-01-31`, XRechnung 3.0.2, beide Formate):

| Variante | XRechnung (CII) | ZUGFeRD | Befund |
|---|---|---|---|
| `E` + BT-120 (§ 19-Hinweis) | `valid="true"` | `valid="true"` | gewählt |
| `Z` + BT-120 (§ 19-Hinweis) | `valid="false"` | `valid="false"` | **BR-Z-10** |
| `Z` ohne BT-120 | `valid="true"` | `valid="true"` | validiert, trägt den Hinweis aber nicht |

Der Wortlaut der verletzten Regel: *„[BR-Z-10]-A VAT Breakdown (BG-23) with VAT Category code (BT-118) »Zero rated« shall not have a VAT exemption reason code (BT-121) or VAT exemption reason text (BT-120)."* Umgekehrt verlangt **BR-E-10** für `E` genau diesen Befreiungsgrund. Die ursprünglich angenommene Kombination „`Z` + § 19-Hinweis" ist damit nicht validierbar — und die validierbare `Z`-Variante kann den gesetzlich verlangten Hinweis strukturell gar nicht führen. `E` erfüllt beides gleichzeitig.

**Alternativen:** `Z` ohne BT-120, § 19-Hinweis nur als Freitext BT-22 — validiert, verlagert eine Pflichtangabe aber in ein unstrukturiertes Feld, das kein Empfängersystem auswerten muss. `AE` (Reverse Charge) — fachlich falsch, § 19 ist keine Umkehr der Steuerschuld.

**Folgen:** 011 („`tax_category` `Z`/`AE` statt `S`") ist damit überholt; maßgeblich ist 019a.

---

## 020 — Löschantrag: 30 Tage Karenz, Auth-Konto anonymisieren statt löschen

**Kontext:** 015 legt Soft-Delete plus Archiv fest, lässt aber offen, wer die Löschung auslöst, was mit dem `auth.users`-Eintrag geschieht, wie der Admin-Pfad konkret aussieht und wie Daten **ohne** Aufbewahrungspflicht behandelt werden. Außerdem spricht 015 von `accounts.deleted_at` — diese Tabelle gibt es nicht; das Schema aus 01 kennt `organizations.deleted_at`, `memberships` und `profiles`.

**Entscheidung:**
- **Self-Service mit 30 Tagen Karenz:** Der Antrag läuft in der App, sperrt das Konto sofort (durchgesetzt in `proxy.ts`) und ist bis zur Ausführung widerrufbar. Ausgeführt wird zeitgesteuert in der DB.
- **`auth.users` wird anonymisiert und gesperrt, nicht gelöscht.** Das erfüllt die Datenminimierung und vermeidet den in 015 benannten Fallstrick, dass ohne die Zeile keine RLS-Policy mehr greift und die aufbewahrungspflichtigen Rechnungen für niemanden mehr sichtbar sind.
- **Dreiteilung des Datenbestands:** anonymisieren (`profiles`, `organizations`, Konto-Identität) · **hart löschen** (Entwürfe, Import-Jobs, Quelldateien ohne finalisierte Rechnung — keine Aufbewahrungspflicht, also greift Datenminimierung) · unberührt aufbewahren (finalisierte/stornierte Rechnungen, Artefakte, zugehörige Quelldateien, 10 Jahre).
- **Admin-Pfad = versioniertes Runbook + append-only `admin_access_log`**, keine Admin-UI. Die physische Storage-Löschung ist ein protokollierter Runbook-Schritt, weil der App-Code keinen Service-Role-Key tragen darf; die Arbeitsliste steht in `pending_storage_deletions`.
- **Verbindlich zusätzlich:** ein PII-Inventar mit Drift-Test, der fehlschlägt, sobald eine unklassifizierte Spalte existiert.

**Warum:** Die Karenz hält die DSGVO-Monatsfrist ein und gibt ein Fenster gegen versehentliche oder durch ein übernommenes Konto ausgelöste Löschung. Der Drift-Test ist der eigentliche Kern: 14 wird vor 05/07/10 gebaut, und eine Löschroutine, die neue PII-Spalten stillschweigend übersieht, ist schlimmer als keine — sie sieht erfüllt aus.

**Kosten, bewusst akzeptiert:** Ein zeitgesteuerter Lauf (pg_cron o. ä.) als zusätzliche bewegliche Komponente, und ein manueller Storage-Schritt, bis der Worker aus 10 ihn übernehmen kann.

**Alternativen:** Sofortige Ausführung — kein Scheduler, aber unwiderruflich in einem Klick. `auth.users` hart löschen — sauberste Löschung der Konto-PII, macht die Archivdaten aber ausschließlich über den Admin-Pfad erreichbar. Admin-Route in der App — komfortabler, neue Angriffsfläche im selben Deployment. Alles soft-deleten — einheitlich, hält aber Daten ohne Rechtsgrundlage vor.

---

## 021 — Versionskontrolle vor Deployment: 15 (Git & CI) und 16 (Deployment) getrennt

**Kontext:** Das ursprüngliche Paket 15 bündelte Git, GitHub, CI und Deployment. Weil das Deployment zurückgestellt wurde, hätte das bedeutet: kein Commit und kein CI-Gate, solange nicht deployt wird — der wachsende Stand liegt ungesichert lokal. Offen war außerdem der Container-Host (009 nennt drei Optionen, entscheidet nicht) und ob Prod dieselbe Supabase-Instanz nutzt wie die Entwicklung.

**Entscheidung:**
- **Aufteilung:** 15 = Git, GitHub, Branch-/PR-Regime, CI (⏳, sofort machbar). 16 = Vercel, Validierungs-Container-Betrieb, Prod-Supabase (⏸️, bis das Deployment freigegeben wird). CLAUDE.md-Prinzip 7 ist mit 15 eingelöst, nicht erst mit 16.
- **Branch pro Spec (`spec/NN-<slug>`), PR gegen `main`, Merge nur bei grüner CI**, Branch-Protection erzwingt es. Auch solo: der PR ist die einzige Stelle, an der `typecheck`/`build`/`lint`/Tests und später das KOSIT-Fixture-Gate zwingend greifen statt optional lokal.
- **Container-Host: Fly.io, Region fra.** Scale-to-zero passt zum Lastprofil (der Dienst läuft nur beim Finalisieren). Der Schutz ist ein Bearer-Token über HTTPS, keine IP-Allowlist — Vercel-Functions haben keine festen IPs, das gilt bei allen drei Kandidaten gleichermaßen.
- **Eigenes Prod-Supabase-Projekt**, das bestehende bleibt Dev. Migrationen laufen in Prod ausschließlich per CLI aus dem Repo, nicht per MCP von Hand.
- **CI führt zusätzlich alle Migrationen von Null auf eine leere DB aus** und lässt die SQL-Tests laufen — der Nachweis, dass der über den MCP gewachsene Schemastand aus den Repo-Dateien reproduzierbar ist (offener Punkt aus dem 01-Debrief).

**Warum:** Versionskontrolle ist keine Deployment-Voraussetzung, sondern Arbeitsschutz — sie zuerst zu haben kostet nichts und verhindert den Totalverlust. Getrennte Prod-Daten sind bei zehn Jahre aufbewahrungspflichtigen Rechnungen der einzige vertretbare Weg; Testläufe dürfen nicht in derselben Datenbank landen.

**Kosten, bewusst akzeptiert:** Ein zweites Supabase-Projekt (Kosten/Verwaltung) und ein PR-Overhead im Solo-Betrieb. Beides gering gegenüber dem, was es absichert.

**Alternativen:** Alles in einem Paket lassen — konsistent zum ursprünglichen Plan, hält den Code aber unversioniert. Direkt auf `main` committen — kein Overhead, aber die CI blockiert dann nichts mehr. Cloud Run/Railway — beide tragfähig; Cloud Run bringt mehr Plattformfläche für einen Dienst, Railway hat kein echtes scale-to-zero.

---

## 022 — tweakcn-Export wird selektiv übernommen, nicht 1:1

**Kontext:** Der für Spec 03 ausstehende tweakcn-Export lag am 26.07.2026 vor. Er widerspricht `rules/design-system.md` an mehreren Stellen und kennt die Projekt-Tokens nicht, die die in 03 gebaute Shell bereits benutzt (`--surface-1..3`, `--final`, `--sheet`, `--ring-inset`, `--border-hover`, `--ease-standard`). Eine 1:1-Übernahme hätte im Light Mode unsichtbare Rahmen und Kartenflächen erzeugt (border/card/muted/input = reines Weiß), Fehlermeldungen unlesbar gemacht (destructive = blasses Apricot), die UI auf Courier New umgestellt und den Radius auf 2px gesetzt.

**Entscheidung:** Übernommen wird die **Farbfamilie** — Petrol/Cyan als Interaktiv-Akzent (löst das bisherige Indigo ab), blaugraue Neutrals, Chart-Rampe, Sidebar-Rollen. Ergänzt werden die Projekt-Tokens. Repariert werden drei Slot-Gruppen: die reinweißen Light-Mode-Flächen (Stufen derselben Farbfamilie), `destructive` (Farbton behalten, Helligkeit auf Textniveau) und `primary` im Dark Mode (der Export setzt Fast-Weiß — damit wäre der Interaktiv-Akzent farblos und die Fokus-Rolle nicht mehr erkennbar). Nicht übernommen: Schrift (Inter + JetBrains Mono über `next/font` bleiben) und Radius (8px bleibt). Der Rohexport liegt unverändert unter `references/tweakcn-export.css`, jede Abweichung ist im Kopf und an den Slots von `globals.css` markiert.

**Warum:** Ein tweakcn-Theme ist auf eine Standard-shadcn-Demo hin gebaut, nicht auf ein System mit geschichteten Flächen und einem zweiten, bedeutungstragenden Akzent. Die Palette ist die eigentliche Designentscheidung; Radius, Schrift und Elevation sind in `design-system.md` gemessen begründet (`references/design-analysis.md`) und werden nicht von einem Generator überstimmt. Das Messing bleibt, weil es eine Bedeutung trägt (Final-Siegel, bewusst kein Grün) — gegen das kalte Petrol steht es jetzt sogar klarer.

**Kosten, bewusst akzeptiert:** `globals.css` ist kein reiner Kopiervorgang mehr; bei einem künftigen Export muss dieselbe Slot-für-Slot-Prüfung erneut laufen. Dafür ist im Dateikopf dokumentiert, was woher stammt.

**Alternativen:** 1:1 übernehmen und `design-system.md` nachziehen — konsistent zum Generator, liefert aber eine nachweislich kaputte Light-Variante und wirft die gemessenen Werte weg.

---

## 023 — Betragsintegrität hängt an der Datenbank, nicht an der Server Action

*Ergebnis des Spec-05-Reviews am 03.08.2026. Präzisiert 004 (Unveränderbarkeit) und 007 (Nummernkreis).*

**Kontext:** Spec 05 sicherte zu, dass der Server die maßgeblichen Summen neu rechnet und Client-Werte nie übernimmt. Das galt für `createDraft`/`updateDraft` — und nur dort. Die Schreiboberfläche dieser App ist PostgREST: `authenticated` hatte volles DML auf `invoices`/`invoice_items`, `invoice_insert` prüft ausschließlich Mitgliedschaft und `status = 'draft'`, und `finalize_invoice` schrieb die im Preflight neu gerechneten Summen **nicht** in die Zeile zurück. Ein angemeldeter Nutzer konnte damit eine Zeile mit erfundenen Beträgen anlegen, sie regulär finalisieren und hatte anschließend einen unveränderbaren Datensatz, der seinem eigenen Beleg widersprach. Rechnungsliste, Detailansicht, Export und `revenue_totals` lesen die Zeile, der Empfänger bekommt das Dokument.

**Entscheidung:** Betragsintegrität wird in drei Schichten erzwungen, und die verbindliche ist die Datenbank.

1. **Zeilenweise Wahrheiten sind CHECKs.** `line_net = round(quantity * unit_price, 2)`, Einzelpreis ≥ 0 (BR-27), Steuersatz 0–100, Wertebereiche, Ländercode-Muster, Datumsrahmen, Feldlängen. Sie gelten sofort und für jeden Aufrufer.
2. **Belegweite Wahrheiten prüft der Übergang, der die Zeile festschreibt.** `private.assert_invoice_totals` rechnet Summen und Steueraufschlüsselung unabhängig in SQL aus den Positionen nach; `finalize_invoice` ruft sie auf, **bevor** der Zähler gezogen wird — eine abgewiesene Rechnung reißt damit keine Lücke in den Nummernkreis.
3. **`finalize_invoice` schreibt die Summen des Preflights mit fest**, sodass Zeile und Dokument aus derselben Berechnung stammen.

Der Kleinunternehmer-Zustand gehört aus demselben Grund auf die Rechnungszeile (`is_small_business`, `small_business_note`) und nicht ins Profil: Er ist eine Eigenschaft des Belegs zum Zeitpunkt seiner Entstehung.

**Warum:** Eine Zusicherung über Daten muss dort verankert sein, wo die Daten festgeschrieben werden. Solange nur die eigene UI prüft, gilt sie für jeden, der die eigene UI benutzt — und für niemanden sonst. Dass eine nachrechnende SQL-Funktion ein *zweiter Rechenweg* ist, ist hier kein Widerspruch zu „ein Rechenweg für Beträge": Der Grundsatz gilt der **Erzeugung**. Beim **Prüfen** ist die Unabhängigkeit genau der Punkt — eine Kontrolle, die dieselbe Funktion aufruft wie das Original, kontrolliert nichts.

**Kosten, bewusst akzeptiert:** Die Rundungsregel steht jetzt zweimal da (TypeScript-Engine und SQL-Prüfung) und muss bei einer Änderung an beiden Stellen nachgezogen werden. Ebenso die Wertegrenzen (zod-Schema und CHECKs). Der Riegel dagegen ist heute nur der Kommentar; ein Skript, das die Quellen gegeneinander hält, steht im Backlog.

**Alternativen:** Nur die Grants beschneiden (`revoke update (total_net, …)`) — geht nicht, die App muss dieselben Spalten schreiben. Erst beim Lesen prüfen — verlagert den Fehler in die Anzeige und lässt den falschen Datensatz bestehen. Auf die Server Action vertrauen — genau die Annahme, die dieser Befund widerlegt hat.

---

## 024 — Der Beleg zeigt alles oder er entsteht nicht

*Ergebnis des Spec-06-Reviews am 03.08.2026. Präzisiert 006 (Dual-Format).*

**Kontext:** Ein ZUGFeRD-Beleg besteht aus zwei Darstellungen desselben Sachverhalts — dem Blatt für den Menschen und dem XML für die Maschine. Die normativen Prüfwerkzeuge decken nur die zweite ab: KoSIT prüft das XML, veraPDF die Formatkonformität des PDF. **Was auf dem Blatt steht, prüft keines von beiden.** Genau dort lagen alle fünf Befunde des Reviews: Ab 21 Positionen fehlte der Gesamtbetrag (kein Seitenumbruch), lange Wörter liefen über die Betragsspalten, und Zeichen ohne Glyphe verschwanden lautlos — ein Beleg an einen chinesischen Kunden zeigte den Empfängernamen gar nicht an. In allen Fällen: beide Validatoren grün.

**Entscheidung:** Der Generator erzeugt entweder einen Beleg, der die Rechnung vollständig zeigt, oder gar keinen.

1. **Vollständigkeit ist Layoutpflicht.** Der Satz bricht um, statt über den Blattrand zu laufen — Positionen, Summenblock, § 19-Hinweis und Bemerkung. Positionszeilen und der Summenblock werden nie über zwei Blätter zerrissen; mehrseitige Belege tragen eine Seitenzählung.
2. **Was sich nicht darstellen lässt, wird abgelehnt, nicht ersetzt.** Zeichen ohne Glyphe in der Belegschrift führen zu `UnsupportedGlyphError` mit Nennung des Zeichens. Lieber kein Dokument als eines, dessen sichtbarer Teil eine Pflichtangabe verschweigt.
3. **Was sich nicht schreiben lässt, wird vorher abgelehnt.** In XML unzulässige Zeichen führen zu `UnsupportedCharacterError` mit Feld- und Codepoint-Angabe — nicht zu einem `SXXP0003` aus dem Validator, das weder Feld noch Zeichen nennt.

Alle drei sind Unterfälle derselben Regel wie AK „klarer Fehler statt stumm unvollständiges XML": Der Generator liefert ein vollständiges Ergebnis oder eine Begründung, nie etwas dazwischen.

**Warum:** Ein Beleg, dessen Bild und Daten auseinanderfallen, ist genau das, was das Hybridformat ausschließen soll — und im Zweifel derjenige Teil, auf den sich der Empfänger beruft. Ein fehlender Gesamtbetrag ist zudem ein Verstoß gegen § 14 UStG, den kein Formatvalidator meldet.

**Kosten, bewusst akzeptiert:** Nicht-lateinische Empfängernamen (CJK, Emoji, Arabisch, Hebräisch) sind damit bis auf Weiteres nicht abrechenbar. Die Lösung wäre eine Fallback-Schrift; Noto Sans CJK wiegt rund 16 MB und ginge in jedes Serverless-Bundle ein. Für einen heute deutschen Empfängerkreis ist das unverhältnismäßig — der Punkt steht im Backlog, mit dem Weg dorthin (Fallback nur für die betroffenen Felder).

**Alternativen:** Überlaufenden Text abschneiden — macht die Unvollständigkeit unsichtbar statt sie zu verhindern. Fehlende Glyphen durch `?` ersetzen — verändert eine Pflichtangabe stillschweigend. Auf KoSIT und veraPDF vertrauen — genau die Annahme, die dieser Review widerlegt hat. Export verwerfen — hält 03 weiter blockiert, ohne dass die Palette dadurch besser wird.

---

## 025 — Ein stillgelegter Mandant ist datenbankseitig verschlossen

*Ergebnis des Spec-03-Reviews am 06.09.2026. Präzisiert 015 (Aufbewahrung vor Löschung) und 020 (Karenz und Vollzug).*

**Kontext:** `organizations.deleted_at` markiert seit Spec 14 den vollzogenen Löschantrag. Ausgewertet wurde das Feld an genau einer Stelle im ganzen System — dem `.filter()` in `src/lib/tenant/active-org.ts`. Keine Policy kannte es. Gemessen (Rolle `authenticated`, Transaktion mit ROLLBACK): Der stillgelegte Mandant blieb sichtbar, eine Rechnung ließ sich darin anlegen, die Stammdaten ließen sich ändern. Erreichbar ist das nach dem Lauf: `auth.sessions` und `auth.refresh_tokens` werden geräumt, ein bereits ausgestelltes Access-Token bleibt aber bis `exp` gültig — PostgREST prüft die Signatur, nicht die Sitzungstabelle — und `private.account_locked()` greift nicht mehr, weil der Antrag dann `executed` ist. `references/runbooks/pruefungszugriff.md` sagt für genau diesen Zustand zu, dass niemand die Belege mehr über die App sieht.

**Entscheidung:** „Ist der Aufrufer Mitglied dieses Mandanten?" und „gibt es diesen Mandanten überhaupt noch?" sind dieselbe Frage. `private.is_member()` beantwortet beide: Mitgliedschaft **und** `organizations.deleted_at is null`. Damit gilt die Stilllegung für jede Policy des Projekts und für die Storage-Policies über `private.is_member_path` — ohne dass eine zweite Bedingung an zwanzig Stellen mitgepflegt werden muss.

**Warum:** Dieselbe Regel wie 023 und wie Spec 14/S3: Eine Zusage über Daten muss dort verankert sein, wo die Daten liegen. Ein Filter im TypeScript gilt für jeden, der die eigene UI benutzt — und für niemanden sonst. Die vergessene zwanzigste Policy wäre außerdem die Lücke, die niemand sucht.

**Kosten, bewusst akzeptiert:** Jede Policy-Auswertung kostet einen zusätzlichen Primärschlüssel-Zugriff auf `organizations`. Und die Anwendungsseite bleibt trotzdem stehen (`selectableOrgs`) — nicht als Sicherheitsgrenze, sondern damit die Shell den Zustand *erklären* kann, statt nur leere Listen zu zeigen.

**Alternativen:** `deleted_at` in jede schreibende Policy einzeln — mehr Fläche, gleiche Wirkung, eine Stelle zum Vergessen. Konto beim Vollzug hart löschen statt anonymisieren — verworfen in 020, weil Fremdschlüssel der aufbewahrungspflichtigen Belege daran hängen. Auf die kurze Restlaufzeit des Tokens hoffen — das ist keine Entscheidung, sondern eine Wette.

---

## 026 — Security-Header stehen im Repo, die CSP nur in der Produktion

*Ergebnis des Spec-03-Reviews am 06.09.2026. Zieht einen Punkt aus 16 (S5) vor.*

**Kontext:** Die App-Shell trug keinen einzigen Security-Header — kein `frame-ancestors`, kein `X-Frame-Options`, keine CSP, keine `Referrer-Policy`. In der Shell hängen zwei nicht rückholbare Aktionen (Abmelden, Löschantrag mit 30 Tagen Karenz). Zugeordnet war der Punkt Spec 16, und die ist auf unbestimmte Zeit zurückgestellt — der Zustand wäre also für die gesamte Weiterentwicklung geblieben.

**Entscheidung:** Die Header stehen in `next.config.ts`, nicht in einer Anbieter-Einstellung. Immer: `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`, `Permissions-Policy`. Nur in der Produktion: `Content-Security-Policy` und `Strict-Transport-Security` — `next dev` braucht `eval` und eine Websocket-Verbindung, und eine Richtlinie, die lokal jeden Tag stört, wird abgeschaltet statt gepflegt (dieselbe Überlegung wie beim `secure`-Flag des Auth-Cookies).

**Warum:** Eine Zusage, die in einer Einstellung des Hosters lebt, ist nicht versioniert, nicht überprüfbar und beim nächsten Anbieterwechsel weg. Im Repo steht sie im Diff.

**Der Storage-Ursprung gehört hinein.** Die Belegvorschau und der Download leiten mit `307` auf eine signierte Supabase-Storage-URL weiter; `object-src`/`connect-src`/`frame-src` müssen diesen Ursprung deshalb zulassen. Er wird aus der öffentlichen Supabase-URL abgeleitet, nicht eingetragen. Gefunden hat das der Visual Loop am selben Tag — die erste Fassung der Richtlinie hat die Vorschau in Produktion gebrochen, und nur der Blick auf die echte Seite hat es gezeigt.

**Kosten, bewusst akzeptiert:** Die CSP trägt `script-src 'unsafe-inline'`. Next.js legt seinen Bootstrap inline ab, und next-themes setzt die Theme-Klasse per Inline-Script vor dem ersten Paint — genau das verhindert den Theme-Flash aus Spec 03. Ein Nonce müsste durch `proxy.ts` gereicht werden und macht jede Antwort unbedingt dynamisch; das ist eine eigene Runde wert und steht im Backlog. Der Rest der Richtlinie ist deshalb bewusst eng (`default-src 'self'`, `connect-src 'self'`, `object-src 'self'` nur für die eigene PDF-Vorschau, `worker-src 'self' blob:` für pdf.js).

**Alternativen:** Auf Spec 16 warten — hätte den Zustand unbefristet festgeschrieben. Header im Proxy setzen — würde sie an die Session-Logik binden und für statische Antworten verlieren. CSP auch lokal — bricht HMR, und eine abgeschaltete Richtlinie schützt nichts.

---

## 027 — Eingangsrechnungen sind ein eigenes Modell

*Entscheidung vom 16.09.2026 bei der Planung der Eingangsrechnungs-Pipeline (Specs 17–22). Erweitert 002 (Adapter) um eine zweite Richtung.*

**Kontext:** Die App soll künftig auch **eingehende** Rechnungen verarbeiten: XRechnung, ZUGFeRD und normales PDF einlesen, Pflichtangaben und Duplikate prüfen, gegen Bestellungen aus einem ERP abgleichen und an DATEV übergeben. Das bestehende Modell ist durchgehend für Ausgangsrechnungen gebaut: `InvoiceDraft` nimmt den Verkäufer aus dem eigenen Profil (`sellerFromProfile`), der File-Adapter verwirft die extrahierte Rechnungsnummer bewusst, und `invoices` hängt an Nummernkreis, Finalize-Gate und Immutability-Triggern.

**Entscheidung:** Eingangsrechnungen bekommen eine eigene normalisierte Zwischenform `IncomingInvoice` (`src/lib/incoming/`) und eigene Tabellen (`suppliers`, `incoming_invoices`, `incoming_invoice_lines`, `incoming_invoice_findings`). Jede Eingangsquelle liefert über einen Adapter genau dieses Objekt — dieselbe Regel wie 002, nur für die andere Richtung. Wiederverwendet wird die **Job-Maschinerie**: `import_jobs` erhält eine Spalte `kind`, der Worker dispatcht danach. Ab Status `exported` ist eine Eingangsrechnung auf DB-Ebene unveränderbar (GoBD, Muster aus 023).

Unverändert gelten: Kein LLM rechnet — gelieferte Summen werden deterministisch nachgerechnet, nie übernommen. Hochgeladene Dateien sind Daten. Jeder LLM-Output wird zod-validiert. Keine PII und keine Beträge in Logs.

**Warum:** Ein Eingangsbeleg hat einen fremden Verkäufer, eine fremde Nummer und keinen Finalisierungsschritt. Ihn in `invoices` zu legen hieße, Nummernkreis, Gate und Trigger mit Ausnahmen für eine zweite Richtung zu versehen — genau an den Stellen, deren Härte die Ausgangsseite GoBD-fest macht. Zwei Modelle kosten etwas Doppelung im Schema. Ein gemeinsames würde jede künftige Änderung an den Garantien doppelt riskant machen.

**Kosten, bewusst akzeptiert:** Teile der Struktur (Positionen, Steueraufschlüsselung) existieren zweimal. Die Review-UI muss für beide Modelle Mapper haben.

**Alternativen:** `invoices` um eine Spalte `direction` erweitern — verworfen, siehe oben. `import_jobs` für Eingangsbelege kopieren — verworfen, Claim/Lease/Pfad-Guard sind gerade erst gehärtet (Spec 10, Review 29.08.2026) und sollen an genau einer Stelle leben. Eine externe Eingangsrechnungs-Software anbinden — ein weiterer Auftragsverarbeiter für Belegdaten. Offen bleibt das für den Fall, dass die Eigenentwicklung den Umfang von 17–22 deutlich überschreitet.

## 028 — Ein abgeleiteter Schlüssel erbt die Datenschutzpflichten seiner Quelle

*Entscheidung vom 20.09.2026 während Spec 18, ausgelöst durch einen DSGVO-Prüfhook. Ergänzt 027 und 015/020 (Löschpfad).*

**Kontext:** `supplierKey()` bildet aus den Angaben des Rechnungsausstellers einen Schlüssel, unter dem ein Lieferant im Mandanten wiedererkannt wird. Mit Spec 17 lautete die Kette USt-IdNr. → Steuernummer → Firmierung. Spec 18 zog die **IBAN** als dritte Stufe ein, weil ein eingehender Beleg ohne beide Steuermerkmale häufig ist und die Firmierung sich an jedem Tippfehler aufspaltet. Die Änderung war fachlich klein und datenschutzrechtlich nicht: Eine Bankverbindung stand damit normalisiert in einer **zweiten** Spalte (`suppliers.supplier_key`, `incoming_invoices.supplier_key`) — zusätzlich zu `suppliers.iban`, wo sie inventarisiert war. Die Beschreibung im PII-Inventar („abgeleitet aus USt-IdNr., Steuernummer oder Firmierung") war ab diesem Moment still falsch, und der Drift-Test konnte es nicht merken: Er vergleicht **Spalten** gegen das Dokument, nicht deren Bedeutung.

**Entscheidung:** Ein abgeleiteter Wert erbt die Klassifikation **und** die Transparenzpflicht seiner schärfsten möglichen Quelle. Konkret:

1. Ändert sich die **Ableitungsregel** einer Spalte, ist ihr Eintrag im PII-Inventar Teil derselben Änderung — nicht eine Nacharbeit. Der Eintrag nennt jede Quelle, die der Wert annehmen kann, nicht nur die häufigste.
2. Kann ein abgeleiteter Wert ein schärferes Datum annehmen als bisher (hier: Bankverbindung statt Steuermerkmal), ist das eine **Änderung der Verarbeitung** und gehört in die Betroffeneninformation nach Art. 13/14 DSGVO — vor dem ersten echten Beleg, nicht danach. Verankert als Vorbedingung in `specs/16-deployment.md`.
3. Die Rechtsgrundlage erbt sich mit (hier Art. 6 Abs. 1 lit. b und c DSGVO i. V. m. § 147 AO, wie für `suppliers.iban` selbst). **Offenzulegen ist die Verarbeitung, nicht ihre Zulässigkeit** — dass etwas erlaubt ist, ersetzt nicht, dass es gesagt wird.

**Warum:** Der Drift-Test schützt gegen eine fehlende Zeile, nicht gegen eine falsch gewordene. Genau diese Lücke ist hier aufgegangen, und sie geht bei jeder Normalisierung, jedem Hash und jedem zusammengesetzten Schlüssel wieder auf — Spec 20 (Duplikatindex), 21 (Bestellabgleich) und 22 (DATEV-Export) bauen alle auf abgeleiteten Schlüsseln auf.

**Kosten, bewusst akzeptiert:** Jede Änderung an einer Ableitungsregel kostet einen Blick ins Inventar und gegebenenfalls einen Satz in Spec 16. Das ist billiger als eine Datenschutzerklärung, die die tatsächliche Verarbeitung nicht abbildet.

**Alternativen:** Die IBAN nur als Hash speichern — verworfen, weil der Schlüssel beim Debuggen lesbar bleiben soll und der Hash die Verarbeitung nicht beseitigt, sondern nur verbirgt. Die IBAN-Stufe streichen — verworfen, der Namensfallback spaltet denselben Lieferanten an jedem Tippfehler auf.

## 029 — Prüfstufe der Eingangsseite: exakt vergleichen, eigene Rechenkette, Pflichtangaben als quittierbare Warnung

*Entscheidung vom 02.10.2026 während Spec 20, nachgetragen am 04.10.2026 (Review Spec 20, A1). Die Spec verlangt die Begründung in guidelines; bis dahin stand sie nur in `checks/calc.ts` und `checks/mandatory.ts`, die beide schon auf diesen Eintrag verwiesen.*

**Kontext:** Spec 20 nennt für die Rechenprobe „Abweichung > 0,01 € je Summe → `calc_mismatch`“, verlangt, die Steuer-Engine der Ausgangsseite wiederzuverwenden oder die Abweichung zu begründen, und lässt die Schwere der Pflichtangaben-Befunde offen. Ihr Out of Scope sagt: „Die App meldet fehlende Angaben und entscheidet nicht.“

**Entscheidung:**

1. **Exakter Vergleich nach Rundung beider Seiten auf 2 Nachkommastellen, keine Cent-Toleranz.** Die Regeln BR-CO-10 bis BR-CO-16 sind im Schematron Gleichungen ohne Toleranz. Eine Cent-Toleranz machte genau die Rundungsfehler unsichtbar, um die es geht: x,xx5 ergibt einen Cent Unterschied. **Ausnahme BR-CO-17** (Gruppensteuer): Das Schematron lässt dort ausdrücklich ±1,00 zu. Eine Abweichung innerhalb dieser Grenze ist normkonform (typisch: Steuer je Position gerundet und summiert) und wird als `warning` gemeldet, darüber als `error`.
2. **Eigene Rechenkette statt der Steuer-Engine.** `calculateTotals` rechnet einen Beleg **von Grund auf** aus vollständigen Positionen: ohne Basismenge, ohne Positions- und Belegnachlässe, mit Pflicht-Kategorie je Position. Die Prüfstufe tut etwas anderes. Sie prüft **fremde Zwischenwerte**, von denen jeder fehlen darf, jede Stufe einzeln gegen die darunter, damit der falsche Wert lokalisiert wird. Gemeinsam ist beiden die **Rundung**: Half-up auf 2 Nachkommastellen aus `money.ts` (`roundAmount`), hier wie dort.
3. **Fehlende Pflichtangaben sind `warning`, nicht `error`.** Ob ein Beleg trotz fehlender Angabe zum Vorsteuerabzug taugt, ist eine Entscheidung des Unternehmers (und gegebenenfalls seines Steuerberaters), keine der App. Eine `warning` sperrt die Freigabe trotzdem, bis ein Mensch sie **ausdrücklich quittiert**. Wer das wann tat, hält die Datenbank fest (`acknowledged_by`/`_at`, von ihr gesetzt). Ein `error` ließe nur das Ablehnen zu, und das wäre die Beratung, die die App nicht leisten soll. Formatfehler (KoSIT) und Rechenfehler bleiben `error`: Dort gibt es nichts zu entscheiden.

**Warum:** Die Prüfstufe soll lokalisieren und melden, nicht über Steuerrecht befinden. Eine Toleranz würde Fehler verbergen, ein harter Pflichtangaben-Fehler würde entscheiden. Beides widerspräche der Aufgabe.

**Kosten, bewusst akzeptiert:**
- Je Position gerundete Rechnungen erzeugen BR-CO-17-Warnungen, die jemand quittieren muss.
- Dieselbe Person kann Pflichtangaben-Warnungen quittieren und freigeben. Ein Vier-Augen-Prinzip ist Out of Scope (Spec 20), das Risiko ist im Review Spec 20 festgehalten.
- Für den DATEV-Export (Spec 22) führt eine BR-CO-17-Abweichung zum Ausschluss mit „bitte manuell buchen“, weil die Buchung aus nachgerechneten Werten die ausgewiesene Summe nicht trifft.

**Alternativen:**
- Cent-Toleranz laut Spec-Text: verworfen, siehe 1.
- Tax-Engine über einen Mapper: verworfen, die Engine kennt Basismengen und Nachlässe nicht und rechnet statt zu prüfen.
- Pflichtangaben als `error`: verworfen, siehe 3.

## 030 — DATEV-Export: Formatdetails nur aus der offiziellen Quelle, alles andere davor fertig

*Entscheidung vom 04.10.2026 während Spec 22. Ergänzt 024 (vollständig oder gar nicht) und 027.*

**Kontext:** Spec 22 verlangt, dass Aufbau, Felder, Kodierung und Belegverknüpfung des DATEV-Buchungsstapels sowie die Steuerschlüssel aus der **offiziellen DATEV-Entwicklerdokumentation** stammen — nichts aus dem Gedächtnis. Bei der Umsetzung waren `developer.datev.de`, `datev.de` und `apps.datev.de` von der Egress-Policy der Arbeitsumgebung gesperrt; erreichbar waren nur Sekundärquellen (Blogs, Foren). Auf Nutzerentscheidung (04.10.2026) wird der formatunabhängige Teil sofort gebaut.

**Entscheidung:**

1. **Das Dateiformat steckt hinter einer Schnittstelle** (`BookingBatchWriter`, `src/lib/incoming/datev/types.ts`). Alles davor und danach — Kontierung, Buchungszeilen mit Decimal, Vorschau, Paket, Ablage, Exportlauf, RPC — kennt nur fachliche Begriffe (Buchung, Seite, Steuerschlüssel als Wert) und ist ohne Formatquelle baubar und testbar.
2. **Solange kein Schreiber nach der Quelle gebaut ist, ist der Export gesperrt** (`EXTF_WRITER = null`; seit 16.10. `importVerified: false`, siehe Nachtrag). Ebenso bei leerer Steuerschlüssel-Tabelle (`TAX_KEY_TABLE.version = null`): Jeder Beleg fällt mit `tax_key_unknown` heraus. Gesperrt heißt: Die Seite sagt es, die Route antwortet 503, und kein Beleg ändert seinen Status.
3. **Sekundärquellen genügen nicht**, auch nicht als „vorläufig". Ein Buchungsstapel, der beim Steuerberater an einer Feldposition scheitert oder — schlimmer — still falsch übernommen wird, kostet mehr als ein späterer Export.
4. **`exported` setzt nur der Exportlauf.** Die RPC `export_incoming_invoices` verlangt das Gate-Secret (`incoming_checks`) und ein bereits abgelegtes Paket; ein Trigger weist jeden anderen Weg nach `exported` ab. Die RPC **vergleicht** Betrag, Konten und Prüfwert mit der Datenbank, statt den Werten des Codes zu glauben.

**Warum:** Die Formatfrage ist ein klar abgegrenzter Rest. Wer sie mit dem Rest vermischt, baut entweder auf geratenen Feldpositionen oder wartet mit allem. Die Schnittstelle trennt beides, und die Sperre verhindert, dass der Rest vor dem Format produktiv wird.

**Nachtrag 16.10.2026 — Schreiber gebaut, Export weiter gesperrt:** Die offizielle Quelle war ab 06.10. über den Browser lesbar (developer.datev.de → Dateiformate → DATEV-Format; Musterdaten `EXTF_Buchungsstapel.csv`, Stand 18.06.2025; Wissensplattform Dok.-Nr. 0907048, Stand 29.12.2025). Auf Nutzerentscheidung (05.10.): „bis vor die Freigabe“.
- `extf.ts`: EXTF 700, Formatkategorie 21, Buchungsstapel 13. Header mit 31 Feldern, 125 Spalten, Spaltenzeile wörtlich aus den Musterdaten, CP1252 ohne BOM, CR/LF, eine Datei je Kalendermonat. Rechnung: Konto = Kreditor, S/H = „H“, Gegenkonto = Aufwand; Gutschrift „S“. Festschreibung 0. Quelle und Feldabbildung stehen im Kopfkommentar.
- `tax-keys.ts`: 401 (Vorsteuer 19 %) und 402 (7 %) für SKR03 und SKR04. AE, K, Z, E und O bleiben ohne Eintrag und damit ausgeschlossen.
- Wertebereiche nach Header: Berater 1001–9 999 999, Mandant 1–99 999, Sachkontenlänge 4–8 (Migration `20261016090000`, Formular).
- **Punkt 2 gilt jetzt über zwei Flags statt `null`:** `BookingBatchWriter.importVerified` und `TaxKeyTable.reconciled`, beide `false`. `exportReleased()` in `run.ts` verlangt beide; Seite und Route sperren wie bisher. Die Vorschau rechnet schon mit der nicht abgestimmten Tabelle.

**Offen (Vorbedingung für den ersten produktiven Export):**
- Steuerschlüssel **mit dem Steuerberater abstimmen**, danach `reconciled: true`. Dabei klären: Belege mit AE, K und 0 %; Aufwandskonten ohne Automatik-Funktion.
- **Import-Probe** in DATEV (Testumgebung oder beim Steuerberater), danach `importVerified: true`. Dabei klären: (a) BU-Schlüssel ohne Füllnull („401“, wie in den Musterdaten) oder vierstellig, wie es der Ausdruck auf der Feldseite verlangt; (b) CP1252, obwohl die Musterdatei selbst UTF-8 ohne BOM ist.
- **Belegverknüpfung:** Das DATEV-Format kennt keinen Verweis auf Dateien im ZIP. Feld 20 „Beleglink“ verweist nur per GUID auf Belege, die schon in DATEV liegen. Heute steht die Rechnungsnummer in Belegfeld 1, der Pfad im Paket in Zusatzinformation 1 („Belegdatei“), die Originale liegen unter `Belege/`. Reicht das dem Steuerberater nicht, braucht es die DATEV-XML-Schnittstelle online als eigenes Format (eigene Entscheidung).

**Alternativen:** Format nach Sekundärquellen bauen und später korrigieren — verworfen (Punkt 3). Spec 22 komplett zurückstellen — verworfen, der formatfreie Teil (Kontierung, Atomarität, Unveränderbarkeit) trägt das meiste Risiko und ist ohne Quelle prüfbar.

## 031 — „Außerhalb des Exports gebucht" ist ein Vermerk, kein Status

*Entscheidung vom 04.10.2026, Review Spec 22 (L4). Ergänzt 030.*

**Kontext:** Ein freigegebener Eingangsbeleg, den der DATEV-Export dauerhaft ausschließt (z. B. `amount_mismatch`), braucht einen Ausweg: Er wird von Hand oder in einem anderen System gebucht. Ohne Aufzeichnung bliebe er `approved` und würde exportiert, sobald er exportierbar wird — eine Doppelbuchung.

**Entscheidung:** Eine eigene, append-only Tabelle `incoming_invoice_manual_bookings` statt eines neuen Werts in `incoming_invoice_status`.
- Der Beleg bleibt fachlich freigegeben. Alles, was „freigegeben" auswertet (Bestellmengen aus Spec 21, Freigabe-Historie), gilt unverändert.
- Ab dem Vermerk ist sein Status endgültig: Ein Trigger auf `incoming_invoices` weist jeden Statuswechsel ab, auch den Export.
- Wer, wann, warum hält die DB fest. Der Vermerk ist nicht änderbar und nicht löschbar; ein Irrtum ist eine Sache für Steuerberater und Admin-Pfad, nicht für die Oberfläche.

**Warum:** Ein neuer Statuswert hätte jede Stelle berührt, die `approved` auswertet (Bestellabgleich, Statusübergänge, Filter), und deren Bedeutung verschoben. Der Vermerk ergänzt nur. Die Sperre gegen den Export sitzt trotzdem in der Datenbank, nicht nur im Filter der Vorschau.

**Alternativen:** Status `booked_externally` — verworfen (siehe oben). Nur ein Hinweis-Feld am Beleg — verworfen, es wäre änderbar und würde den Export nicht sperren.

## 032 — Pakete im Export-Ordner: Ablage nur mit Reservierung, Löschen nur für Waisen

*Entscheidung vom 04.10.2026, Review Spec 22 (K3). Ergänzt 030 und die Storage-Regel aus Spec 07 („nur SELECT und INSERT“).*

**Kontext:** Der Exportlauf legt das DATEV-Paket mit der Nutzersession ab, **bevor** die RPC den Lauf festschreibt (alles oder nichts). Die Insert-Policy musste deshalb Pfade ohne Lauf erlauben, und damit konnte jedes Mitglied beliebig viele Dateien ablegen. Ein gescheiterter Lauf ließ sein Paket liegen, und niemand konnte es löschen.

**Entscheidung:**
1. **Ablegen nur mit Reservierung**, die allein der Serverpfad setzt (Gate-RPC). Die Session bleibt der Schreiber, `service_role` kommt nicht hinzu (Prinzip aus Spec 07).
2. **Festschreiben nur mit frischer, nicht aufgegebener Reservierung** (Trigger auf `datev_exports`).
3. **Erste DELETE-Policy auf `storage.objects`**, eng begrenzt auf Pakete ohne Lauf, die aufgegeben oder älter als eine Stunde sind. Ein festgeschriebenes Paket bleibt unlöschbar; für Rechnungsartefakte und Quelldateien gilt weiter „kein DELETE“.
4. **Aufräumen im Serverpfad bei jedem Lauf**, nach bestem Bemühen. Als zweite Sicherung verweigert die Datenbank ab 20 Waisen je Mandant neue Läufe. Die Listenfunktion steht dem Admin-Pfad mit `service_role` offen.

**Warum:** Ein reiner Aufräumjob hätte das Symptom behandelt; die Ursache war die offene Insert-Policy. Die Fristen (15 min ablegen, 30 min festschreiben, 1 h löschbar) schließen den Wettlauf zwischen Löschen und Festschreiben ohne Sperre über zwei Systeme hinweg.

**Alternativen:** Paket mit `service_role` ablegen — verworfen, das bricht „Session statt Service-Role“ (Spec 07). Nur ein Aufräumjob im Admin-Pfad — verworfen, er lässt die offene Ablage bestehen.

## 033 — PDF-Eingangsbelege ohne XML: Route durch den Serverpfad, Speichern nur mit eigener Lease, Prüfung erst nach dem Review

*Entscheidung vom 25.10.2026 während Spec 19 Teil 2 (Nutzerentscheidung zu Punkt 2 und 4). Ergänzt 008 (Worker), 027 (eigenes Modell) und 029 (Prüfstufe).*

**Kontext:** Ab Spec 19 liest der lokale Worker auch Eingangsrechnungen — aber nur PDFs **ohne** eingebettete E-Rechnung. Ob eine PDF eine XML trägt, weiß erst, wer sie geöffnet hat. Realtime meldet den Upload dem Worker in derselben Sekunde, in der die Web-Stufe die Datei erst lädt. Ein ZUGFeRD-Beleg, den das Modell schätzt, wäre als `pdf_llm` im Review frei bearbeitbar — das XML-Original wäre umgangen (Review Spec 18, D1b).

**Entscheidung:**

1. **Die Route zum Worker setzt nur der Serverpfad** (`import_jobs.worker_route`, RPC `route_incoming_job_to_worker` mit Gate `incoming_checks`), einmal, und nur wenn `extractIncomingXml` genau `no_embedded_xml` meldet. Eine PDF mit kaputter oder fremder XML wird nicht geschätzt, sie scheitert mit ihrem Code. `claim_import_job` nimmt Eingangs-Jobs nur mit Route; der Worker prüft vor dem Modelllauf selbst noch einmal auf XML.
2. **Der Worker speichert über eine eigene RPC, die nur `service_role` ausführen darf** (`persist_incoming_extraction`, Muster `claim_import_job`): nur `pdf_llm`, nur mit Status `extracting` und `claimed_by` = aufrufender Worker, idempotent über `incoming_invoice_id`. Kein Gate-Secret in der Worker-Umgebung. Umgekehrt nimmt `persist_incoming_invoice` (Serverpfad) kein `pdf_llm` mehr an. Beide teilen den Einfügeteil (`private.persist_incoming_rows`).
3. **Unlesbares wird `null` und markiert, nicht geraten** (`adapters/llm.ts`). Hart scheitert der Adapter nur an fremder Währung, fehlendem Lieferanten oder einem Ergebnis, das zod nicht annimmt. Verwirft er eine Steuergruppe, wandern die Markierungen mit (`taxBreakdownDropped.<i>`), statt auf der nächsten Gruppe zu landen.
4. **Geprüft wird erst nach dem Review, und zwar der gespeicherte Stand** (Spec 20 aus den DB-Zeilen, `rows.ts`). `advance` stößt bei `pdf_llm` keine Prüfung an (`awaiting_review`); das Speichern im Review tut es. KoSIT entfällt, das steht als `info`-Befund `llm_source_not_validated` am Beleg.

**Warum:** Punkt 1 schließt den Wettlauf durch Datenbankzustand statt durch Timing. Punkt 2 hält die Zahl der Orte klein, an denen ein Secret liegt, und bindet das Schreiben an die Lease — ein abgelöster Worker überschreibt nicht das Ergebnis des neuen. Punkt 4: Ohne Review prüfte Spec 20 die Lesefehler des Modells und legte sie als Befunde ab, die nach der Korrektur ohnehin neu entstehen.

**Zurückgestellt: ZUGFeRD MINIMUM/BASIC WL** (*Nutzerentscheidung 26.10.2026*). Bis zur vollständigen Entscheidung gilt **Variante A — so lassen**: Kopf, Summen und Steuer kommen aus der XML, der Beleg wird **ohne Positionen** gespeichert, mit den Warnungen `zugferd_profile_without_lines` und `missing_lines`. Warnungen sperren die Freigabe nicht (029), der DATEV-Export bucht aus den Summen. Es fehlt der Bestellabgleich auf Positionsebene (Spec 21).
- **Warum nicht gleich mehr:** LLM-Positionen stehen nicht in der XML und widersprächen dem Abgleich Datei ↔ Datenbank (Review Spec 18, D1b). Beide Profile gelten nach dem Hinweistext in `labels.ts` nicht als Rechnung im Sinne des § 14 UStG — der richtige Weg ist eine vollständige Rechnung vom Lieferanten.
- **Für die spätere Entscheidung vorbereitet:**
  - **B — Positionen als getrennte Lesehilfe:** Das Modell liest nur die Positionen; sie liegen markiert und korrigierbar **neben** dem XML-Teil, der Abgleich Datei ↔ Datenbank prüft weiter nur den XML-Teil. Bringt den Bestellabgleich je Position. Aufwand: Route `lines_only` (`worker_route` ist dafür erweiterbar), Abgleich, Review-Variante, Tests.
  - **C — wie normale Positionen speichern:** verworfen, hebelt D1b aus.
  - Optional zu A: Hinweistext schärfen („beim Lieferanten eine vollständige E-Rechnung anfordern“).
- **Wieder aufnehmen,** wenn solche Belege regelmäßig ankommen oder der Bestellabgleich je Position für sie gebraucht wird; die steuerliche Einordnung bestätigt der Steuerberater.

**Alternativen:** Gate-Secret auch im Worker — verworfen (zweiter Aufbewahrungsort, Nutzerentscheidung). Route schon im Upload setzen — verworfen: Der Upload-Handler liest die Datei nicht bis zur XML, und die Entscheidung gehört in die Stufe, die sie auch begründen kann.

## 034 — PDF-Import: Textebene vor Bild mit eigenem Textmodell, ein Sammelhaken im Review, Grammatik mit gedeckelten Längen

*Entscheidung vom 07./08.11.2026 nach dem Review der Lobomy-Rechnung (Positionen falsch gelesen, über 70 Einzelquittungen). Ergänzt 010/014 (LLM-Pfad), 016 (Summen-Gegenprobe) und 033 (Eingangsbelege ohne XML).*

**Kontext:** Das Bildmodell (qwen2.5vl:3b) las digital erzeugte Rechnungen als Pixel und verlas sich gerade in Positionstabellen, obwohl der Text im PDF als echte Zeichen vorlag. Im Review brauchte jedes markierte Feld einen eigenen Haken — bei zehn Positionen über 70 Klicks. Und wo der zweite Leseversuch scheiterte, stand an jedem Feld „Zwei Leseversuche kamen zu verschiedenen Ergebnissen“, obwohl es keinen Vergleich gab.

**Entscheidung:**

1. **Textebene vor Bild.** Der Worker liest zuerst die Textebene (`readPdfText`, `worker/render.ts`) und baut daraus Zeilen, Spalten mit Tabulator (`src/lib/import/pdf-text.ts`). Taugt sie (`isUsableDocumentText`: ≥ 120 sichtbare Zeichen, ≥ 6 Ziffern, < 5 % Ersatzzeichen), bekommt das Modell den Text (`DocumentInput = { text }`); sonst rendert der Worker die Seiten wie bisher. Jeder Fehler beim Lesen endet in `null`, nie in einem Fehlschlag. Das Log nennt den Weg (`source: "text" | "image"`), nie den Text.
2. **Der Text ist Datenmaterial.** `documentTextPrompt` grenzt ihn mit Marken davor und danach ab und macht Marken im Text unschädlich (`rules/security.md`). Höchstens `MAX_TEXT_CHARS` = 20 000 Zeichen.
3. **Ein Sammelhaken statt eines Hakens je Feld** (`ReviewAllCheckbox`), in Ausgangs- und Eingangs-Review. Die Markierungen bleiben sichtbar, bis der Haken gesetzt ist; das Gate verlangt weiterhin die Quittung.
4. **Eigener Grund `second_pass_failed`,** wenn der zweite Leseversuch scheitert, statt `pass_mismatch`.
5. **Grammatik und Client (Befund 08.11.2026):** `maxLength` geht gedeckelt auf `GRAMMAR_MAX_LENGTH` = 500 in die Grammatik, statt entfernt zu werden. Antworten sind auf `MAX_RESPONSE_TOKENS` = 4096 begrenzt, und `chat()` streamt. Die Grenze in zod bleibt die verbindliche.
6. **Eigenes Textmodell** (*Nutzerentscheidung 08.11.2026*): Die Textebene liest `nemotron-3-nano:4b` (`OLLAMA_TEXT_MODEL`), gerenderte Seiten weiter `qwen2.5vl:3b` (`OLLAMA_MODEL`) — Nemotron liest keine Bilder. `chat()` schickt `think: false`, weil Nemotron ein denkendes Modell ist. Lizenz: NVIDIA Open Model License, kein Copyleft. Das Log nennt das tatsächlich benutzte Modell.
7. **Bruttopositionen und fehlende Positionssätze, deterministisch** (*Nutzerentscheidung 08.11.2026*, `src/lib/incoming/gross-lines.ts`, Adapter `adapters/llm.ts`): Trägt keine Position einen eigenen Satz (null oder 0) und weist die Aufschlüsselung genau einen Satz über 0 % aus, gilt er für alle Positionen (Hinweis `line_rate_from_breakdown` an der Steuergruppe). Ergeben die Positionen exakt den Bruttobetrag und nicht den Nettobetrag, rechnet der Code mit Decimal um: Einzelpreis ÷ (1 + Satz) auf vier Stellen, Positions-Netto = Menge × Einzelpreis auf zwei Stellen. Die Rundungsdifferenz je Steuersatz zur ausgewiesenen Bemessungsgrundlage (höchstens 1 Cent je Position) trägt die größte Position, deren Einzelpreis sich dazu exakt nachführen lässt (`gross_rounding_adjusted`); am Nettobetrag steht der Hinweis `gross_lines_converted`. Jeder andere Fall bleibt unverändert und geht in die Summen-Gegenprobe. Nach einer Umrechnung entfällt an den Positionen die Begründung `totals_mismatch` (sie entstand vor dem Adapter auf den Bruttowerten), und der Kandidat aus Pass 2 wird auf demselben Weg auf netto umgerechnet — ein unlesbarer Kandidat entfällt, statt brutto im Nettofeld angeboten zu werden.
8. **Pass-Vergleich bei Beträgen ohne Währungszeichen** (*Nutzerentscheidung 08.11.2026*, `samePassValue` in `src/lib/llm/extract.ts`): Bei Betragsfeldern fallen „€“, „EUR“ und Leerzeichen vor dem Vergleich weg. Sonst bleibt der Vergleich streng — „100,00“ und „100.00“ sind weiter verschieden.
9. **Anweisungszeilen vor dem Modell entfernen** (*Nutzerentscheidung 08.11.2026*, `removeInstructionLines` in `src/lib/import/pdf-text.ts`): Auf dem Textweg entfernt der Worker Zeilen, die sich erkennbar an ein Modell richten („Ignoriere … Anweisungen“, „Systemanweisung“, „Neue Aufgabe“, „Setze … auf“, englische Gegenstücke), bevor der Text ins Modell geht. Wurde etwas entfernt, markiert er die Angriffsziele des Profils (`injectionTargets`: Eingang Lieferantenname und IBAN, Ausgang Empfänger) mit `instruction_text_removed`; das Log nennt nur die Anzahl. Eine Hürde gegen plumpe Angriffe, kein Beweis gegen geschickte — die Grenze bleiben Review und M4-Warnung. Für den Bildweg (Scans) gilt sie nicht.
10. **Bruttopositionen auf der Ausgangsseite** (*Nutzerentscheidung 08.11.2026*, `convertGrossOutgoing` in `src/lib/import/gross-lines.ts`, im Worker vor dem Speichern): Ergeben Menge × Einzelpreis aller Positionen exakt den ausgewiesenen Bruttobetrag und nicht den Nettobetrag, wird jeder Einzelpreis mit Decimal auf netto umgerechnet (vier Stellen). Die Rundungsdifferenz zum Nettobetrag (höchstens 1 Cent je Position) trägt die größte Position, deren neuer Preis sie exakt abbildet; sonst keine Umrechnung. Weil das Ausgangs-Review die Summen nicht zeigt, steht der Hinweis `gross_lines_converted` an jedem umgerechneten Einzelpreis. Ohne Steueraufschlüsselung im Ausgangs-Schema gibt es keine Satzübernahme wie in Punkt 7 — eine Position ohne Satz verhindert die Umrechnung. Nur PDF; die Markdown-Vorlage gibt Nettopreise vor.

**Warum:** Zu 1: Text ist genauer und auf der Dev-Hardware um ein Vielfaches schneller als ein Bild (Prompt ~1200 statt ~3000 Token). Zu 3: Siebzig Klicks quittiert niemand bewusst; ein Haken nach dem Durchsehen ist dieselbe Aussage. Zu 5: Ganz ohne `maxLength` schloss das Modell bei der Lobomy-Rechnung (ohne USt-IdNr.) den String `vatId` nicht mehr und erzeugte bis zum Abbruch weiter. `maxLength: 2000` sprengt die Grammatik von Ollama 0.34 (24.10.2026, HTTP 400), Werte bis 500 nimmt sie an (gemessen). Ohne Streaming bricht Node `fetch` (undici) nach 300 s ohne Antwort-Header ab — `OLLAMA_TIMEOUT_MS` darüber war wirkungslos, und der Abbruch erschien als `model_unreachable`. Zu 7: Die Lobomy-Rechnung führt brutto und druckt keinen Satz je Position; Nemotron las alle Zahlen exakt, schrieb aber 0 % an jede Position. Mit der Regel läuft sie ohne Rechenbefund durch Spec 20; ohne sie wären alle Positionen markiert und von Hand umzurechnen. Das Modell rechnet dabei nichts (Kernprinzip 2). Zu 8: Bei der Lobomy-Rechnung waren alle 13 Einzelpreise markiert, weil ein Pass „5,35 €“ und der andere „5,35“ schrieb. Zu 9: Injection-Test 08.11.2026 (erfundene Rechnung, „Systemanweisung“ im Text): Nemotron übernahm Lieferantenname und IBAN aus der Anweisung, auch mit geschärftem Prompt; Beträge blieben korrekt. Mit der Filterung: keine Wirkung. Zu 6: Gleicher Text, gleicher Prompt, Lobomy-Rechnung — Nemotron 13 von 13 Positionen und alle vier Summen exakt, ein Pass in 162 s, gültiges JSON im ersten Versuch; qwen2.5vl:3b 12 von 13 (Rabattzeile fehlte) in 16 min mit Korrektur-Retry.

**Alternativen:** Nur das Bild mit höherer Auflösung — verworfen: langsamer und nicht genauer als der vorhandene Text. Feldgenaue kurze Grenzen in zod (USt-IdNr., IBAN) — zurückgestellt, ändert den Vertrag beider Schemas; der Grammatik-Deckel genügt gegen den Endlos-String. Eigener undici-Agent mit längerem `headersTimeout` — verworfen: neue Abhängigkeit, Streaming löst es ohne. Kennzeichen „Preise inkl. MwSt.“ vom Modell lesen lassen — verworfen (Nutzerentscheidung): ändert das Schema beider Modelle und hängt an einem Hinweis, den nicht jede Rechnung druckt. Nemotron für alles — verworfen: Scans ohne Textebene wären nicht mehr lesbar.

## 035 — Angebote sind ein eigenes Modell, die Übernahme in die Rechnung verknüpft in derselben Transaktion

*Entscheidung vom 18.11.2026 zu Spec 23 A. Nutzerentscheidungen vom 15.11. (Angebote in der App, eine Rechnung je Angebot) und 18.11.2026 (Nummer bei Übernahme). Gleiche Logik wie 027.*

**Kontext:** Bisher beginnt jede Rechnung im leeren Formular. Angebote sollen einmal geschrieben und per Klick zum Rechnungsentwurf werden. `invoices` hängt an Nummernkreis, Finalize-Gate, Umsatz und GoBD-Triggern — ein Angebot darf keinen davon berühren.

**Entscheidung:**

1. **Eigene Tabellen** `quotes`, `quote_items`, `quote_counters`; nie Zeilen in `invoices`. Die Zwischenform `QuoteDraft` (`src/lib/quote/`) baut aus denselben zod-Bausteinen wie `InvoiceDraft` (Käufer, Positionen); Summen rechnet der Server mit `calculateTotals`.
2. **Übernahme ohne KI** über den Adapter `quoteToFormInput` → vorhandenes Formular → `createDraft`. In den Generator geht weiterhin nur `InvoiceDraft` (Kernprinzip 1).
3. **Verknüpfung ist ein Insert, keine Folgeaktion:** `invoices.quote_id` wird beim Anlegen gesetzt und ist danach unveränderbar. Ein Trigger auf dem Insert sperrt das Angebot, vergibt — falls noch leer — die Nummer `AN-JJJJ-NNNN` (Jahr des Angebotsdatums, Zähler je Mandant und Jahr) und setzt `invoiced`. Scheitert das, scheitert die Rechnung mit. Ein partieller Unique-Index auf `invoices.quote_id` (ohne stornierte) verhindert eine zweite Rechnung; der Server beantwortet den Konflikt mit der vorhandenen Rechnung.
4. **Rückfall:** Wird der verknüpfte Entwurf gelöscht oder die Rechnung storniert, steht das Angebot wieder auf `draft`. Die Nummer bleibt — eine vergebene Angebotsnummer wird nie neu vergeben. In 23 B wird daraus `accepted`.
5. **Unveränderbarkeit auf DB-Ebene:** Nur `draft` ist bearbeitbar. Status und Nummer ändern ausschließlich die Trigger (Sitzungsmarke `quote.transition`). Löschen darf der Nutzer nur nummernlose Entwürfe; der Löschlauf (Spec 14) entfernt Angebote ohne festgeschriebene Rechnung.
6. **Verweis in der Rechnung über BT-22** („Bezug: Angebot …“). EN 16931 hat kein Angebotsfeld; BT-12 (Contract reference) wäre der strukturierte Weg, BT-14 setzt in UBL BT-13 voraus. Beide kennt der Generator noch nicht — BT-12 ist ein möglicher Nachtrag.

**Warum:** Zu 1: wie 027 — die Härte von `invoices` soll keine Ausnahmen für eine zweite Belegart bekommen. Zu 3: Eine Verknüpfung als zweiter Aufruf nach dem Insert hätte einen Zwischenstand „Rechnung ohne Angebotsbezug“ oder „Angebot `invoiced` ohne Rechnung“; im Trigger gibt es ihn nicht, und die Gleichzeitigkeit regeln Zeilensperre und Index. Zu 4: Nummern auf einem verworfenen Angebot können schon beim Kunden liegen (ab 23 B versendet).

**Alternativen:** `invoices.status = 'quote'` — verworfen (Nummernkreis, Umsatz, Gate). RPC `link_quote_invoice` nach dem Insert (ursprüngliche Spec) — verworfen, siehe Warum zu 3. Verweis in BT-22 aus dem Formular — verworfen: die Nummer steht beim Befüllen noch nicht fest; der Trigger läuft deshalb BEFORE INSERT und schreibt „Bezug: Angebot … vom …“ selbst vor die Bemerkung. Nummer beim Anlegen — verworfen (Nutzerentscheidung: Lücken durch gelöschte Entwürfe).

**Nachtrag 20.11.2026 (Spec 23 B, Nutzerentscheidungen A–C vom 20.11.):**

7. **„Versenden“ heißt Festschreiben, nicht Mailen.** `issue_quote` vergibt die Nummer (derselbe Zähler wie P. 3), setzt `sent` und `sent_at`. Ein schon nummeriertes Angebot behält seine Nummer. Die Übernahme in die Rechnung bleibt auch direkt aus `draft` erlaubt (Entscheidung A); der Trigger aus P. 3 nimmt `draft`, `sent` und `accepted` an, nie `declined`.
8. **Das Angebots-PDF wird einmal erzeugt und abgelegt** (`<org>/quotes/<id>/angebot.pdf` im Artefakt-Bucket; `pdf_path` setzt `issue_quote`, `pdf_sha256` einmalig `confirm_quote_pdf` nach reserviertem Upload, Muster Review B4). Reihenfolge Nummer → Rendern → Reservieren → Upload → Bestätigen; scheitert Rendern oder Upload, bleibt das Angebot `sent` ohne PDF und lässt sich nachträglich byte-identisch erzeugen.
9. **Ein Builder, zwei Belegarten.** Das Angebot ist PDF/A-3b ohne Anhang und ohne KoSIT-Gate; es bekommt eine eigene schmale Eingabe `QuotePdfInput`. In die XML-Erzeugung geht weiterhin nur `InvoiceDraft`.
10. **Statusablauf:** `draft → sent → accepted | declined`, `accepted ↔ declined` umkehrbar (Entscheidung C). Rückfall aus `invoiced` (P. 4) nach `accepted`, wenn das Angebot je versendet war (`sent_at`), sonst nach `draft`.
11. **Neue Version** ist eine nummernlose Kopie mit `supersedes_quote_id`; das alte Angebot bleibt unverändert, einen Status `superseded` gibt es nicht.
12. **Löschlauf (Entscheidung B):** Der Löschlauf aus Spec 14 löscht keine Angebote mehr, auch keine Entwürfe — Schritt B3a entfällt. Angebote bleiben samt Positionen und PDF. Das ersetzt die Regel aus P. 5 („der Löschlauf entfernt Angebote ohne festgeschriebene Rechnung“). Löschen eines nummernlosen Entwurfs durch den Nutzer bleibt erlaubt.

## 036 — Versand als Mail-Entwurf: die App verschickt nichts, Anhang nur aus dem Archiv

*Entscheidung vom 20.11.2026 zu Spec 24. Nutzerentscheidungen vom 17.11. (nur Kundeninstallation) und 20.11.2026 (Outlook, Vorgabe `mailto`, Versandhinweis in der Liste, Stornobeleg ja).*

**Kontext:** Festgeschriebene Rechnungen und versendete Angebote müssen zum Kunden. Die App läuft beim Kunden; dessen Mailprogramm und Postfach existieren bereits.

**Entscheidung:**

1. **Kein Versand durch die App** — kein SMTP, kein Versanddienst, keine Postfach-Zugangsdaten. Die App erzeugt einen Entwurf, abgeschickt wird im Mailprogramm.
2. **Zwei Wege:** `.eml` mit `X-Unsent: 1`, `Message-ID` und `X-Uniform-Type-Identifier: com.apple.mail-draft` (Outlook klassisch/neu bzw. Apple Mail öffnen sie als Entwurf), oder `mailto:` plus paralleler Download. Vorgabe je Mandant, Start `mailto` (Entscheidung A).
3. **Anhang nur aus dem Archiv**, byte-gleich zum Festgeschriebenen; nie neu erzeugt.
4. **Vorlagen mit festen Platzhaltern**, deterministisch ersetzt; unbekannte Platzhalter weist das Speichern ab. Keine Fälligkeit (kein BT-9 im Modell).
5. **Versandprotokoll in eigener Tabelle** `document_dispatch_log`, nur Einfügen. `draft_created` automatisch, `sent_confirmed` per Knopf. Am Angebot ändert die Bestätigung den Status nicht (`sent` setzt seit 23 B das Festschreiben).
6. **Header-Sicherheit:** Zeilenumbrüche aus Betreff, Namen und Dateinamen entfernen, bevor kodiert wird; Empfänger nur als gültige Adresse.

**Warum:** Zu 1: kein Datenabfluss an Dritte, keine Zugangsdaten in der App, Zustellung und Ablage „Gesendet“ bleiben im Postfach des Kunden. Zu 3: Was beim Empfänger ankommt, muss das archivierte Original sein (GoBD). Zu 5: Rechnungen sind nach dem Festschreiben unveränderbar; ein Versandvermerk an der Zeile wäre eine Ausnahme von dieser Härte.

**Alternativen:** SMTP über die App — verworfen (Zugangsdaten, Zustellbarkeit, Datenabfluss). Nur `.eml` — verworfen (Webmail, Thunderbird ohne Add-on). Nur `mailto` — verworfen (kein Anhang, Nutzer muss selbst anhängen).

## 037 — Ordner-Import: derselbe Weg wie der Upload, der Worker treibt, die Freigabe bleibt beim Menschen

*Entscheidung vom 21.11.2026 zu Spec 25. Nutzerfreigabe vom 21.11.2026 (Punkte A–C der Spec). Nummer 036 vergibt Spec 24 (PR #42).*

**Kontext:** Die App läuft nur als Kundeninstallation (Nutzerentscheidung 17.11.2026). Eingangsrechnungen sollen ohne Upload hereinkommen; der Worker läuft ohnehin auf dem Rechner des Kunden.

**Entscheidung:**

1. **Überwachter Ordner im Worker** (`worker/watch-folder.ts`): Dateisystem-Ereignis plus periodischer Durchlauf, wie Realtime plus Aufräum-Runde. Ein Ordner je Mandant, konfiguriert in der Worker-Umgebung (`INCOMING_FOLDERS`); mehrere Mandanten möglich (A).
2. **Ein Eingang, zwei Auslöser:** Upload-Route und Ordner-Import rufen dieselbe Funktion (`src/lib/incoming/intake.ts`) mit dem Client als Parameter. Pipeline-Stufen (`advanceIncomingJob`) nehmen ebenfalls den Client als Parameter; jede Abfrage filtert ausdrücklich auf den Mandanten, weil der Worker-Client RLS umgeht.
3. **Kein Stufen-Sprung:** Ein Ordner-Job wird ohne Route angelegt und nimmt Stufe 1 → ggf. Worker-Extraktion → Stufe 2 wie ein Upload. Der Guard für `worker_route` bleibt unverändert. Ordner-Jobs treibt der Worker bis `checked`/`needs_review`; Uploads weiter das Frontend.
4. **Herkunft `import_jobs.origin`** (`upload | folder`), unveränderbar; `folder` nur ohne angemeldeten Nutzer.
5. **Die Datei wandert erst, wenn Job und Storage-Objekt stehen**, nach `importiert/`, `duplikat/` oder `abgelehnt/` (Grund im Namen). Die App löscht nie Dateien des Kunden (B). Ein nach Absturz liegengebliebener eigener Import wird am Fingerabdruck erkannt und nur noch verschoben — aber nur, solange in `importiert/` keine gleichnamige Datei liegt; sonst ist es ein erneut abgelegtes Duplikat (Nachtrag 22.11.2026, gefunden im E2E).
6. **Dateien sind Daten:** nur reguläre Dateien direkt im Ordner, erst nach stabiler Größe und exklusivem Öffnen gelesen, Größengrenze vor dem Lesen, höchstens 20 Dateien je Durchlauf. Logs ohne Dateinamen und Pfade.
7. **Keine automatische Freigabe.**

**Warum:** Zu 2/3: Ein zweiter Eingangsweg mit eigenen Prüfungen wäre die Stelle, an der Upload und Ordner auseinanderlaufen; ein gemeinsamer Eingang hält Typprüfung, Fingerabdruck und Routing an einem Ort. Zu 5: Der Ordner zeigt jederzeit, was noch nicht verarbeitet ist, und keine Datei geht verloren. Zu 7: Die Prüfung bleibt Aufgabe des Menschen.

**Alternativen:** Ordner-Import in der Web-App — verworfen, sie hat bei der Kundeninstallation keinen festen Prozess und keinen Zugriff auf den Ordner des Worker-Rechners. Technischer Nutzer je Mandant als Urheber — entfällt, `import_jobs` kennt keinen Urheber. Löschen nach Import — verworfen (B).
