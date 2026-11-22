# 24 — Versand als Mail-Entwurf

**Status:** 🚧 (gebaut und verifiziert 20.11.2026 — offen: Prüfung der `.eml` in Outlook durch den Nutzer)

## Ziel
Aus einer festgeschriebenen Rechnung oder einem versendeten Angebot entsteht per Klick ein fertiger Mail-Entwurf im eigenen Mailprogramm: Empfänger, Betreff und Text vorbefüllt, der Beleg aus dem Archiv angehängt. Abgeschickt wird im Mailprogramm, nicht von der App. Wann ein Entwurf erzeugt und wann der Versand bestätigt wurde, steht am Beleg.

## Abhängigkeiten
- 07/09 (Archiv, `src/lib/invoice/archive.ts`, Download-Route), 13 (`pdf_only` ohne XML), 23 B (Angebots-PDF, `pdf_sha256`) — PR #41; dieser Branch ist darauf gestapelt, bis #41 gemergt ist.
- Kundeninstallation (Nutzerentscheidung 17.11.2026): Die App läuft beim Kunden; ein Versanddienst wäre ein fremder Datenabfluss, Mailprogramm und Postfach hat der Kunde ohnehin.

## Recherche (20.11.2026)
`X-Unsent: 1` ist kein Standard, sondern eine Outlook-Konvention:
- **Outlook klassisch:** öffnet die Datei als bearbeitbaren Entwurf.
- **Neues Outlook:** zeitweise nur mit gültiger `Message-ID`; laut Microsoft ab Version 1.2026.105.100 behoben.
- **Thunderbird:** nur mit dem Add-on „X-Unsent support“.
- **Apple Mail:** ignoriert den Header; als Abhilfe genannt wird `X-Uniform-Type-Identifier: com.apple.mail-draft` (Quelle über neun Jahre alt).

Folge: Die `.eml` trägt alle drei Kennzeichen (`X-Unsent`, `Message-ID`, Apple-Kennung), und `mailto:` bleibt ein vollwertiger zweiter Weg. Was in welchem Programm wirklich geht, wird vor dem Abschluss an echten Programmen geprüft (Validation).

## Entscheidungen (guidelines 036)
1. **Die App versendet nichts.** Kein SMTP, kein Versanddienst, keine Zugangsdaten zu Postfächern.
2. **Zwei Wege, Auswahl im Dialog, Vorgabe je Mandant:**
   - **Mail-Entwurf (.eml):** RFC-5322-Datei, `multipart/mixed`, Text `text/plain; charset=utf-8`, Anhang Base64; Header wie oben. Doppelklick öffnet den Entwurf.
   - **E-Mail-Programm (mailto):** öffnet das Standardprogramm mit Empfänger, Betreff und Text, lädt den Beleg parallel herunter; der Nutzer hängt ihn selbst an. Für Webmail der einzige Weg.
