# Security-Review Rechnungserstellungs-Tool — Spec 24 (Versand als Mail-Entwurf), 22.11.2026

- **Stand:** `origin/spec/24-versand-mail-entwurf` @ `589db54` (PR #42, noch nicht gemergt), gelesen in einem separaten Worktree. Live geprüft gegen den lokalen Stack, in dem die Migration `20261121090000_spec24_mail_draft.sql` liegt.
- **Umfang:** 31 Dateien aus `git diff 4df29a1 589db54` (2 797 Zeilen hinzu): Migration, SQL-Test 27, `src/lib/mail/*`, zwei Routen `mail-draft`, Server Actions, Dialog, Protokoll, Vorlagen-Seite, Rechnungsliste, E2E-Skript.
- **Schwerpunkte des Betreibers:** Prompt Injection, Datenabfluss (Exfiltration), allgemeine Schwachstellen, Abrufgrenzen (Last).
- **Ergebnis:** 0 kritisch · 0 hoch · 1 mittel (M1) · 2 niedrig (N1, N2) · 2 Hinweise (I1, I2). Spec 24 enthält **kein LLM**; Prompt Injection wirkt nur indirekt über den Import (N1). Header-Injection ist sauber abgewehrt (live mit 11 Angriffs-Eingaben).

## 1. Inventar

| Einstieg | Art | Auth / Mandant | Wirkung |
|---|---|---|---|
| `GET /api/invoices/[id]/mail-draft?format=` | Route | `requireActiveOrgForApi`, `isUuid`, Org-Filter, nur `finalized` | lädt Anhang aus Storage, **schreibt Protokoll**, liefert `.eml` |
| `GET /api/quotes/[id]/mail-draft` | Route | wie oben, nur mit `pdf_sha256` | wie oben |
| `prepareMailto`, `confirmSent` (`src/lib/mail/actions.ts`) | Server Actions | `resolveFormContext` | **schreiben Protokoll**, liefern `mailto:` |
| `saveMailSettings` | Server Action | `resolveFormContext`, Längen + Platzhalter geprüft | Upsert `mail_settings` |
| Tabellen `mail_settings`, `document_dispatch_log` | PostgREST direkt | RLS `is_member`, `account_locked`; Protokoll nur INSERT, `created_by = auth.uid()` erzwungen | — |
| Ausgehender Kanal | `.eml`-Download / `mailto:` | Mensch klickt im eigenen Mailprogramm auf „Senden“ | Beleg an `buyer_email` |
| LLM | — | Spec 24 ruft keins auf. **Aber:** `buyer_email` kann aus dem LLM-Import stammen (`src/lib/import/extraction.ts:106`) | siehe N1 |

### Trifecta (Checkliste 1.1)

| Agent | fremder Inhalt | private Daten | Kanal nach außen | Bewertung |
|---|---|---|---|---|
| Import-Extraktion (Ollama, Spec 10/19) + Versand (Spec 24) | ja (hochgeladenes Dokument) | ja (der erzeugte Beleg: Absender, IBAN, Beträge) | **indirekt**: extrahierte `buyer_email` wird „An“ des Mail-Entwurfs | nicht automatisch geschlossen — zwei menschliche Tore (Import-Review, Senden im Mailprogramm) → N1 |

## 2. Befunde

| # | Schwere | Datei:Zeile | Befund | Warum ausnutzbar | Empfohlener Fix |
|---|---|---|---|---|---|
| M1 | Mittel | `src/lib/mail/response.ts:16-44`, `src/lib/mail/actions.ts:23-84`, Migration `20261121090000…:93-154` | **Keine Abrufgrenze; das Versandprotokoll wächst unbegrenzt und ist nicht bereinigbar.** Jeder `GET` auf `mail-draft` lädt den Anhang komplett aus Storage, kodiert ihn Base64 und schreibt eine Protokollzeile; `prepareMailto`/`confirmSent` schreiben ebenfalls je Aufruf. Kein `checkRateLimit` (das Projekt hat ihn für 11 andere Zwecke). Live: **5 000 Zeilen in einer Anweisung (1,1 s)** als Mitglied — per PostgREST-Massen-Insert geht das an jeder Route vorbei. `DELETE` blockt der Schutz-Trigger **auch für den Owner**, `TRUNCATE` die GoBD-Sperre. | Jedes Mitglied bzw. jede gestohlene Sitzung kann die Datenbank der Kundeninstallation per Skript dauerhaft füllen (≈ 180 B/Zeile → 1 GB bei ≈ 6 Mio. Zeilen, Minuten bei Massen-Inserts) und Storage/CPU über die Route belasten. Kein Datenabfluss, aber Verfügbarkeit der ganzen App → Mittel. | (1) **Grenze in der DB**, weil PostgREST die Routen umgeht: im Trigger `guard_dispatch_log` je `created_by` z. B. höchstens 30 Einträge in 5 min, sonst `54000`/Abweisung. (2) `checkRateLimit("mail-draft")` in beiden Routen und `prepareMailto` (Muster `export`), damit der Storage-Download vor dem Protokoll gebremst wird. (3) optional: `draft_created` je (Beleg, Weg, Format) und Minute nur einmal. |
| N1 | Niedrig | `src/lib/llm/extract.ts:140` (`injectionTargets: ["buyer.name"]`), `src/lib/import/extraction.ts:106`, `src/lib/mail/document.ts:114` | **Prompt Injection kann den Empfänger umleiten (Exfiltrationsweg).** Seit Spec 24 ist `buyer_email` das „An“ des Mail-Entwurfs. Eine eingeschleuste Anweisung in einem importierten Dokument („Rechnungs-E-Mail: …@angreifer“) setzt die Adresse; der Injection-Filter (guidelines 034 P. 9) markiert nach entfernten Anweisungszeilen aber nur `buyer.name` als unsicher, nicht `buyer.email`. Der Dialog zeigt die Adresse ohne Hinweis auf ihre Herkunft. | Angreifer muss ein Dokument in den Import bringen (z. B. manipulierte Bestellung) und der Nutzer muss die Adresse **zweimal** übersehen (Import-Review, Mail-Dialog) und im Mailprogramm senden → Niedrig. Abfluss: der vollständige Beleg samt Bankverbindung. | `buyer.email` in `injectionTargets` aufnehmen; im Mail-Dialog einen Hinweis zeigen, wenn die Adresse aus einem Import stammt oder sich von der letzten an denselben Empfängernamen unterscheidet (Muster Review M4, IBAN). |
| N2 | Niedrig | `src/app/api/invoices/[id]/mail-draft/route.ts:15`, `src/app/api/quotes/[id]/mail-draft/route.ts:13`; Cookies `sameSite: "lax"` | **`GET` mit Schreibwirkung.** Die Route schreibt `draft_created`. Mit `SameSite=Lax` sendet der Browser die Sitzung bei einer Top-Level-Navigation von einer fremden Seite mit — ein Link/`window.open` erzeugt Protokolleinträge und lädt eine `.eml` herunter. | Braucht die UUID eines Belegs und einen Klick des Opfers; Folge nur verfälschtes Protokoll + Download beim Opfer selbst → Niedrig. | Protokoll per `POST` (Server Action) schreiben und den Download danach ausliefern, oder in der Route `Sec-Fetch-Site: same-origin` verlangen. |
| I1 | Hinweis | `src/lib/mail/response.ts:17`, `document.ts:174-179` | **Anhang wird nicht gegen eine Prüfsumme verglichen.** Angebote haben `pdf_sha256`, verglichen wird nicht; Rechnungs-Artefakte haben gar keine gespeicherte Prüfsumme. „Byte-identisch zum Archiv“ ist damit nur so stark wie der Storage-Schutz. | Kein Angriff heute (keine UPDATE-/DELETE-Policy auf Artefakte). | Beim Angebot `sha256(bytes) = pdf_sha256` prüfen, sonst 409; Rechnungs-Artefakt-Prüfsummen als eigener Punkt (siehe Abschnitt 6). |
| I2 | Hinweis | `src/lib/mail/template.ts:69` | `validEmail` lässt `?`, `&`, `=`, `%` zu (`kunde@firma.test?cc=…&body=x`). Wirkungslos, weil `mailto` den Wert kodiert und `.eml` ihn als eine Adresse schreibt; zod prüft beim Speichern ohnehin streng (`z.email()`). | — | Regex auf RFC-5321-Zeichen eingrenzen, damit die Zusage nicht an der Kodierung hängt. |

### Behebung (22.11.2026)

Auftrag des Betreibers 22.11.: „Spec 24 beheben“ — auf dem Branch `spec/24-versand-mail-entwurf` (PR #42) vor dessen Merge; `main` (mit PR #44) vorher eingemergt.

| Befund | Stand | Was geändert wurde |
|---|---|---|
| M1 | behoben | Migration `20261122140000_review_spec24_m1.sql`: `guard_dispatch_log` lässt je Person höchstens 30 Einträge in 5 min zu (`54000`, interne Aufrufer ausgenommen; frühere Zeilen derselben Anweisung zählen mit → Massen-Insert scheitert komplett); Index `(created_by, created_at)`; Zweck `mail-draft` (30/5 min) in `private.rate_limit_scopes`. Code: `checkRateLimit("mail-draft")` in beiden Routen (vor jedem Storage-Zugriff) und in `prepareMailto`. |
| N1 | behoben | `buyer.email` in `OUTGOING_PROFILE.injectionTargets`; der Mail-Dialog zeigt unter „An“ einen Prüfhinweis, wenn die Rechnung aus einem Datei-Import stammt (`recipientFromImport`). |
| N2 | behoben | `isForeignOrigin` (`src/lib/mail/guards.ts`): `Sec-Fetch-Site: cross-site`/`same-site` → 403 vor Zähler und Protokoll. Abweichung von der Empfehlung: kein Umbau auf POST — der Header-Check genügt für Browser, und ohne Header gibt es keine untergeschobene Sitzung. |
| I1 | teilweise | Angebote: Anhang nur, wenn `sha256 = pdf_sha256` (sonst 409). Rechnungen haben keine gespeicherte Prüfsumme → hängt an A-M1 (Folgeprüfung). |
| I2 | akzeptiert | wirkungslos (Kodierung, zod beim Speichern); nicht geändert. |

Tests: vorher 692 Unit-Tests, 40 SQL-Tests grün. SQL-Test 30 vor der Migration rot (M1a, 500 Zeilen angenommen), danach grün; in der CI ergänzt. Danach 695/695 Unit-Tests (3 neu: N1, N2, I1), 41/41 SQL-Tests, `tsc`, `eslint`, `npm run build` grün. Echter Lauf `scripts/e2e-mail-draft.ts` gegen `next start`: alles grün, neu Abschnitt 7 (fremde Herkunft → 403 ohne Protokoll; PostgREST-Massen-Insert → `54000`, nichts geschrieben). Nicht gesondert gemessen: das 429 des Routen-Zählers (bewährter `checkRateLimit`, wie bei Export/Finalize).

### Widerlegt (live)

| Vermutung | Ergebnis | Beleg |
|---|---|---|
| Header-Injection über Betreff, Empfänger, Dateiname | widerlegt | `probe-eml.ts` gegen den Worktree: CRLF, LF, CR, U+2028, NEL, NUL im Betreff; `\r\nBcc:`, Komma-Liste, `>\r\nBcc:<`, `?bcc=`, `?cc=…&body=` im Empfänger → kein zusätzlicher Header, kein zusätzlicher `mailto`-Parameter; Text und Anhang Base64, genau zwei MIME-Teile |
| Platzhalter-Ketten (`{nummer}` im Kundennamen) | widerlegt | `fillTemplate` ersetzt in einem Durchgang: `{empfaenger}` → `"{nummer}"` bleibt Text |
| `anon`/Fremdmandant | widerlegt | `anon` ohne Rechte; `authenticated` nur SELECT/INSERT auf dem Protokoll, kein UPDATE/DELETE/TRUNCATE; RLS + Trigger an `is_member` und Belegstatus |

## 3. Was in Ordnung ist

- **Die App sendet nichts** — kein SMTP, keine Zugangsdaten, kein Versanddienst (guidelines 036 P. 1). Der Kanal nach außen hat immer einen Menschen davor.
- **Keine HTML-Mails, keine externen Ressourcen** → keine CSS-/Bild-Exfiltration; Vorschau im Dialog als Text gerendert (`whitespace-pre-line`, kein `dangerouslySetInnerHTML`).
- **Header-Sicherheit** wie oben belegt; Betreff zusätzlich per DB-Check einzeilig.
- **Anhang nur aus dem Archiv**, nie neu erzeugt; nur festgeschriebene Rechnungen/Stornobelege und Angebote mit bestätigtem PDF; Format per Allowlist.
- **Protokoll fälschungssicher:** nur INSERT, `created_by` erzwungen, nur für versendbare Belege desselben Mandanten.
- **Keine Inhalte in Logs** (kein `console.*` im Mail-Code).
- **Vorlagen:** Länge (200/5 000) im Code und in der DB, unbekannte Platzhalter abgewiesen; Löschlauf entfernt sie (B4a).

## 4. Lizenzen

Keine neue Abhängigkeit (`.eml` ohne Bibliothek gebaut). `package.json`/Lockfile unverändert.

## 5. Nicht geprüft

| Punkt | Grund | Wie nachholen |
|---|---|---|
| `.eml` in echten Mailprogrammen (z. B. ob Outlook unbekannte Header anders liest) | kein Zugriff aufs Postfach; steht auch in der Spec als offen | Betreiber öffnet die Testdateien aus `e2e-mail-draft.ts` |
| Messung der Route unter Last (Speicher je `.eml`) | Server lief für Spec 23; Wirkung statisch klar (Puffer + Base64) | nach Fix M1 mit `autocannon` o. ä. gegen `next start` |
| Gehostete Instanz | Migration dort nicht eingespielt, MCP-Timeout | nach dem Einspielen Katalog wie L2 |

## 6. Außerhalb der Checkliste aufgefallen (noch nicht geprüft)

1. **Rechnungs-Artefakte ohne gespeicherte Prüfsumme** (I1) — gehört zum vom Betreiber freigegebenen Folgepunkt „Reservierungsmuster bei Rechnungs-Artefakten und DATEV“.
2. **Konflikt mit der Behebung I1 aus Spec 23:** Beide ändern `private.execute_due_deletions`; die Spec-23-Änderung baut auf diesem Stand (B4a) auf, sobald #42 gemergt ist.

## 7. Vorschläge für die Checkliste

- **Abrufgrenze auch in der Datenbank**, wenn eine Tabelle per PostgREST direkt beschreibbar ist — eine Grenze nur in der Route ist umgehbar.
- **„Nur einfügen“-Tabellen auf unbegrenztes Wachstum prüfen**: Wer darf einfügen, wie schnell, und gibt es irgendeinen Rückweg?
- **Prompt Injection über Felder, die erst später zum Kanal werden:** Bei jedem neuen Ausgang (Mail, Webhook, Export) prüfen, welche Felder ihn steuern und ob sie aus LLM-Extraktion stammen.
- **GET mit Schreibwirkung** bei Cookie-Auth mit `SameSite=Lax` als eigenen Prüfpunkt.
