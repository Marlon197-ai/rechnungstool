# 11 — Import-Review (Split-View)

**Status:** ✅

## Ziel
Nach diesem Paket kann der Nutzer eine Datei hochladen, den Import-Fortschritt live verfolgen und das Extraktionsergebnis in einer Split-View prüfen: links das Quelldokument, rechts die editierbaren extrahierten Felder. Unsicher extrahierte Werte sind deutlich markiert und müssen aktiv bestätigt werden, bevor der Import abgeschlossen werden kann; bei Zwei-Pass-Abweichungen werden **beide Kandidatenwerte** zur Auswahl angeboten. Beträge werden deterministisch (05-Engine) neu berechnet und stehen zur Kontrolle neben der Quelle. Erst mit der Bestätigung entsteht über den File-Adapter ein `InvoiceDraft` und daraus eine draft-Rechnung — der Nutzer landet zur finalen Durchsicht im Editor (05).

## Abhängigkeiten
- **Spec 10** (Import-Pipeline): liefert `extraction_result` + `field_confidence` am `import_jobs`-Datensatz, den File-Adapter (`extraction_result → InvoiceDraft`) und die Statusmaschine/Realtime.
- **Spec 05** (Formular + Steuer-Engine + Entwurfs-Persistenz): das rechte Panel nutzt die 05-Formularfelder und die Decimal-Engine für Live-Summen; die Bestätigung persistiert über die 05-Server-Action einen Entwurf.
- **Spec 03** (Shell/Realtime): Upload-Einstieg und Import-Status leben in der Shell.

## Out of Scope
- **Extraktion/Parsing selbst** → 10. Hier wird nur konsumiert und bestätigt.
- **Finalisieren** (07) und **Rechnungsliste/Detail** (09) → der Nutzer landet nach dem Confirm im 05-Editor; von dort geht es regulär weiter.
- **Mehrere Rechnungen pro Datei, Stapel-Review** → nicht im MVP (ein Dokument = eine Rechnung).
- **Nachträgliches Editieren einer bereits erzeugten draft-Rechnung** → das ist der normale 05-Editor, kein Review.

## Akzeptanzkriterien
- [x] **Upload-UX:** Dropzone akzeptiert PDF/Markdown (Client-Hinweis; die harte Allowlist erzwingt 10 server-seitig); nach dem Upload erscheint der Job in einer Import-Liste mit **Live-Status** via Supabase Realtime (`uploaded` → `parsing`/`extracting` → `extracted`/`failed`).
- [x] **Split-View (Job im Status `extracted`):** links das Quelldokument, rechts die editierbaren Felder, vorbelegt aus `extraction_result`. Beide Panels sind gleichzeitig sichtbar; der Nutzer kann jeden Betrag gegen die Quelle prüfen, ohne den Kontext zu wechseln.
- [x] **Quellanzeige sicher:** PDF wird mit pdf.js/react-pdf zu **Canvas** gerendert — **kein** aktiver PDF-Inhalt ausgeführt, **kein** Inline-Embed aus vertrauenswürdiger Origin (security.md). Markdown wird als Text/gerendert gezeigt. Die Quelle wird über eine RLS-gescopte Signed URL geladen.
- [x] **Confidence-Markierung:** als unsicher markierte Felder (Zwei-Pass-Diff **oder** Regel-Confidence aus 10) sind deutlich hervorgehoben. Nicht-markierte Felder sind normal editierbar und verlangen **keine** explizite Bestätigung.
- [x] **Zwei-Pass-Auswahl:** Bei abweichenden Werten aus Pass 1 (temp 0) und Pass 2 (temp 0.3) werden **beide Kandidaten** angeboten; der Nutzer wählt einen oder tippt selbst.
- [x] **Confirm-Gate:** Der „Import bestätigen"-Button ist erst aktiv, wenn **alle markierten** Felder bestätigt/aufgelöst sind. Nicht eindeutige Werte werden markiert, nie stillschweigend übernommen. Das Gate ist eine **Zusage der Oberfläche**, keine serverseitige Bedingung — `confirmImport` prüft die Quittierungen nicht (Review 01.09.2026, S3: bewusst so, siehe Nachlese).
- [x] **Live-Summen:** Änderungen an Positionen berechnen Netto/Steuer/Brutto deterministisch mit der 05-Engine neu (nie im Modell); die Summen stehen mit `tabular-nums` zur Kontrolle.
- [x] **Confirm → Entwurf:** Bestätigen ruft den File-Adapter (`extraction_result` + Nutzer-Edits → `InvoiceDraft`), persistiert über die 05-Action eine **draft-Rechnung** (server-seitige Neuberechnung), setzt `import_jobs.invoice_id` + Status `confirmed` und leitet in den 05-Editor.
- [x] **Fehlerbehandlung:** Ein `failed`-Job zeigt den Fehler verständlich (Markdown: Zeilennummer + Template-Link; PDF: Extraktionsfehler) und bietet **„Erneut versuchen"** (idempotenter Re-Run) und **„Manuell erfassen"** (leeres 05-Formular).
- [x] **RLS/Sicherheit:** Nur Jobs/Quelldateien des eigenen Mandanten sichtbar (Signed URL RLS-gescopt; zweiter Kontext ohne Zugriff); keine Dokumentinhalte/PII in Logs.
- [x] **Zustände** gestaltet: Import in Arbeit (Live-Fortschritt), fehlgeschlagener Import, kein Import vorhanden, Ladezustand der Quellansicht.
- [x] Visual Verification (Light **und** Dark): Dropzone, Import-Liste mit Live-Status, Split-View, markierte Felder, Zwei-Pass-Auswahl, Confirm-Gate (inaktiv/aktiv), fehlgeschlagener Import.
- [x] `npm run typecheck`, `npm run build`, `npm run lint` grün.

