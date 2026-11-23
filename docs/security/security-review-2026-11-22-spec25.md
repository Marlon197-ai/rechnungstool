# Security-Review Rechnungstool — Spec 25 (Ordner-Import), 22.11.2026

- **Stand:** `main` @ `73f5222` (Merge PR #43). Umfang per `git diff --stat 268146b 73f5222`: 29 Dateien, +2069/−139.
- **Grundlage:** Checkliste des Betreibers (`security-review-checkliste.md`), Skill `sicherheits-review`, Vorgänger: Reviews Spec 17–22 (`references/review-spec1*-2026-10-04.md`), Gesamt-Review 06.11.2026.
- **Live geprüft:** am laufenden lokalen Projekt-Stack, nur lesend bzw. in Rollback-Transaktionen; Dateisystem-Proben mit dem echten `nodeFolderFs` in einem Temp-Ordner.
- **Ergebnis:** 0 Kritisch · 0 Hoch · 1 Mittel · 1 Niedrig · 2 Hinweise. **Stand 23.11.2026: alle behoben** (siehe „Behebung“).

## 1. Inventar

| Teil | Datei | Was neu ist | läuft |
|---|---|---|---|
| Eingang aus dem Dateisystem | `worker/watch-folder.ts` | `fs.watch` + periodischer Durchlauf, 20 Dateien je Runde, Stabilitätsprüfung, Verschieben nach `importiert/`/`duplikat/`/`abgelehnt/`, Wiederanlauf | Worker-Prozess, Service-Rolle |
| Konfiguration | `worker/folders-config.ts`, `worker/env.ts` | `INCOMING_FOLDERS` = `<org>=<pfad>;…`, Gate-Secret `incoming_checks` im Worker | beim Start |
| Pipeline ohne Browser | `worker/folder-pipeline.ts`, `worker/index.ts` | Worker treibt Ordner-Jobs durch Stufe 1 und 2; Wiederanlauf liegengebliebener Jobs | jede Aufräum-Runde |
| Gemeinsamer Eingang | `src/lib/incoming/intake.ts` | aus `POST /api/incoming` herausgelöst; Client als Parameter | Route (Sitzung) und Worker (Service) |
| Stufen mit Client-Parameter | `src/lib/incoming/stage.ts`, `checks/apply.ts`, `checks/po.ts` | bisher Sitzungs-Client, jetzt auch Service-Client | Route und Worker |
| Datenbank | `20261121120000_spec25_folder_origin.sql` | `import_jobs.origin`, Guard `guard_import_job_origin`, `route_incoming_job_to_worker` ohne Nutzer für `origin = 'folder'` | lokal; gehostet **nicht** eingespielt |
| UI | `eingang/page.tsx`, `dashboard/page.tsx`, `queries.ts`, `filter.ts` | Kennzeichen „Ordner“, Filter/Zähler „wartet auf Prüfung“ | App |
| LLM | Worker → Ollama (lokal) | **neuer Zufluss:** jede PDF im Ordner ohne eingebettete XML geht an das Modell | Worker |

**Trifecta (1.1)**

| Agent | fremder Inhalt | private Daten | Kanal nach außen | Ergebnis |
|---|---|---|---|---|
| Extraktion im Worker (Ollama) | ja — jetzt auch jede Datei im Ordner | sieht nur die eine Datei | nein; Ausgabe nur zod-validiertes Schema in die DB | keine Trifecta; Wirkung der Ausgabe siehe M1 |

## 2. Befunde

| # | Schwere | Datei:Zeile | Befund | Warum ausnutzbar | Empfohlener Fix |
|---|---|---|---|---|---|
| M1 | Mittel | `worker/folder-pipeline.ts:52-55`; Anzeige `src/app/(app)/eingang/[id]/page.tsx:156-160` | **Ordner-Belege aus der LLM-Extraktion (`pdf_llm`) überspringen das menschliche Review.** Beim Upload führt erst das Speichern im Review (`saveIncomingReview`) in die Prüfstufe; vorher steht der Beleg auf `extracted`, und die Statusmaschine weist `extracted → approved` ab (live: `unzulaessiger Statusuebergang`). Der Ordner-Weg ruft `validateIncomingInvoice` direkt: Der Beleg landet auf `checked`/`needs_review`, `validated_at` ist gesetzt — und genau daran liest die Oberfläche „**im Review bestätigt**, geprüft …“; der Hauptknopf „Daten prüfen und bestätigen“ wird zum Nebenknopf. Live: beide `pdf_llm`-Ordnerbelege des lokalen Stacks haben `validated_at`, 0 Einträge in `incoming_invoice_edits`; als Mitglied Warnungen quittiert und `status = 'approved'` gesetzt → **gelingt** (Rollback). | Wer eine PDF in den Ordner bringt (Scanner, gespeicherter Mailanhang, Netzlaufwerk), steuert über Prompt Injection oder einfach über den Inhalt die vom Modell gelesenen Felder — Lieferant, Betrag, **IBAN**. Das Tor, das Spec 19 dafür vorsah (Mensch vergleicht mit dem Original), fehlt, und die Oberfläche behauptet das Gegenteil. Es bleiben: der Klick auf „Freigeben“ und die zu quittierenden Warnungen (z. B. `supplier_bank_unconfirmed`, M4). Kein automatischer Abfluss → Mittel. | Ordner-Weg für `pdf_llm` wie der Upload: nach der Extraktion auf `extracted`/`awaiting_review` stehen lassen (Stufe 2 erst nach `save_incoming_review`). Zusätzlich die Anzeige nicht aus `validated_at` ableiten, sondern aus einem echten Review-Nachweis; am besten den Nachweis in der DB erzwingen (Freigabe `pdf_llm` nur mit gespeichertem Review). |
| N1 | Niedrig | `worker/watch-folder.ts:202-214`, `:351` | **Giftpillen legen den Ordner-Import still.** (a) Die 20 Plätze je Runde werden **vor** der Bereitschaftsprüfung vergeben, älteste zuerst; eine Datei im Zustand „wartet“ (gesperrt, unlesbar) behält ihren Platz. Live: 20 Dateien ohne Leserecht + 1 neue Datei → zwei Runden je `waiting: 20`, die neue Datei kommt nie dran. (b) Ein Fehler beim Verschieben wirft aus `handleFile` und bricht den ganzen Durchlauf ab. Live: ältere Datei von einem zweiten Prozess offen gehalten (Freigabe ohne Löschen) → `scanFolder` wirft `EBUSY` in jeder Runde, die neuere Datei bleibt liegen; nach Freigabe läuft es weiter. Gemeldet wird nur `folder_scan_Error`, kein Alarm. | Braucht Schreib- bzw. Rechtezugriff auf den Ordner (lokaler Nutzer, Netzlaufwerk); über einen Mailanhang allein nicht erreichbar. Kein Datenverlust, Dateien bleiben sichtbar liegen → Niedrig. | Plätze erst nach der Bereitschaftsprüfung zählen oder wartende Dateien rotieren; `handleFile` je Datei in `try/catch`, Fehler-Datei zurückstellen statt abbrechen; Zähler/Warnung bei wiederholt nicht verarbeitbaren Dateien. |
| I1 | Hinweis | `worker/watch-folder.ts:224-247` | Größe, Stabilität und Typ werden an Pfad-Abfragen geprüft, gelesen wird danach mit `readFile(pfad)` — **ohne Obergrenze und nicht über denselben Handle**. Wächst die Datei zwischen Prüfung und Lesen, liest der Worker sie ganz (Speicher), erst danach greift `byteLength !== size`. Ebenso folgt `readFile` einem in diesem Fenster getauschten Symlink. | Lokaler Schreibzugriff plus Treffen eines Fensters von Millisekunden; Symlinks unter Windows nur mit Sonderrecht. Nicht live gemessen. | Datei einmal öffnen, `fstat` am Handle prüfen, höchstens `size + 1` Bytes lesen. |
| I2 | Hinweis | `worker/watch-folder.ts:267-278`, `:70-88` | Die Annahme „ein Worker-Prozess je Ordner“ ist nirgends erzwungen. Zwei Worker mit derselben `INCOMING_FOLDERS` können einander den frisch angelegten, noch dateilosen Job als „verwaist“ löschen (Waise ohne Storage-Objekt bleibt zurück); `uniqueName` prüft und benennt in zwei Schritten (unter POSIX überschreibt `rename` ein inzwischen entstandenes Ziel). | Fehlkonfiguration, kein Angriff. | Sperrdatei je Ordner (`importiert/.lock` mit `wx`) oder Advisory-Lock je Mandant; `link`+`unlink` statt `rename` unter POSIX. |

### Behebung (23.11.2026)

Branch `security/spec25-m1-n1-i1-i2` ab `main` @ `73f5222`. Nutzerentscheidung vorab: per Upload erfasste `pdf_llm`-Belege gelten als bestätigt (sie kamen nur über das Review in die Prüfstufe), Ordner-Belege müssen neu bestätigt werden.

| Befund | Stand | Was geändert wurde |
|---|---|---|
| M1 | behoben | Migration `20261123120000_review_spec25_m1_review_nachweis.sql`: Spalten `reviewed_at`/`reviewed_by`; `save_incoming_review` setzt den Nachweis bei **jedem** Speichern, auch ohne Änderung (transaktionslokale Marke `incoming.recording_review`); neuer Wächter `guard_incoming_review_proof`: Nachweis nur über diese Funktion (auch nicht über die Service-Rolle oder beim Anlegen), Freigabe eines `pdf_llm`-Belegs ohne Nachweis abgewiesen; Nachweis zählt im Hauptwächter zu den Protokollfeldern (Bestätigen entwertet die Prüfung nicht); Nachtrag für den Upload-Bestand. UI liest `reviewed_at` statt `validated_at` („im Review bestätigt“, Hauptknopf, Freigabe-Hinweis), Fehlermeldung übersetzt. **Abweichung von der Empfehlung:** Der Worker fährt die Prüfstufe weiterhin früh (die Befunde liegen im Review schon vor); das Tor sitzt in der Datenbank statt im Ablauf — damit gilt es für jeden künftigen Auslöser. |
| N1 | behoben | `scanFolder`: Plätze zählen erst nach der Bereitschaftsprüfung (höchstens 200 Dateien ansehen, 20 bearbeiten); `handleFile` je Datei in `try/catch`, Fehler als `folder_file_<code>`; dreimal in Folge gescheiterte Datei einmal als `folder_file_stuck` gemeldet (ohne Namen). |
| I1 | behoben | `FolderFs.read` → `readExact(file, size)`: `lstat`, Öffnen mit `O_NOFOLLOW` (POSIX), `fstat` am Handle mit Vergleich von `dev`/`ino`, Typ und Größe, Lesen von höchstens `size + 1` Bytes. |
| I2 | behoben | `worker/folder-lock.ts`: Sperrdatei `.rechnungstool-worker.lock` je Ordner (`wx`, Rechner + PID); Übernahme nur, wenn der Prozess auf demselben Rechner nicht mehr läuft oder die Sperre > 10 min nicht aufgefrischt wurde; unlesbarer Inhalt → fail closed. Der Worker lässt einen gesperrten Ordner aus und meldet `folder_locked`. `link`+`unlink` statt `rename` entfällt, weil zwei Prozesse nicht mehr auf denselben Ordner kommen. |
| Nebenbefund | behoben | `resumeFolderJobs`: zwei Fenster — `uploaded`/`parsing` und `extracted` mit ungeprüftem Beleg (`incoming_invoices.validated_at is null`). |

**Tests:** vorher 724/725 Unit-Tests (rot nur der lastabhängige Zeitgrenzen-Test `pdf_timeout`), nachher **737/737** (+12: N1 ×3, I1, I2 ×6, Wiederanlauf ×2); `tsc` und `eslint` grün. SQL: neuer Test 31 (vor der Migration rot, danach grün); **alle 43 SQL-Tests grün** auf einer Kopie, von Null mit der Projekt-CLI 2.114.0 aufgebaut (Ports 563xx). Test 20 angepasst: Er gab `pdf_llm`-Belege ohne Review frei — dort setzt er den Nachweis jetzt über dieselbe Marke wie `save_incoming_review`. Probe des Bestandsnachtrags mit Daten (Rollback): Upload-Beleg erhält den Nachweis, Ordner-Beleg nicht. **Echter Lauf** gegen die Kopie: XRechnung im Temp-Ordner → Sperre (zweiter Worker abgewiesen) → Eingang, Storage, KoSIT (26 s) → `checked`, Datei in `importiert/`, Sperrdatei unberührt.

**Nebenbefunde (ohne Sicherheitsbezug)**

- `resumeFolderJobs` (`worker/folder-pipeline.ts:85-95`) holt die 20 **ältesten** Ordner-Jobs in `uploaded/parsing/extracted`. Ein fertiger Job bleibt aber auf `extracted` (live: alle 8 Ordner-Jobs, 7 davon mit geprüftem Beleg). Ab 20 Ordner-Belegen besteht das Fenster nur noch aus erledigten Jobs; ein später liegengebliebener Job wird nicht mehr aufgenommen. Fail-closed (ohne Prüfung keine Freigabe), aber der Beleg bleibt auf „Eingelesen“. Fix: auf `validated_at is null` bzw. fehlenden Beleg einschränken.

## 3. Was in Ordnung ist

- **Herkunft nicht fälschbar:** Mitglied kann `origin = 'folder'` weder anlegen noch ändern (live, Rollback; SQL-Test 28 in der CI); `anon` hat kein `INSERT` auf `import_jobs`.
- **`route_incoming_job_to_worker`:** inhaltlich gleich der Spec-19-Fassung plus Zweig „ohne Nutzer nur `origin = 'folder'`“; Gate-Token bleibt Pflicht; `anon` ohne `EXECUTE`; `search_path = ''`.
- **Mandantentrennung mit Service-Client:** jede Abfrage in `intake.ts`, `stage.ts`, `checks/apply.ts`, `checks/po.ts`, `folder-pipeline.ts` filtert auf `organization_id`; Storage-Pfade über `sourcePath`/`isExpectedSourcePath`; der Mandant kommt aus der Konfiguration, nicht aus der Datei.
- **Upload-Route:** Umbau inhaltlich treu (Diff gelesen): Sitzung → Rate-Limit → Größe → Inhalt → Fingerabdruck → Job → Storage → Pfad.
- **Dateiauswahl:** nur reguläre Dateien direkt im Ordner (`Dirent.isFile` + `lstat`), keine Symlinks/Junctions, keine versteckten/temporären Dateien; Größe vor dem Lesen; Zielnamen aus festen Codes, kein Pfad aus Dateiinhalt.
- **Kundendateien werden nie gelöscht**, nur verschoben; Kollision → Zeitstempel.
- **Logs:** nur Job-ID, Mandant, Code, Bytes, Dauer; Fehler nur als Klasse (`folder_scan_<name>`); Konfigurationsfehler ohne Pfad.
- **Last:** höchstens 20 Dateien je Ordner und Runde, Durchläufe serialisiert; LLM-Last über die bestehende Worker-Schlange.
- **Keine automatische Freigabe** — der Klick bleibt beim Menschen (siehe aber M1).
- Keine Secrets im Diff; keine neuen Abhängigkeiten.

## 4. Lizenzen

Keine Änderung an `package.json`/`package-lock.json` in PR #43 — nichts Neues zu prüfen.

## 5. Nicht geprüft

| Punkt | Grund | Wie nachholen |
|---|---|---|
| Gehostete Instanz (Migration, Advisors) | Datenbank nicht erreichbar („possibly not accessible“), Migration dort nicht eingespielt | nach Restore: Migration einspielen, `get_advisors`, Rechte-Abfrage wie oben |
| Lauf von Null in einer Kopie | Speicher reicht nicht neben Stack + Ollama (Stolperstein P6) | CI-Job `db` (Run 45052470176, grün) deckt Migration + Test 28 ab |
| Netzlaufwerk, lange Pfade (> 260 Zeichen) | keine Testumgebung | Probe mit `subst`/UNC-Pfad und langem Dateinamen gegen `moveTo` |
| I1 (Wachsen/Symlink zwischen Prüfung und Lesen) | Fenster nicht reproduzierbar ohne Instrumentierung | Probe mit eingeschobener Verzögerung im `FolderFs` |
| Zwei Worker auf demselben Ordner (I2) | nur statisch | zwei Worker-Prozesse gegen einen Temp-Ordner |

## 6. Außerhalb der Checkliste aufgefallen (noch nicht geprüft)

- **Wer darf in den Ordner schreiben?** Die Vertrauensgrenze des Ordner-Imports ist die Dateisystem-Berechtigung des Ordners — sie steht in keiner Kunden-Doku. Wird der Ordner per Mail-Regel automatisch mit Anhängen befüllt (Freigabepunkt C nennt „Speichern aus dem Mailprogramm“), speist jeder externe Absender direkt den LLM-Weg; M1 wiegt dann schwerer. **Frage an den Betreiber:** Soll das Installationshandbuch die Ordnerrechte und die Mail-Regel ausdrücklich regeln?

## 7. Vorschläge für die Checkliste

- **Zweiter Auslöser für eine bestehende Pipeline:** Prüft der neue Weg dieselben *menschlichen* Tore wie der alte — nicht nur dieselben technischen Prüfungen? Hier war der Code gemeinsam, das Review-Tor aber am Frontend-Ablauf festgemacht.
- **Anzeige aus Ersatzmerkmal:** Wo die UI „bestätigt/geprüft“ aus einem Feld ableitet, das ein anderer Weg ebenfalls setzt.
- **Datei-Eingänge ohne HTTP:** Giftpillen (Dateien, die nie fertig werden oder nicht verschiebbar sind) und Lesen am geprüften Handle.
