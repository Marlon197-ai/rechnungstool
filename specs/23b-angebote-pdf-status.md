# 23 B — Angebote: PDF und Statusablauf

**Status:** ✅ (20.11.2026)

## Ziel
Ein Angebotsentwurf wird per „Versenden“ festgeschrieben: Er bekommt seine Nummer `AN-JJJJ-NNNN`, ein PDF wird erzeugt und abgelegt, der Inhalt ist danach eingefroren. Der Nutzer hält die Antwort des Kunden als „Angenommen“ oder „Abgelehnt“ fest, legt bei Änderungswunsch eine neue Version an und sieht Status und Bezug in Liste und Rechnungsdetail.

## Abhängigkeiten
- 23 A (Modell, Übernahme-Trigger, UI) — PR #40, gemergt 20.11.2026.
- 06/13 (PDF-Builder `src/lib/invoice/generate/pdf/build.ts`, PDF/A-3b ohne Anhang), 07 (Artefakt-Bucket, `src/lib/invoice/archive.ts`), 14 (PII-Inventar, Löschlauf).

## Entscheidungen (Nachtrag guidelines 035, P. 7–12)
7. **„Versenden“ heißt Festschreiben, nicht Mailen.** Die App verschickt nichts (Spec 24 bringt den Mail-Entwurf). Die RPC `issue_quote` vergibt die Nummer atomar (gleicher Zähler wie 23 A), setzt `sent` und `sent_at`. Ein schon nummeriertes Angebot (Rückfall aus 23 A) behält seine Nummer.
8. **PDF wird einmal erzeugt und abgelegt**, nicht bei jedem Abruf neu: Der Builder kann sich ändern, das beim Kunden liegende Blatt nicht. Pfad `<org>/quotes/<quote_id>/angebot.pdf` im vorhandenen Bucket. `pdf_path` setzt `issue_quote`; `pdf_sha256` setzt `confirm_quote_pdf` einmalig, nach einem reservierten Upload (`reserve_quote_pdf_upload`, Muster Review B4). Reihenfolge: Nummer → Rendern → Reservieren → Upload → Bestätigen. Scheitert Upload oder Rendern, bleibt das Angebot `sent` ohne PDF; die Detailseite bietet „PDF erzeugen“ (idempotent, rendert aus den eingefrorenen Daten).
9. **Ein Builder, zwei Belegarten.** `generateInvoicePdf` bleibt unverändert in seiner Signatur; Kopf, Metadaten und Fußzeile werden über eine Belegart (`invoice` | `quote`) gesteuert. Das Angebot ist PDF/A-3b ohne Anhang, ohne XML, ohne KoSIT-Gate — veraPDF prüft es trotzdem. Kernprinzip 1 bleibt: In die **XML**-Erzeugung geht nur `InvoiceDraft`; das Angebots-PDF bekommt eine eigene schmale Eingabe `QuotePdfInput`.
10. **Statusablauf:**
    `draft → sent` (Versenden) · `sent → accepted | declined` · `accepted ↔ declined` (Kunde ändert seine Meinung, Fehlklick) · `draft | sent | accepted → invoiced` (Übernahme-Trigger) · Rückfall aus `invoiced`: nach `accepted`, wenn je versendet (`sent_at` gesetzt), sonst nach `draft`.
    Aus `declined` gibt es keine Rechnung — erst zurück auf `accepted`. Alle Übergänge nur per RPC mit Sitzungsmarke `quote.transition`; der Unveränderbarkeits-Trigger aus 23 A bleibt die einzige Sperre.
11. **Neue Version** = Kopie als nummernloser Entwurf mit `supersedes_quote_id`; erlaubt aus `sent`, `accepted`, `declined`. Das alte Angebot bleibt unverändert (es liegt beim Kunden), die Detailseite zeigt „Ersetzt durch …“ bzw. „Ersetzt …“. Kein eigener Status `superseded` — die Kette ergibt sich aus dem Verweis.