## Tasks
1. **Context7 (Pflicht):** react-pdf/pdf.js in Next.js 16 (Client Component, Worker-Setup, Canvas-Render); Supabase Realtime im Browser; Signed-URL-Nutzung. Nichts aus dem Gedächtnis.
2. **Dependency:** `react-pdf`/`pdfjs-dist` ergänzen (Worker sauber gebündelt).
3. **Upload-UX + Import-Liste:** Dropzone, Job-Anlage (10-Upload-Route), Realtime-Status-Subscription, Status-Chips je Job.
4. **Split-View-Route** (`(app)/rechnungen/import/[jobId]` o. Ä.): links Quellviewer (pdf.js-Canvas / Markdown), rechts editierbares Formular aus 05-Feldern + Confidence-Overlay + Zwei-Pass-Auswahl + Confirm-Gate; Live-Summen über die 05-Engine.
5. **Confirm-Action:** File-Adapter → `InvoiceDraft` → 05-Persistenz (draft) → `import_jobs.invoice_id`/`confirmed` → Navigation in den 05-Editor.
6. **Fehler-/Leerzustände:** Retry (idempotent), „Manuell erfassen", Fortschritts- und Empty-States.
7. **Verifikation** nach `rules/verification.md`, Typ „Import-Pipeline" (Fortsetzung aus 10) + „UI-Komponente".

## Validation
- **Echter Durchlauf:** ein echtes PDF und eine echte Markdown-Datei hochladen → Live-Status via Realtime → Split-View rendert Quelle + Felder → markierte Felder sichtbar, Zwei-Pass-Kandidaten wählbar → Confirm erst nach Auflösung aktiv → Bestätigen erzeugt eine draft-Rechnung (`execute_sql`: Entwurf vorhanden, `import_jobs.invoice_id` gesetzt, Status `confirmed`) → Landung im 05-Editor.
- **Betragskontrolle:** die im Review angezeigten/berechneten Beträge gegen die Quelle geprüft; Live-Summen stimmen mit der 05-Engine.
- **Fehlerfall:** `failed`-Job (Markdown-Template-Abweichung / PDF-Extraktionsfehler) → verständliche Anzeige + „Erneut versuchen" + „Manuell erfassen".
- **Sicherheit:** PDF wird zu Canvas gerendert, kein aktiver Inhalt/kein Inline-Embed; Injection-Dokument aus 10 zeigt auch im Review keine Wirkung.
- **RLS:** zweiter Mandant/Kontext → kein Zugriff auf Job/Quelle.
- **Visual Verification Loop** (`browser-use --headed`, Light + Dark) über alle Zustände.
- **Build-Gate:** `npm run typecheck`, `npm run build`, `npm run lint` grün — Ausgabe zeigen.
- Danach die Checkliste aus `rules/verification.md` durchlaufen.

