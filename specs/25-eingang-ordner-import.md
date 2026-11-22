# 25 — Eingangsrechnungen aus einem überwachten Ordner

**Status:** ✅ (Spec freigegeben 21.11.2026, Punkte A–C wie vorgeschlagen; abgeschlossen 22.11.2026)

## Ziel
Eine Rechnung, die in einen festgelegten Ordner auf dem Rechner des Workers gelegt wird, erscheint ohne weiteres Zutun in `/eingang` — gelesen, geprüft und mit dem Kennzeichen „Ordner“, bereit zur Prüfung durch den Menschen. Die Datei selbst wandert danach in einen Unterordner, der sagt, was mit ihr geschah. Freigegeben oder gebucht wird nichts automatisch.

## Abhängigkeiten
- 18 (Upload, `import_jobs` mit `kind = incoming_invoice`, Fingerabdruck), 19 (Worker-Route `full`, Guard `guard_import_job_worker_route`), 20 (Prüfstufe, Gate-Secret `incoming_checks`), 10 (Worker mit Realtime + Aufräum-Runde).
- Kundeninstallation (Nutzerentscheidung 17.11.2026): Der Ordner liegt auf dem Rechner, auf dem der Worker läuft. Unabhängig von 23/24 — der Branch geht von `main` ab.

## Bestand (Recherche 21.11.2026)
- **Kein Urheber nötig.** `import_jobs` hat keine Urheberspalte; `persist_incoming_invoice` und die Prüf-Funktionen lassen `auth.uid() is null` (Service-Rolle) bereits zu. Die Frage „technischer Nutzer je Mandant“ aus dem Plan entfällt.
- **`advanceIncomingJob` hängt an der Sitzung** (`src/lib/incoming/stage.ts:53` holt sich den Client per `createClient()` aus den Cookies). Der Worker kann sie so nicht aufrufen.
- **Die Route zum Worker setzt nur Stufe 1** (Guard: beim Anlegen verboten, später nur innerhalb der Routing-Transaktion `incoming.routing_job`). Ein Ordner-Job muss deshalb denselben Weg nehmen wie ein Upload: anlegen → Stufe 1 → ggf. Worker-Extraktion → Stufe 2.
- **`route_incoming_job_to_worker` verlangt einen Nutzer** (`auth.uid() is null` → Abbruch). Die Migration erlaubt den Aufruf ohne Nutzer nur der Service-Rolle und nur für `origin = 'folder'`; Gate-Token bleibt Pflicht. Die übrigen Pipeline-Funktionen lassen die Service-Rolle schon zu (SQL-Test 28 hält die Rechte fest).
- **Stufe 2 nach der Worker-Extraktion** stößt heute das Frontend an (`extracted`, `validated_at = null`). Ohne offenes Browserfenster bliebe ein Ordner-Beleg dort stehen.