## Nutzerentscheidungen (20.11.2026)
- **A — Übernahme direkt aus `draft`** bleibt erlaubt (wie 23 A).
- **B — Löschlauf (Spec 14):** löscht keine Angebote, auch keine Entwürfe. Schritt B3a entfällt; Angebote bleiben samt Positionen und PDF. Löschen eines nummernlosen Entwurfs durch den Nutzer in der UI bleibt wie in 23 A.
- **C — `accepted ↔ declined`** ist umkehrbar.

## Out of Scope
Mailversand/Mail-Entwurf (Spec 24), Online-Annahme durch den Kunden, automatischer Ablauf bei überschrittenem „Gültig bis“ (nur Anzeige „abgelaufen“), Teil-/Abschlagsrechnungen, Kundenstamm, BT-12.

## Akzeptanzkriterien
- [x] „Versenden“ auf einem Entwurf vergibt die Nummer, setzt `sent`, erzeugt das PDF und legt es ab; danach sind Inhalt und Positionen auf DB-Ebene unveränderbar (SQL-Test).
- [x] Nummern bleiben je Mandant und Jahr lückenlos, auch wenn Versenden und Übernahme gleichzeitig laufen (SQL-Test).
- [x] Doppelklick auf „Versenden“ vergibt keine zweite Nummer und legt kein zweites PDF ab.
- [x] Das PDF trägt Titel „ANGEBOT“, Angebotsnummer, Angebotsdatum, Gültig bis, Einleitungstext, Positionen und Summen identisch zum Angebot (Decimal-Vergleich); kein eingebettetes XML; veraPDF PDF/A-3b grün.
- [x] Fehlt das PDF (Upload gescheitert), zeigt die Detailseite „PDF erzeugen“; der zweite Lauf erzeugt ein byte-identisches PDF.
- [x] „Angenommen“/„Abgelehnt“ nur aus `sent` bzw. untereinander; jeder andere Übergang wird von der DB abgewiesen.
- [x] „Rechnung erstellen“ aus `sent` und `accepted` und `draft`; aus `declined` nicht. Nummer bleibt die beim Versenden vergebene.
- [x] Löschen des Rechnungsentwurfs bzw. Storno setzt ein versendetes Angebot auf `accepted`, ein nie versendetes auf `draft`.
- [x] „Neue Version“ legt einen Entwurf mit denselben Positionen und `supersedes_quote_id` an; beide Seiten zeigen den Bezug.
- [x] Liste: Status-Chips und Filter (Alle, Entwurf, Versendet, Angenommen, Abgelehnt, Abgerechnet), „abgelaufen“-Hinweis bei `sent` nach `valid_until`.
- [x] Rechnungsdetail zeigt bei `quote_id` einen Link aufs Angebot.
- [x] PDF-Download nur für den eigenen Mandanten (Route prüft Mitgliedschaft; fremder Mandant → 404); `anon` hat keine Rechte.
- [x] Der Löschlauf (Spec 14) löscht kein Angebot, auch keinen Entwurf (SQL-Test); PII-Inventar führt die neuen Spalten; keine PII/Beträge in Logs.

## Tasks
1. Nachtrag guidelines 035 (P. 7–12), Entscheidungen A–C eintragen.
2. Migration `20261120120000_spec23b_quote_status.sql`: Spalten `sent_at`, `decided_at`, `pdf_path`, `pdf_sha256`; RPCs `issue_quote`, `set_quote_decision`, `reserve_quote_pdf_upload`, `confirm_quote_pdf`, Storage-Policy `quote_pdf_insert`; „Neue Version“ ohne RPC über das Formular mit `supersedes_quote_id`; `link_quote_on_invoice_insert` lässt `sent`/`accepted` zu; `release_quote_from_invoice` fällt nach `sent_at` auf `accepted` oder `draft`; Löschlauf: Schritt B3a entfernen (Entscheidung B); PII-Inventar um die neuen Spalten.
3. SQL-Test 26: Übergänge (erlaubt/verboten), Einfrieren ab `sent`, Nummern unter Gleichzeitigkeit Versenden/Übernahme, Rückfall, PDF-Prüfsumme nur einmal und nur mit Reservierung, Storage-Policy, Löschlauf lässt Angebote stehen, fremder Mandant. In CI-Job `db` aufnehmen.
4. Types neu erzeugen.
5. PDF: Belegart im Builder (Kopf, Metadaten, Fußzeile, kein Zahlungsblock), `QuotePdfInput` + Mapping aus der Angebotszeile — testgetrieben, Byte-Stabilität per Test.
6. Server Actions `issueQuote`, `setQuoteDecision`, `regenerateQuotePdf`, `duplicateQuote`; Route `GET /api/quotes/[id]/pdf` (Muster `api/invoices/[id]/download`).
7. UI: Aktionen auf `/angebote/[id]` je Status, Status-Chips + Filter in `/angebote`, Rückverweis auf `/rechnungen/[id]`.
8. E2E `scripts/e2e-quote-b.ts`: anlegen → versenden (Doppelklick) → PDF prüfen (veraPDF) → ablehnen → annehmen → Rechnung → finalisieren (KoSIT) → Storno → Rückfall `accepted` → neue Version; fremder Mandant.