## Relevante Rules/Skills
- `rules/design-system.md` — Import-Review Split-View, unsichere Werte markiert + aktiv zu bestätigen, jeden Betrag gegen die Quelle prüfbar, Empty States (Import in Arbeit, fehlgeschlagen), `tabular-nums`.
- `rules/security.md` — Dateien nie ausgeführt / nicht inline aus vertrauenswürdiger Origin (→ pdf.js-Canvas), Signed URL RLS-gescopt, keine PII/Inhalte in Logs, extrahierte Beträge dem User vorlegen, nicht eindeutige markieren statt raten.
- `rules/invoicing.md` — Beträge deterministisch (Decimal), kein LLM rechnet, Adapter → `InvoiceDraft`.
- `rules/verification.md` — Typ „Import-Pipeline" + „UI-Komponente".
- `guidelines.md` 016 (Zwei-Pass-Diff, Unsicheres markieren), 002 (Adapter → Draft), 003/008 (Statusmaschine/Realtime).
- Context7 MCP — Pflicht bei react-pdf/pdf.js, Supabase Realtime, Signed URLs.

## Debrief

**Der Code stand schon, die Verifikation nicht.** Split-View, Dropzone, Review-Formular, Quellviewer und die Confirm-Action waren am 30.07. gebaut worden, ohne Changelog-Eintrag, ohne einen einzigen Lauf und ohne abgehaktes Kriterium. Die Arbeit lag also nicht im Bauen, sondern im Nachweisen — und dabei sind drei echte Abweichungen aufgefallen, die kein Build-Gate sieht.

**Die teuerste Fehlersuche war keine.** 30 von 62 Prüfpunkten waren rot, alle mit derselben Wurzel: `advance` antwortete 404, kein Job kam über `uploaded` hinaus. Der Grund lag nicht im Code, sondern darin, dass ich das Build-Gate **vor** den Lauf gelegt hatte: `next build` und `next dev` teilen sich `.next`, und danach kennt der Dev-Router die Route Handler nicht mehr — Seiten rendern normal weiter, nur die Handler fallen auf Nexts eingebaute 404. Erkennungsmerkmal ist `text/html` statt `application/json`. Konsequenz in `learning.md`: Build-Gate ans Ende, und zwischen Build und Dev `.next` löschen.

**Zwei Prüfungen waren falsch grün, beide beim ersten Anlauf unbemerkt.** „Bestätigen-Knopf ist gesperrt" fand `disabled` in der **Klassenliste** (`disabled:opacity-50` aus dem Design-System) und war damit immer grün. Und eine Prüfung auf `!disabled` lief auf einer Seite, die den Knopf gar nicht rendert. Zustandsprüfungen am Markup sind seitdem dreiwertig (`offen`/`gesperrt`/`fehlt`) — ein fehlendes Element darf nie der gute Fall sein. Das ist dieselbe Klasse wie der geratene Bucket-Name vom 30.07.

**Zwei Layout-Befunde, beide aus der Warnung im Spec-10-Debrief heraus.** Dort stand, das Review müsse mit „fast alles unsicher" gut aussehen. Genau daran ist es zuerst gescheitert: In der vierspaltigen Positionszeile ist eine Zelle rund 100 px breit, die Begründung brach auf ein Wort je Zeile um und der Kandidaten-Knopf war dreizeilig. Das ist nicht der Randfall — die Summen-Gegenprobe aus guidelines 016 markiert bei einer Abweichung **Menge und Einzelpreis jeder Position**. Markierte Positionsfelder nehmen jetzt die ganze Zeile ein. Zweitens scrollte die ganze Seite statt der beiden Panels, weil die Shell `min-h-screen` ist und ein `h-full` dagegen ins Leere läuft; die Quelle wanderte aus dem Bild, sobald das Formular lang wurde — das Gegenteil dessen, was die Spec verlangt. Die Höhe hängt jetzt am äußeren Container, **nicht** am Grid: dort trägt `flex-1` ein `flex-basis: 0%`, das ein gesetztes `height` schlägt (gemessen: 2123 px statt 710 px).