3. **Anhang nur aus dem Archiv**, nie neu erzeugt: Was rausgeht, ist byte-gleich das, was festgeschrieben wurde. Rechnung: ZUGFeRD-PDF oder XRechnung-XML (Auswahl wie beim Download; bei `pdf_only` nur das PDF). Angebot: das abgelegte PDF, nur wenn `pdf_sha256` gesetzt ist.
4. **Empfänger aus dem Beleg** (`buyer_email` der unveränderbaren Zeile). Fehlt sie, bleibt „An“ leer — der Entwurf entsteht trotzdem.
5. **Vorlagen je Mandant** für Rechnung und Angebot (Betreff + Text) unter `/stammdaten/versand`. Platzhalter werden deterministisch ersetzt: `{nummer}`, `{datum}`, `{betrag}` (brutto), `{empfaenger}`, `{firma}`, beim Angebot zusätzlich `{gueltig_bis}`. Unbekannte Platzhalter weist das Speichern ab. Keine Fälligkeit — das Rechnungsmodell kennt kein BT-9. Ohne eigene Vorlage gilt ein mitgelieferter Standardtext.
6. **Protokoll** in eigener Tabelle `document_dispatch_log` (nur Einfügen, nie Ändern): `draft_created` schreibt die Route automatisch, `sent_confirmed` setzt der Nutzer per Knopf „Als versendet markieren“. Eigene Tabelle, weil Rechnungen nach dem Festschreiben unveränderbar sind. Beim Angebot ändert die Bestätigung **nichts** am Status — `sent` setzt seit 23 B das Festschreiben (Abweichung vom Plan, der hier noch `sent` setzen wollte).
7. **Header-Sicherheit:** Betreff, Empfänger und Dateiname entstehen aus Nutzer- und Belegdaten. Zeilenumbrüche werden vor dem Kodieren entfernt (keine Header-Injection), Nicht-ASCII als RFC-2047-Encoded-Word bzw. RFC-2231-Dateiname, Empfänger nur, wenn er eine gültige Adresse ist.
8. **Logs:** nur IDs und Ereignisart, nie Empfänger, Betreff oder Beträge (Kernprinzip 5).

## Nutzerentscheidungen (20.11.2026)
- **A — Mailprogramm Outlook, Vorgabe `mailto`.** Neue Mandanten starten mit dem Weg „E-Mail-Programm“; die `.eml` bleibt im Dialog wählbar und wird an Outlook geprüft.
- **B — Rechnungsliste zeigt „versendet“** als dezentes Symbol; Details auf der Detailseite.
- **C — Stornorechnung (Gegenbeleg) ja**, stornierte Originalrechnung nein.

## Out of Scope
Senden durch die App (SMTP, Versanddienst, Peppol), Zustell- oder Lesebestätigung, HTML-Mails, mehrere Empfänger/CC aus der App, Sammelversand mehrerer Belege, Fälligkeit/Zahlungsziel.

## Akzeptanzkriterien
- [x] Rechnungsdetail (festgeschrieben, Stornobeleg) und Angebotsdetail (mit PDF) bieten „Per E-Mail senden“; Entwürfe, stornierte Originale und Angebote ohne PDF nicht.
- [x] Der Dialog zeigt Empfänger, Betreff und Text (aus der Vorlage, Platzhalter ersetzt), Format-Wahl bei Rechnungen und die zwei Wege; Vorgabe nach Mandanten-Einstellung.
- [ ] `.eml`: öffnet in mindestens einem echten Mailprogramm als bearbeitbarer Entwurf mit Anhang; Umlaute in Betreff, Text und Dateiname korrekt.
- [x] Anhang byte-identisch zum Archiv (SHA-256-Vergleich im Unit- und E2E-Test).
- [x] `mailto`: öffnet das Standardprogramm mit Empfänger, Betreff, Text; der Beleg wird parallel heruntergeladen.
- [x] Route verweigert Entwürfe, stornierte Originale, Angebote ohne PDF und fremde Mandanten (404); `anon` hat keine Rechte.
- [x] Zeilenumbrüche in Vorlage, Empfängername oder Firmenname landen nie in einem Header (Unit-Test mit `\r\n`-Eingaben).
- [x] Vorlagen lassen sich unter `/stammdaten/versand` speichern; unbekannter Platzhalter → Feldfehler; leere Vorlage → Standardtext.
- [x] Protokoll: jeder erzeugte Entwurf und jede Bestätigung erscheint am Beleg (Zeit, Weg, Format); fremder Mandant sieht nichts; Zeilen sind unveränderbar (SQL-Test).
- [x] Keine Empfänger, Betreffs oder Beträge in Logs.