## Entscheidungen (guidelines 037)
1. **Modul `worker/watch-folder.ts`, gestartet aus `worker/index.ts`.** Gleiches Doppelmuster wie der Worker: Dateisystem-Ereignis (`fs.watch`) für Tempo, periodischer Durchlauf (Abstand wie `WORKER_SWEEP_MS`) als Sicherheitsnetz. Ohne Konfiguration ist der Ordner-Import aus; der Worker läuft wie bisher.
2. **Konfiguration in `.env.worker`:** `INCOMING_FOLDERS` als Liste `<organization_id>=<absoluter Pfad>`, mit `;` getrennt — ein Ordner je Mandant, ein Mandant höchstens einmal. Beim Start prüft der Worker, dass jede ID ein bestehender Mandant ist und jeder Pfad ein Verzeichnis; sonst startet der Ordner-Import nicht (der Worker schon) und meldet den Grund ohne Pfad im Log. *(Freigabepunkt A)*
3. **Nur reguläre Dateien direkt im Ordner.** Keine Unterordner, keine Symlinks/Junctions, keine versteckten oder temporären Dateien (`.`-Präfix, `~$`, `.tmp`, `.part`, `.crdownload`). Die Unterordner `importiert/`, `duplikat/`, `abgelehnt/` legt der Worker selbst an.
4. **Erst lesen, wenn die Datei fertig ist:** Größe und Änderungszeit zweimal im Abstand von 5 s unverändert **und** exklusives Öffnen gelingt (Windows hält eine Datei, in die gerade geschrieben wird, offen). Größe > `MAX_UPLOAD_BYTES` → `abgelehnt/` ohne Lesen.
5. **Dieselben Prüfungen wie der Upload, aus einer gemeinsamen Funktion.** Die Schritte nach der Sitzungsprüfung in `POST /api/incoming` (Inhalt prüfen → Fingerabdruck → Duplikat → Job → Storage → Pfad) wandern in `src/lib/incoming/intake.ts` mit dem Client als Parameter; Route und Ordner-Import rufen dieselbe Funktion. Kein zweiter, abweichender Weg.
6. **`advanceIncomingJob` bekommt den Client als Parameter.** Die Route übergibt den Sitzungs-Client, der Worker seinen Service-Client. Weil die Service-Rolle RLS umgeht, filtert jede Abfrage darin weiterhin ausdrücklich auf `organization_id` (heute schon so; ein Unit-Test hält es fest). Das Gate-Secret `incoming_checks` kommt in `.env.worker`.
7. **Der Worker treibt Ordner-Jobs bis zum Ende:** nach dem Anlegen Stufe 1; bei Worker-Route nach seiner eigenen Extraktion Stufe 2. Hochgeladene Jobs treibt weiter das Frontend (keine Verhaltensänderung für den Upload). Erkennungsmerkmal ist die neue Spalte `origin`.
8. **Neue Spalte `import_jobs.origin`** (`'upload' | 'folder'`, Standard `'upload'`, unveränderbar). `'folder'` darf nur ohne Nutzer (`auth.uid() is null`) gesetzt werden — ein angemeldeter Nutzer kann keinen Ordner-Job vortäuschen. PII-Inventar: „keine pii“.
9. **Datei nach dem Anlegen verschieben**, erst wenn Job **und** Storage-Objekt stehen:
   - angelegt → `importiert/`
   - Fingerabdruck schon vorhanden → `duplikat/`
   - Typ/Größe/Inhalt abgewiesen → `abgelehnt/` mit Grund als Suffix (`rechnung.pdf` → `rechnung.abgelehnt-typ.pdf`), Codes wie `detectIncomingUpload`.
   Namenskollision im Ziel → Zeitstempel-Suffix. Der Ordner selbst ist damit immer „noch nicht verarbeitet“. Die App löscht nie Dateien des Kunden. *(Freigabepunkt B)*
10. **Absturzsicherheit:** Bricht der Worker zwischen Anlegen und Verschieben ab, findet der nächste Durchlauf dieselbe Datei. Gehört der vorhandene Fingerabdruck zu einem Ordner-Job desselben Mandanten mit gleichem Dateinamen, ist das kein Duplikat, sondern der eigene, nicht fertig verschobene Import → `importiert/`. Nichts wird doppelt angelegt (Unique-Index auf dem Fingerabdruck bleibt der Riegel). **Nachtrag 22.11.2026:** Das gilt nur, solange in `importiert/` keine gleichnamige Datei liegt — sonst hat der Kunde dieselbe Datei erneut abgelegt → `duplikat/`. Restfall: Hat der Kunde `importiert/` geleert, landet eine erneut abgelegte Datei wieder in `importiert/` statt in `duplikat/`; ein zweiter Beleg entsteht auch dann nicht.
11. **Grenze pro Durchlauf:** höchstens 20 Dateien je Ordner und Durchlauf; der Rest kommt in der nächsten Runde. Verhindert, dass ein voll kopierter Ordner Storage und GPU auf einmal belegt.
12. **Logs:** Job-ID, Mandanten-ID, Ergebnis-Code, Bytes, Dauer. **Keine Dateinamen und keine Pfade** — Dateinamen tragen oft Lieferantennamen (Kernprinzip 5).
13. **UI `/eingang`:** Kennzeichen „Ordner“ an der Zeile, Filter „Wartet auf Prüfung“ (geprüft oder zu prüfen, noch nicht freigegeben/abgelehnt), Zähler „Wartet auf Prüfung“ im Dashboard. Keine automatische Freigabe.