**Was das Review beim echten Durchlauf bewiesen hat.** Die Datei enthielt ein `Rechnungsdatum: 07/08/2026` — strukturell ein Datum, aber keines, das man lesen darf (7. August oder 8. Juli). Das Feld blieb **leer und markiert**, das Bestätigen scheiterte server-seitig an `Datum muss im Format JJJJ-MM-TT vorliegen`, und erst nach der Korrektur durch den Nutzer entstand der Entwurf. Genau so soll die Kette laufen: nichts geraten, der Server besteht darauf. Im Entwurf steht am Ende der **vom Nutzer gewählte Pass-2-Kandidat** („Kunden AG (Zweigstelle Nord)"), `number` ist `null` (die Nummer vergibt erst das Finalisieren) und die Summen sind serverseitig gerechnet.

**Was offen bleibt:** der Worker als Prozess — unverändert der offene Punkt aus Spec 10. Der PDF-Zweig des Reviews ist deshalb mit einem gesetzten `extraction_result` geprüft; **echt durchlaufen** ist dabei alles, was Spec 11 gehört (Signed URL, pdf.js → Canvas, Confidence-Anzeige, Gate, Confirm), gesetzt ist nur, was der Worker geliefert hätte. Dasselbe gilt für die Zwei-Pass-Kandidaten: die Anzeige ist am echten Job geprüft, die `field_confidence` dafür hat die Form, die `passMismatch` erzeugt — dass sie das tut, hält `scripts/check-review.ts` fest.

### Review 01.09.2026 — S1 bis S6

**Das Gate stand auf einer Zeilennummer.** Eine Markierung aus der Extraktion heißt `lines.1.unitPrice` — sie spricht über die zweite Position des *Dokuments*. Die Positionsliste im Review ist aber editierbar, und beide Zustände liefen ungekoppelt nebeneinander her. Wer die markierte Position löschte, verlor ihr Eingabefeld, nicht aber die Forderung: `canConfirm` blieb `false`, es gab kein Feld mehr, an dem man hätte quittieren können — eine Sackgasse, aus der nur ein Reload half. Der leisere Fall ist der schlimmere: Fiel eine Position **davor**, blieb die Markierung am alten Index hängen und saß damit auf einem fremden Wert. Sie hätte Prüfung behauptet, wo keine stattfand — genau das, was das Gate verhindern soll.

**Die Antwort ist eine Abbildung, keine zweite Bedingung.** `resolvePending` bildet die Dokumentsicht auf die aktuelle Liste ab; `ReviewForm` führt dazu eine Spur `origins` parallel zu `values.lines`, in der jede Position ihren Ursprungsindex trägt (`null` für eine, die der Nutzer selbst angelegt hat — die war nie unsicher). Die Regel dahinter: **Markiert wird ein Wert, nicht eine Zeilennummer.** Ist der Wert nicht mehr Teil der Rechnung, gibt es nichts zu bestätigen, und die Forderung fällt mit ihm; ist er es noch, folgt die Markierung ihm an seine neue Stelle, Beschriftung eingeschlossen. Beide Fälle sind dieselbe Abbildung, deshalb gibt es nur eine Funktion. Der Quittungsschlüssel bleibt in jedem Fall der **Dokument**pfad — sonst verfiele eine längst gegebene Bestätigung, weil eine *andere* Zeile gelöscht wurde.

**Ein UPDATE ohne Treffer ist für PostgREST kein Fehler.** `confirmImport` legt erst den Entwurf an und markiert den Job danach als `confirmed`; der Filter `eq('status','extracted')` sollte zwei gleichzeitige Bestätigungen auf eine reduzieren. Er tat es nicht: Bei null getroffenen Zeilen bleibt `error` `null`, `if (jobError)` sah nichts, und der Verlierer des Rennens hinterließ einen zweiten Entwurf — den er dem Nutzer als Erfolg meldete. Der Filter war eine Behauptung ohne Wirkung. Erst `.select("id")` macht den leeren Treffer sichtbar; sein Entwurf wird zurückgenommen und der Nutzer auf den Stand geschickt, statt aus einem Import zwei Rechnungen zu machen.

**S3 bleibt bewusst offen, aber nicht mehr unausgesprochen.** `confirmImport` prüft die Quittierungen nicht — das Gate ist reine Client-Logik. Ein Mandantenproblem ist das nicht (eigene Daten, und es entsteht höchstens ein Entwurf, den das Finalisieren ohnehin noch einmal validiert), aber `rules/security.md` liest sich, als wäre die Zusage verankert. Sie ist es nicht; das Akzeptanzkriterium sagt das jetzt.

**Und wieder derselbe Verifikationsbefund.** `src/lib/import/review.ts` — die Datei, in der das Gate entschieden wird — hatte keinen Vitest, `scripts/check-review.ts` läuft in keiner Pipeline und prüft nur die statischen Schema-Pfade unter der Annahme, die Zeilenzahl sei fest. Dieselbe Klasse wie B6 (08), `parseInvoiceFilter` (09) und `check-import` (10). `tests/review.test.ts` deckt jetzt Pfadübersetzung, Gate und vor allem die veränderliche Positionsliste ab — der Fall „markierte Zeile gelöscht“ hätte S1 gefunden. Die DB-Seite von S2 steht in `supabase/tests/11-import-review.test.sql` samt Gegenprobe, dass der Übergangs-Trigger allein den Statusfilter nicht ersetzt (`confirmed → confirmed` ist für ihn kein Übergang).

**S5 und S6 nachgezogen (07.09.2026).** Beide Befunde waren „Inkonsistenz, kein Loch" — nachgezogen wurden sie trotzdem, weil beide Male der Code etwas anderes sagte als der Kommentar daneben.

*S5 — Rate-Limit-Schlüssel.* `upload:` und `advance:` hingen am Mandanten, die sechs übrigen Endpunkte am Nutzer. Entschieden wurde für den Nutzer, und zwar nicht nach Geschmack: `rate-limit.ts` nennt als Zweck, „dass ein einzelner Nutzer die Pipeline nicht in einer Schleife flutet". Ein Zähler am Mandanten wäre strenger, hätte aber eine Nebenwirkung, die niemand bestellt hat — ein Nutzer sperrt seine Kollegen im selben Mandanten aus. Die teure Stufe ist ohnehin der Worker, und der zieht seine Arbeit selbst (guidelines 008). Die Konvention steht jetzt einmal an `RateLimitOptions` statt implizit in acht Route Handlern; `getSessionUser()` kommt aus demselben `cache()` wie die Mandanten-Auflösung und kostet keinen zweiten Roundtrip.

*S6 — drei Teile, zwei davon echt.* Der pdf.js-Teil ist gegenstandslos: `pdfjs-dist` steht auf 6.2.108, dort gibt es `isEvalSupported` nicht mehr, weil der eval-gestützte Pfad entfernt wurde — `worker/render.ts` hält das bereits fest. Der zweite Teil war echt: `extraction_result` war über `MAX_EXTRACTION_LINES`/`MAX_FIELD_LENGTH` begrenzt, `field_confidence` daneben gar nicht — beliebig viele und beliebig lange Schlüssel, beliebig langes `alternative`. `MAX_FIELD_PATH_LENGTH` und `MAX_CONFIDENCE_ENTRIES` leiten sich aus dem ab, was `ruleConfidence` überhaupt erzeugen kann; die Reason-Liste steht jetzt einmal da (`CONFIDENCE_REASONS`) statt als Union **und** als `z.enum([...])`. Die erste der fünf neuen Zusicherungen in `tests/import.test.ts` ist die wichtigste: Eine echte Bewertung über ein Dokument mit 400 Positionen muss durchgehen — eine Grenze, die den Normalfall trifft, ist keine Härtung, sondern ein Ausfall.

*S6, dritter Teil — `error_text`.* Der Befund war in der Sache richtig und in der Ortsangabe daneben. Der Kommentar „ohne Dokumentinhalt" steht an `fail()` in `worker/process.ts`, und **dort** stimmt er: Der PDF-Pfad kennt nur feste Sätze. Dateiinhalt schreibt der Markdown-Pfad — `truncate` in `markdown/parse.ts` zitiert bis zu 60 Zeichen der Quellzeile, damit eine Zeilennummer für den Nutzer überhaupt brauchbar ist. Falsch war also nicht der Satz, sondern dass er sich wie eine Zusage über die Spalte liest. Beide Stellen sagen das jetzt selbst und verweisen aufeinander; das PII-Inventar aus Spec 14 führte die Spalte von Anfang an korrekt als „kann Dateiinhalt widerspiegeln, hart löschen".

**Weiter offen:** der Worker als Prozess am Stück aus Spec 10. `scripts/e2e-worker.ts` liegt dafür bereit; er braucht die Env-Datei des Workers mit dem Service-Role-Key und ein laufendes Ollama.