## Tasks
1. guidelines 036, Zeile 24 in `implementierungsplan.md`.
2. Migration: `mail_settings` (organization_id, invoice_subject, invoice_body, quote_subject, quote_body, default_way `eml|mailto`), `document_dispatch_log` (organization_id, invoice_id | quote_id, event, way, format, created_by, created_at) mit RLS über `is_member`, Grants nach M2, Insert-only-Trigger; PII-Inventar. SQL-Test 27.
3. `src/lib/mail/eml.ts` (reine Funktion, keine neue Abhängigkeit): Header-Kodierung, MIME, Base64-Zeilen; `src/lib/mail/template.ts`: Platzhalter prüfen und ersetzen. Testgetrieben.
4. Routen `GET /api/invoices/[id]/mail-draft?format=…` und `GET /api/quotes/[id]/mail-draft` (Muster `download`): Zugriff, Anhang aus dem Archiv, Protokoll `draft_created`, Antwort `message/rfc822` als Download. Server Action für `mailto`-Protokoll und „Als versendet markieren“.
5. UI: Dialog „Per E-Mail senden“ auf Rechnungs- und Angebotsdetail, Versandprotokoll am Beleg, Hinweis in der Rechnungsliste (B), `/stammdaten/versand`.
6. E2E `scripts/e2e-mail-draft.ts`: `.eml` parsen, Anhang-SHA gegen Archiv, Header ohne Injektion, Protokoll, fremder Mandant.

## Validation
- `npm run typecheck`, `npm run lint`, `npm test`, `npm run build`; SQL-Test 27 lokal und in der CI.
- E2E gegen den lokalen Stack.
- **Outlook (Entscheidung A):** erzeugte `.eml` in Outlook öffnen (durch den Nutzer — der Agent hat keinen Zugriff aufs Postfach), Entwurf mit Anhang prüfen, Ergebnis im Debrief; `mailto` mit dem Standardprogramm.
- Visual Loop (Playwright gegen `next start`, Light + Dark): Dialog, Protokoll, Vorlagen-Seite inkl. Feldfehler.

## Relevante Rules/Skills
`rules/security.md` (Header-Injection, Logs), `rules/invoicing.md` (Archiv, Unveränderbarkeit), `rules/code-conventions.md`, `rules/design-system.md`, `rules/verification.md`.

## Debrief
- **Verifiziert:** SQL-Test 27 und alle 39 SQL-Tests lokal grün (Test 27 in der CI). `tsc`, `eslint`, 692 Unit-Tests (15 neu für `.eml`, Vorlagen, `mailto`), `npm run build` grün; `check-pii-inventar` deckungsgleich. `scripts/e2e-mail-draft.ts` komplett grün und wiederholbar: Anhänge byte-identisch zum Archiv (PDF, XML, Angebots-PDF), Entwurfskennzeichen, Vorlage mit Platzhaltern, mehrzeiliger Betreff von der DB abgewiesen, Storno-Original 404 / Stornobeleg 200, Hinweis „versendet“ in der Liste, fremder Mandant 404.
- **Visual Loop** (Playwright gegen `next start`, Light + Dark): Dialog mit Vorschau, Format- und Wegwahl; `mailto` über die echte Server Action (Protokoll erscheint); Versandprotokoll am Beleg; Vorlagen-Seite mit Feldfehler.
- **Abweichungen:** Das Protokoll zeigt keine Person — `created_by` ist eine pseudonyme Nutzerkennung, die PostgREST nicht in einen Namen auflösen kann; bei Ein-Personen-Mandanten ohne Aussage. Der Löschlauf entfernt jetzt die Vorlagen (Schritt B4a, Klasse „hart löschen“); Angebote und Protokoll bleiben.
- **Offen:** `.eml` in Outlook öffnen (Validation, Entscheidung A). Die App kann das nicht selbst prüfen; Testdateien erzeugt `e2e-mail-draft.ts` mit `E2E_EML_OUT=<ordner>`.
- **Bekannte Grenze:** `mailto` kann keinen Anhang tragen; der Text wird bei über 1.900 Zeichen gekürzt und das im Dialog gemeldet.