## Freigabepunkte
- **A — Mehrere Mandanten:** Liste `<org>=<pfad>` statt eines einzelnen Ordners. Kostet kaum mehr, weil die Kundeninstallation mehrere Mandanten haben kann. Alternative: genau ein Ordner, ein Mandant.
- **B — Verarbeitete Dateien bleiben liegen** in `importiert/`/`duplikat/`/`abgelehnt/`; aufräumen tut der Kunde. Alternative: `importiert/` nach N Tagen leeren — verworfen, weil die App Kundendateien nicht löschen soll und das Original ohnehin im Archiv liegt.
- **C — Annahme zur Befüllung:** Dateien kommen per Scanner, Speichern aus dem Mailprogramm oder Kopieren. Daraus die Wartezeit in P. 4. Netzlaufwerke werden unterstützt, aber `fs.watch` meldet dort nicht zuverlässig — dann trägt der periodische Durchlauf.

## Out of Scope
E-Mail-Postfach als Quelle, automatische Freigabe oder Buchung, mehrere Ordner je Mandant, Unterordner, Ordner-Import für Ausgangsrechnungen (`kind = invoice`), Löschen von Kundendateien, Einrichtung des Ordners über die Web-Oberfläche.

## Akzeptanzkriterien
- [x] Eine XRechnung, ein ZUGFeRD-PDF und ein reines PDF im Ordner landen je als Beleg in `/eingang` mit Kennzeichen „Ordner“ und Status `checked` oder `needs_review` — ohne geöffnetes Browserfenster. *(E2E Abschnitt 2)*
- [x] Danach liegen die drei Dateien in `importiert/`; der Ordner ist leer. *(E2E 2)*
- [x] Dieselbe Datei ein zweites Mal → kein zweiter Beleg, Datei in `duplikat/`. *(E2E 3, nach Fix — siehe Debrief)*
- [x] Datei mit falschem Typ oder über der Größengrenze → `abgelehnt/` mit Grund-Suffix, kein Job, kein Storage-Objekt. *(E2E 4; Größe ohne Lesen: Unit-Test)*
- [x] Eine Datei, in die noch geschrieben wird, wird nicht gelesen, bis sie stabil ist. *(E2E 1b, Unit-Tests „wächst“/„in Benutzung“)*
- [x] Worker-Neustart zwischen Anlegen und Verschieben → Datei landet in `importiert/`, kein zweiter Job. *(E2E 6)*
- [x] Unterordner, Symlinks und temporäre Dateien werden nicht angefasst. *(E2E 5; Symlinks: Unit-Test)*
- [x] Ein angemeldeter Nutzer kann `origin = 'folder'` weder anlegen noch nachträglich setzen (SQL-Test); `origin` ist unveränderbar. *(SQL-Test 28)*
- [x] Ordner-Jobs erscheinen nur im konfigurierten Mandanten; ein fremder Mandant sieht nichts. *(E2E 7, angemeldet als Mandant B)*
- [x] Upload über die Web-Oberfläche verhält sich unverändert (bestehende Tests und E2E grün). *(706 Unit-Tests; Upload-Route nutzt denselben Intake)*
- [x] Ungültige Konfiguration (unbekannter Mandant, kein Verzeichnis) → Ordner-Import aus, Worker läuft, Log nennt den Grund ohne Pfad. *(Unit-Tests `INCOMING_FOLDERS`)*
- [x] Keine Dateinamen, Pfade, Lieferantendaten oder Beträge in Logs. *(E2E 7 prüft die echten Worker-Logs; Unit-Test)*
- [x] Dashboard zeigt „Wartet auf Prüfung“, `/eingang` filtert danach. *(Visual Loop)*

