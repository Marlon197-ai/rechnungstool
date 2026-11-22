# Security-Review Rechnungserstellungs-Tool — Spec 23 (Angebote), 22.11.2026

- **Stand:** `main` @ `4df29a1` (enthält PR #40 = Spec 23 A und PR #41 = Spec 23 B). Gelesen im Arbeitsbaum des Branches `spec/25-ordner-import`; dieser ändert keine Datei des Umfangs (`git diff --name-only 4df29a1 HEAD` ohne Treffer auf `quote`/`angebot`).
- **Umfang:** alle 51 Dateien aus `git diff 42e84cf 4df29a1` (7 389 Zeilen hinzu, 545 entfernt): zwei Migrationen, zwei SQL-Tests, Server Actions, Route `/api/quotes/[id]/pdf`, Lib, Seiten, Komponenten, zwei E2E-Skripte. Nicht der Rest des Projekts.
- **Grundlage:** Checkliste des Betreibers (`security-review-checkliste.md`), Skill `sicherheits-review` (Vorgehen P1–P5), Vorgänger-Review vom 06.11.2026 (Praxis 3).
- **Ergebnis:** 0 kritisch · 0 hoch · 1 mittel (M1) · 3 niedrig (N1–N3) · 1 Hinweis (I1). Alle Befunde setzen ein **angemeldetes Mitglied des eigenen Mandanten** voraus, das an der Oberfläche vorbei direkt gegen PostgREST/Storage arbeitet. Mandantentrennung hält; `anon` erreicht nichts.

## 1. Inventar

| Einstieg | Art | Auth / Mandant | Datenhaltung |
|---|---|---|---|
| `createQuote`, `updateQuote`, `deleteQuote`, `issueQuote`, `setQuoteDecision`, `regenerateQuotePdf` (`src/lib/quote/actions.ts`) | Server Actions (öffentliche POST-Endpunkte) | `resolveFormContext` → `getUser()` + aktiver Mandant serverseitig; jede Abfrage zusätzlich `.eq("organization_id")` | `quotes`, `quote_items` |
| `createDraft` mit `quoteId` (`src/lib/invoice/actions.ts`) | Server Action | wie oben; Verknüpfung über Trigger | `invoices.quote_id` |
| `GET /api/quotes/[id]/pdf` | Route | `requireActiveOrgForApi`, `isUuid`, Org-Filter, nur bestätigtes PDF; Signed URL 60 s aus der Sitzung | Storage `invoices/{org}/quotes/{id}/angebot.pdf` |
| Seiten `/angebote`, `/angebote/neu?von=`, `/angebote/[id]`, `/rechnungen/neu?angebot=` | Server Components | `requireActiveOrg`, `isUuid`, `getQuote(id, org)` | — |
| RPCs `issue_quote`, `set_quote_decision` | `security definer`, `authenticated` | `auth.uid()`, `is_member`, `account_locked` | Status, Nummer, `sent_at`, `decided_at`, `pdf_path` |
| RPCs `reserve_quote_pdf_upload`, `confirm_quote_pdf` | `security definer`, `authenticated` + Gate-Token `finalize` | wie oben | `quote_pdf_uploads`, `pdf_sha256` |
| RPCs `update_quote_draft`, `replace_quote_items` | Invoker, `authenticated` | RLS | Kopf + Positionen |
| Trigger `link_quote_on_invoice_insert`, `release_quote_from_invoice`, `enforce_quote_immutability`, `enforce_quote_item_immutability`, `guard_invoice_quote_link` | `security definer` in `private` | kein `EXECUTE` für Clients | — |
| Storage-Policy `quote_pdf_insert` | INSERT `authenticated` | `private.is_quote_pdf_path`: Pfad aus der Zeile, `pdf_sha256 is null`, Reservierung derselben Person < 10 min | — |
| LLM / Agenten / Browser-Automation | — | Spec 23 berührt keinen LLM-Pfad | — |

## 2. Befunde

| # | Schwere | Datei:Zeile | Befund | Warum ausnutzbar | Empfohlener Fix |
|---|---|---|---|---|---|
| M1 | Mittel | `supabase/migrations/20261118120000_spec23a_quotes.sql:198-200` (Trigger nur `before update or delete`), Policy `quote_insert` `:491-494`; Folge in `20261120120000_spec23b_quote_status.sql:265-267` (`issue_quote`) | **Verwaltete Spalten sind beim `INSERT` frei setzbar.** `sent_at`, `decided_at`, `pdf_path`, `pdf_sha256` prüft der Unveränderbarkeits-Trigger nur bei UPDATE; die Insert-Policy prüft nur `status`/`number`. Live belegt: (a) Entwurf mit eigenem `pdf_sha256` → `issue_quote` versendet ihn mit Nummer, die Fremd-Prüfsumme bleibt, Storage lehnt jeden Upload ab (`pdf_sha256 is null` verlangt), `storeQuotePdf` überspringt (`if (quote.pdf_sha256) return`) → **versendetes Angebot dauerhaft ohne PDF**, Oberfläche zeigt „PDF ansehen“, Abruf 404. (b) Entwurf mit rückdatiertem `sent_at` → `issue_quote` liefert still `NULL` (Idempotenz-Abkürzung), Angebot nie versendbar; nach Rechnung + Löschen des Entwurfs fällt es auf **„angenommen“** mit `decided_at` zurück, obwohl es nie versendet war. | Ein Mitglied mit gültiger Sitzung (JWT aus dem eigenen Browser) schickt einen `POST /rest/v1/quotes` mit den Spalten. Kein Zusatzwissen außer dem Pfadformat (steht im Check-Constraint). Schaden: gefälschte Statushistorie und fehlender Handelsbrief (§ 257 HGB) — dauerhaft, weil die Felder danach unveränderbar sind. Kein Abfluss, nur eigener Mandant → Mittel. | Trigger auf `before insert or update or delete` erweitern; bei INSERT ohne Marke verlangen: `sent_at`, `decided_at`, `pdf_path`, `pdf_sha256`, `number`, `numbered_at` sind NULL und `status = 'draft'`. Alternativ Spalten-Grant: `grant insert (…nur Inhaltsspalten…) on quotes to authenticated`. SQL-Test 26 um den INSERT-Fall ergänzen. Zusätzlich `issue_quote`: `sent_at is not null and number is null` als Fehler statt `return NULL`. |
| N1 | Niedrig | `20261118120000_spec23a_quotes.sql:425-476` (`update_quote_draft`), Spalten `total_*`/`tax_breakdown` ohne DB-Prüfung | **Gespeicherte Summen werden in der Datenbank nicht gegen die Positionen geprüft.** Live: `total_gross = 1,00` bei Positionen über 10 000,00 gespeichert, `issue_quote` schreibt fest. Danach verweigert `quotePdfInput` (`src/lib/quote/pdf.ts:102-106`) jedes PDF → versendetes Angebot dauerhaft ohne PDF; Liste und Detail zeigen 1,00 €. Die Rechnung daraus rechnet korrekt neu (`adapters/quote.ts` → Formular → Engine). | Mitglied ruft `update_quote_draft` direkt per PostgREST. Die Server Actions rechnen immer neu, der Weg über die Oberfläche ist sauber. Schaden: Anzeige falsch, PDF fehlt dauerhaft; kein Geldfluss, weil die Rechnung neu rechnet → Niedrig. | In `issue_quote` vor dem Festschreiben `total_net = sum(line_net)` prüfen (Netto ist ohne Steuerlogik in SQL prüfbar) und sonst ablehnen; die volle Steuerprüfung bleibt im Code (Kernprinzip 2). Damit kann kein inkonsistentes Angebot mehr eingefroren werden. |
| N2 | Niedrig | `20261120120000_spec23b_quote_status.sql:452-508` (`is_quote_pdf_path`, `quote_pdf_insert`); `src/lib/quote/archive.ts:61-78` | **Reservierungsfenster ist vom Nutzer selbst beschreibbar.** Die Reservierung (Gate) bindet an `reserved_by = auth.uid()`; den Upload macht der Server mit dem JWT des Nutzers. Live: Mitglied legt im 10-min-Fenster mit eigenem JWT ein beliebiges Objekt an den Pfad. Der Server erkennt die Abweichung korrekt (`QuotePdfMismatchError`, nie bestätigt) — kann das Objekt aber weder überschreiben noch löschen (keine UPDATE-/DELETE-Policy). → PDF dauerhaft blockiert. | Mitglied muss Pfad und Zeitpunkt treffen (nach Klick auf „Versenden“, vor dem Server-Upload) — eine Bedingung mehr als M1, gleiche Wirkung. Das gefälschte PDF wird **nicht** ausgeliefert (Route verlangt `pdf_sha256`) → Niedrig. | Ersatzweg für den Fall „liegt, passt nicht, nicht bestätigt“: gated RPC, die den Pfad zur Löschung vormerkt (`pending_storage_deletions`) bzw. Upload unter einem Pfad mit Reservierungs-Nonce (`…/angebot-<nonce>.pdf`, Nonce erst bei `confirm` in die Zeile). |
| N3 | Niedrig | `20261120120000_spec23b_quote_status.sql:150-184` (`link_quote_on_invoice_insert`, `security definer`, `BEFORE INSERT`) | **Status-Orakel über fremde Angebote.** Der Definer-Trigger läuft **vor** der RLS-Prüfung `WITH CHECK` auf `invoices`. Live als Mandant A mit `organization_id = B`: fremder Entwurf → RLS-Meldung; fremdes **abgelehntes** Angebot → „aus einem abgelehnten Angebot entsteht keine Rechnung“; unbekannte ID → „Angebot nicht gefunden“. Seiteneffekte (Sperre, Nummer, `invoiced`) rollen mit der Anweisung zurück — verifiziert. | Braucht die UUID des fremden Mandanten **und** des Angebots (nicht erratbar) → Niedrig; Leck nur Existenz + Status. | Am Anfang des Triggers: `if not private.is_member(new.organization_id) and not private.is_internal_caller() then raise … errcode '42501'` mit derselben Meldung wie RLS — dann sieht ein Fremder nur noch die RLS-Antwort. |
| I1 | Hinweis | `20261120120000_spec23b_quote_status.sql:661-663` (Schritt B3a entfallen) | **Angebote samt Käuferdaten werden vom Löschlauf nie gelöscht — auch nie versendete Entwürfe.** Bewusste Nutzerentscheidung B (20.11.2026). Für versendete Angebote trägt § 257 HGB (6 Jahre); für nie versendete Entwürfe gibt es keine Aufbewahrungspflicht, der Personenbezug (Name, Anschrift, E-Mail, USt-IdNr. Dritter) bleibt nach Kontolöschung unbegrenzt. | Kein Angriff; Speicherbegrenzung (Art. 5 Abs. 1 lit. e DSGVO). | **Frage an den Betreiber:** Nie versendete Entwürfe (`sent_at is null and number is null`) im Löschlauf doch löschen oder anonymisieren, versendete nach Ablauf der 6 Jahre? |

**Nebenbefunde (ohne Sicherheitsbezug):**
- `createDraft` (`src/lib/invoice/actions.ts`, Fehlerzweig) übersetzt jeden `42501` bei gesetzter `quoteId` in „als abgelehnt markiert“ — auch ein gesperrtes Konto (`account_locked`) oder eine RLS-Ablehnung bekommt diese Meldung.
- `issue_quote` liefert bei `sent_at is not null and number is null` still `NULL`; die Action meldet danach nur „PDF fehlt“. Erst durch M1 erreichbar.

### Widerlegt (live)

| Vermutung | Ergebnis | Beleg |
|---|---|---|
| V3: Sitzungsmarke `quote.transition` ist vom Client setzbar | widerlegt | `POST /rest/v1/rpc/set_config` → `PGRST202` (nur `public` exponiert); selbst mit gesetzter Marke blockt die RLS-`WITH CHECK` (`status = 'draft'`) jede Statusänderung (`UPDATE 0` bzw. „violates row-level security policy“) |
| V6: Eine ältere Storage-Policy erlaubt Schreiben unter `{org}/quotes/…` | widerlegt | 6 Policies auf `storage.objects`; `is_import_source_path` verlangt Segment `imports`, `is_deletable_datev_export` `datev-exports`; keine UPDATE-Policy (`UPDATE 0`) |
| Bestätigtes Angebots-PDF löschbar/überschreibbar | widerlegt | keine passende DELETE-/UPDATE-Policy |

### Behebung (22.11.2026)

Branch `security/spec23-m1-n1-n3` ab `main` @ `4df29a1`. Migration `20261122120000_review_spec23_m1_n1_n3.sql`, SQL-Test `29-review-spec23-m1-n1-n3.test.sql` (in der CI ergänzt).

| Befund | Stand | Was geändert wurde |
|---|---|---|
| M1 | behoben | `trg_quotes_immutable` jetzt `before insert or update or delete`; beim INSERT müssen `status = draft` und `number`, `numbered_at`, `sent_at`, `decided_at`, `pdf_path`, `pdf_sha256` NULL sein — für jeden Aufrufer, auch intern. `issue_quote` meldet „versendet ohne Nummer“ als Fehler (`55000`) statt still NULL. |
| N1 | behoben | `issue_quote` prüft vor dem Festschreiben `total_net = Summe line_net` und `total_gross = total_net + total_tax` (`22023`); ein abgelehnter Versand verbraucht keine Nummer. Abweichung von der Empfehlung: zusätzlich die Brutto-Gleichung, weil sie ohne Steuerlogik prüfbar ist. |
| N3 | behoben | `link_quote_on_invoice_insert` prüft zuerst `is_internal_caller() or is_member(new.organization_id)` und antwortet sonst mit derselben Meldung und demselben Code wie die RLS. |
| N2 | behoben | Entscheidung des Betreibers 22.11.: „Löschrecht im Fenster“. Migration `20261122130000_review_spec23_n2.sql`: DELETE-Policy `quote_pdf_unconfirmed_delete` mit derselben Bedingung wie das Ablegen (`is_quote_pdf_path`: Pfad aus der Zeile, `pdf_sha256` NULL, frische Reservierung derselben Person). `storeQuotePdf` räumt ein abweichendes, unbestätigtes Objekt und legt neu ab; verweigert die Policy, bleibt es beim `QuotePdfMismatchError`. Ein bestätigtes PDF bleibt unlöschbar. |
| I1 | zurückgestellt | Entscheidung des Betreibers 22.11.: nie versendete Entwürfe (`sent_at` und `number` NULL) löschen, versendete behalten. **Wartet auf den Merge von PR #42 (Spec 24):** Beide ändern `private.execute_due_deletions`; eine Migration auf dem Stand von `main` liefe nach der von Spec 24 und überschriebe deren Schritt B4a (`mail_settings`). Umsetzung danach auf dem Stand mit B4a; Tests 25 (Abschnitt 12) und 26 (Abschnitt 10) sind dann anzupassen. Achtung: Entwürfe, auf die `supersedes_quote_id` zeigt, ausnehmen (Fremdschlüssel ohne Kaskade). |

N2-Nachweis: `scripts/e2e-quote-b.ts` Abschnitt 7 (Mitglied legt im Fenster eine fremde Datei ab) — vor dem Fix 2 Prüfungen rot („Es wird nicht überschrieben“, kein PDF), danach grün (abgelegt = erzeugt = bestätigt; bestätigtes PDF bleibt unlöschbar); Test 29 prüft die Policy im Katalog.

Testzahlen: vorher 38 SQL-Tests grün, 677 Unit-Tests grün. Test 29 vor der Migration rot (M1a), danach grün. Nach der Migration: 39/39 SQL-Tests, 677/677 Unit-Tests, `tsc` ohne Fehler, `eslint` sauber, `npm run build` grün. Rechte der drei ersetzten Funktionen vor/nach identisch (`proacl`-Vergleich). Echter Lauf `scripts/e2e-quote-b.ts` gegen `next start`: alle Prüfungen grün (Versenden, PDF byte-identisch, veraPDF, Ablehnen/Annehmen, Rechnung, KoSIT, Storno, Rückfall, neue Version, Fremdmandant).

## 3. Was in Ordnung ist

- **Rechte nur ausdrücklich (Review M2 wirkt):** Keine Angebots-Funktion für `anon` ausführbar, alle Definer mit `search_path=""`; `quote_counters`/`quote_pdf_uploads` ohne Client-Rechte; `TRUNCATE` für `anon`/`authenticated` entzogen und zusätzlich per Trigger gesperrt.
- **RLS auf allen vier Tabellen**, jede Policy mit `is_member(organization_id)`, UPDATE mit `USING` und `WITH CHECK`, Schreiben bei `account_locked` gesperrt.
- **Defense in Depth im Code:** Mandant aus der Sitzung, nie aus dem Formular; jede Abfrage zusätzlich auf `organization_id` gefiltert; IDs per `isUuid`; `getUser()` statt `getSession()`.
- **Server rechnet neu** (`buildQuote`), PDF nur bei Summengleichheit, Rechnung aus Angebot läuft durch Formular → Schema → Engine.
- **Unveränderbarkeit ab `sent`** (UPDATE/DELETE) und Nummern-Einmaligkeit unter Zeilensperre; Nummer + Statuswechsel nur über Trigger/RPC.
- **PDF-Ablage:** Gate-Token, Reservierung mit SHA-256, Upload ohne Überschreiben, Byte-Gegenprobe, Bestätigung genau einmal; Route liefert nur bestätigte PDFs über eine 60-s-Signed-URL aus der Sitzung.
- **Ausgabe:** kein `dangerouslySetInnerHTML`, alle `href` aus IDs; PDF-Text über `drawText` mit Glyphenprüfung; Freitexte längenbegrenzt (DB-Check + zod).
- **Keine Secrets** im Commit-Bereich `42e84cf..4df29a1` (0 Treffer auf `sb_secret_`, JWT-Präfix, Private Keys); E2E-Skripte nutzen nur Publishable Key + Anmeldung.

## 4. Lizenzen

Spec 23 ändert weder `package.json` noch `package-lock.json` (`git diff --stat` leer) — keine neuen Abhängigkeiten, keine neue Lizenzprüfung nötig. Neue Assets: keine (Schriften NotoSans bestanden vorher).

## 5. Nicht geprüft

| Punkt | Grund | Wie nachholen |
|---|---|---|
| Gehostete Entwicklungsinstanz (Policies, Default-ACL) | Supabase-MCP am 22.11. mit Connection-Timeout; laut Notiz liegen die Migrationen 23 A/B dort noch nicht | nach dem Einspielen Katalogabfragen aus Abschnitt 2 dort wiederholen (gehostete Default-ACL wich schon einmal ab, Review M2) |
| Gleichzeitigkeit (`issue_quote` ∥ Übernahme, Doppel-Bestätigung) | nur statisch gelesen: beide sperren die Angebotszeile `for update` | zwei psql-Sitzungen mit `pg_sleep` im Trigger |
| Lauf von Null über die Kopie (`--workdir`) | bewusst abgewichen: zweiter Stack neben Docker + Ollama sprengt den Speicher (Abstürze früher); stattdessen laufender lokaler Stack, alle Proben mit `ROLLBACK` | CI-Job `db` belegt den Aufbau aus den Dateien von Null (22.11. grün) |
| Ratenbegrenzung der Server Actions (PDF-Erzeugung) | nicht Teil von Spec 23; PDF entsteht je Angebot höchstens einmal erfolgreich | bei einem Gesamt-Review |
| Offene Befunde vom 06.11. (alt M3 Supabase-MCP full-access, alt M1 Dashboard-Teil, alt N1–N7) | außerhalb des Umfangs, nicht neu geprüft | übernommen, Stand unverändert laut Praxis 3 |

## 6. Außerhalb der Checkliste aufgefallen (noch nicht geprüft)

1. **Gleiches Reservierungsmuster bei Rechnungs-Artefakten und DATEV-Exporten** (Review B4, `is_artifact_path`, `is_datev_export_path`): Der Mechanismus hinter N2 stammt von dort. Bei finalisierten Rechnungen wöge ein blockiertes Artefakt schwerer (GoBD). **Frage: Soll ich das als eigenen Punkt prüfen?**
2. **Lokale CSP blockiert den Realtime-Websocket** (`connect-src` ohne `ws://127.0.0.1:54321`), heute im Visual Loop gesehen. Kein Sicherheitsproblem, eher eine zu enge Regel. **Frage: aufnehmen?**

## 7. Vorschläge für die Checkliste

- **Unveränderbarkeit auch beim INSERT prüfen:** „Welche Spalten setzt nur der Server/Trigger — sind sie beim Anlegen ebenfalls gesperrt?“ (hier M1). Muster: `before update or delete` ohne `insert`.
- **Definer-`BEFORE`-Trigger laufen vor RLS `WITH CHECK`:** Seiteneffekte und Fehlermeldungen entstehen, bevor die Mandantenprüfung greift (hier N3).
- **Abgeleitete Werte in der DB gegen ihre Quelle prüfen**, wenn eine RPC sie entgegennimmt — „der Server rechnet neu“ gilt nur für den eigenen Pfad, nicht für PostgREST direkt (hier N1).
- **Reservierungsfenster:** „Kann der Nutzer mit seinem eigenen JWT zwischen Reservierung und Server-Upload schreiben, und gibt es danach einen Rückweg?“ (hier N2).