## Validation
- `npm run typecheck`, `npm run lint`, `npm test`, `npm run build` grün; SQL-Tests lokal und im CI-Job `db`.
- E2E gegen lokalen Stack; veraPDF- und KoSIT-Ausgabe im Debrief.
- Visual Loop (Playwright gegen `next start`, siehe 23 A Debrief): Liste mit allen Chips und Filter, Detail je Status, PDF-Ansicht, Light + Dark, Hover/Focus, Fehlerzustand „PDF fehlt“.

## Relevante Rules/Skills
`rules/invoicing.md`, `rules/code-conventions.md`, `rules/design-system.md`, `rules/security.md`, `rules/verification.md`.

## Debrief
- **Verifiziert:** SQL-Test 26 (10 Abschnitte) und alle 38 SQL-Tests lokal grün; Test 25 an Entscheidung B angepasst. `tsc`, `eslint`, 677 Unit-Tests, `npm run build` grün; `check-pii-inventar` deckungsgleich. `scripts/e2e-quote-b.ts` komplett grün (veraPDF fürs Angebots-PDF, KoSIT XRechnung + ZUGFeRD und veraPDF für die Rechnung, Storno → Rückfall `accepted`, fremder Mandant 404); `e2e-quote-a.ts` als Regression grün. Rechnungs-PDFs vor/nach dem Builder-Umbau byte-gleich (5 Varianten inkl. Storno und mehrseitig).
- **Visual Loop** (Playwright gegen `next start`, Light + Dark): Liste mit Chips, Filter und leerem Filterzustand, Fokus; über die echten Server Actions: neue Version anlegen, Versenden (Fehlerpfad „unvollständig“ und Erfolg mit AN-2026-0006), Ablehnen, „PDF fehlt → PDF erzeugen“. Angebotsblatt als Bild geprüft.
- **Befunde im Loop, behoben:** aktiver Entscheidungsknopf war optisch nicht erkennbar (jetzt Haken + Rahmen); „Ersetzt durch Entwurf (Entwurf)“ doppelt; veralteter Formularhinweis zur Nummernvergabe; Zeilenumbrüche der Einleitung gingen im PDF verloren.
- **Abweichung von der Spec:** Statt `attach_quote_pdf` zwei RPCs `reserve_quote_pdf_upload` + `confirm_quote_pdf` mit eigener Storage-Policy nach dem Muster Review B4 — sonst hätte jedes Mitglied den Ablagepfad vorbelegen können. „Neue Version“ braucht keine RPC (Formular mit `supersedes_quote_id`).
- **Bekannte Grenzen:** Der Absender im Angebots-PDF kommt aus dem Profil zum Zeitpunkt des Erzeugens (kein Snapshot in `quotes`); nach dem ersten Ablegen gilt das Blatt. Server Actions `issueQuote`/`setQuoteDecision`/`regenerateQuotePdf` sind nur über den Visual Loop und E2E-Bausteine geprüft, nicht über einen automatisierten Action-Test. „Abgelaufen“-Hinweis nur per Unit-Test, nicht im Loop gesehen. Gehostete Instanz hat weder 23 A noch 23 B.