## Tasks
1. guidelines 037, Zeile 25 in `implementierungsplan.md`.
2. Migration: `import_jobs.origin` mit Check, Guard (nur ohne Nutzer, unveränderbar), PII-Inventar. SQL-Test 28. Types.
3. `advanceIncomingJob` und `validateIncomingInvoice` mit Client-Parameter; Route anpassen. Testgetrieben: Org-Filter bleibt in jeder Abfrage.
4. `src/lib/incoming/intake.ts` aus der Upload-Route herauslösen (Client-Parameter, `origin`), Route darauf umstellen.
5. `worker/env.ts`: `INCOMING_FOLDERS` parsen und prüfen (reine Funktion, testgetrieben). `worker/watch-folder.ts`: Auflisten, Filter, Stabilitätsprüfung, Intake, Verschieben, Grenze pro Durchlauf, Absturz-Fall. Dateisystem-Teile hinter einer schmalen Schnittstelle, damit sie in Unit-Tests mit einem Temp-Ordner laufen.
6. Worker treibt Ordner-Jobs: nach Anlegen Stufe 1, nach eigener Extraktion Stufe 2 (`worker/process.ts`).
7. UI: Kennzeichen „Ordner“, Filter „Wartet auf Prüfung“, Dashboard-Zähler.
8. E2E `scripts/e2e-folder-import.ts` gegen den lokalen Stack mit echtem Worker.

## Validation
- `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`; SQL-Test 28 lokal und in der CI.
- **Pipeline (echter Durchlauf):** Worker mit Ollama lokal, XRechnung + ZUGFeRD-PDF + reines PDF in den Ordner, Ergebnis in `/eingang` und in den Unterordnern. **Idempotenz:** dieselbe Datei zweimal → ein Beleg. **Halb geschriebene Datei:** Datei in Stücken schreiben, Import erst nach Stabilität. **Neustart:** Worker nach dem Anlegen, vor dem Verschieben beenden und neu starten → kein Doppel.
- Visual Loop (Playwright gegen `next start`, Light + Dark): Kennzeichen, Filter, Dashboard-Zähler, leerer Zustand des Filters.

## Relevante Rules/Skills
`rules/security.md` (Dateien sind Daten, Service-Rolle nur im Worker, Logs), `rules/code-conventions.md`, `rules/design-system.md`, `rules/verification.md`, `rules/tech-stack.md`.

## Debrief
- **E2E fand einen echten Fehler, den die Unit-Tests nicht sahen.** Erster Lauf 26/27: Die erneut abgelegte, gleichnamige Datei landete in `importiert/` statt `duplikat/`. Die Wiederherstellung nach P. 10 erkennt den eigenen Import an Mandant + Fingerabdruck + Dateiname — genau daran gleicht eine bewusst erneut abgelegte Datei einem abgebrochenen Import. Unterscheidungsmerkmal ist der Ordner selbst: Nach einem fertigen Import liegt die Datei in `importiert/`. Fix in `worker/watch-folder.ts`, Unit-Test dazu, P. 10 nachgeschärft. Zweiter Lauf 28/28.
- **Abgebrochene Prüfstufe wird nachgeholt.** Im E2E endet der Worker 12 s nach dem Verschieben, die KoSIT-Prüfung braucht ~30 s; der Neustart-Beleg blieb auf `extracted`. Der nächste Worker hat ihn in seiner Aufräum-Runde bis `needs_review` getrieben (DB: `validated_at` aus dem Folgelauf) — kein Hänger, aber bis zum nächsten Worker-Start sichtbar als „Eingelesen“.
- **Visual Loop** (Playwright gegen `next start`, Hell + Dunkel): Kennzeichen „Ordner“, Filter „wartet auf Prüfung“ (7 Belege, `extracted` korrekt ausgeschlossen), Dashboard-Kachel (7, verlinkt auf `/eingang?wartet=1`), leerer Filterzustand. Keine Befunde.
- **Altbefund, nicht Spec 25:** Lokal blockiert die CSP den Realtime-Websocket (`connect-src` ohne `ws://127.0.0.1:54321`); `favicon.ico` fehlt (404).
- **Offen:** Migration `20261121120000` ist lokal angewendet, aber nicht in `schema_migrations` vermerkt; den Lauf von Null übernimmt der CI-Job `db`. Stand auf der Entwicklungsinstanz am 22.11. nicht prüfbar (Supabase-MCP: Connection timeout) — vor dem Einspielen dort nachsehen.
