# Folgeprüfung Reservierungsmuster — Rechnungs-Artefakte und DATEV-Export, 22.11.2026

- **Anlass:** Befund N2 aus dem Review von Spec 23 (`security-review-2026-11-22.md`); Prüfung vom Betreiber am 22.11. freigegeben.
- **Stand:** `main` @ `4df29a1` (Artefakte: Review B4, `src/lib/invoice/archive.ts`, `finalize.ts`; DATEV: `src/lib/incoming/datev/run.ts`), live gegen den lokalen Stack, alle Proben mit `ROLLBACK`.
- **Ergebnis:** 1 mittel (A-M1), DATEV ohne Befund.

## Befund

| # | Schwere | Datei:Zeile | Befund | Warum ausnutzbar | Empfohlener Fix |
|---|---|---|---|---|---|
| A-M1 | Mittel (Rennfenster *zu verifizieren*) | `src/lib/invoice/archive.ts:187-271` (`archiveArtifacts`), `:139-162` (`missingArtifacts`); `src/app/api/invoices/[id]/download/route.ts`; Spec 24 `src/lib/mail/response.ts:17`; DB `private.is_artifact_path` | **Ein untergeschobenes Rechnungs-Artefakt wird zur offiziellen Rechnung.** `finalize_invoice` schreibt die Rechnung zuerst fest, danach reserviert der Server je Artefakt (Gate) und lädt mit dem **JWT des Nutzers** hoch. Live belegt: Ohne Reservierung blockt die Policy; **mit Reservierung darf das Mitglied mit eigenem JWT eine eigene Datei als `zugferd.pdf` einer festgeschriebenen Rechnung ablegen.** Danach: (1) der Server erkennt die Abweichung nur, wenn er selbst zu spät kommt (`ArtifactMismatchError`, Ergebnis „incomplete“) — die Fälschung bleibt für immer (kein UPDATE/DELETE); (2) **am Beleg gibt es keine gespeicherte Prüfsumme**; (3) Download-Route und (mit Spec 24) Mail-Anhang liefern das Objekt **ungeprüft** aus; (4) der Reparaturweg (`missingArtifacts`) prüft **nur die Existenz** — eine Fälschung, die nach einem gescheiterten Server-Upload im 10-min-Fenster abgelegt wurde, gilt danach still als vollständiges Archiv. | Ein Mitglied, das festschreiben darf, muss das Fenster zwischen Reservierung und Server-Upload treffen (normal Millisekunden; nach einem gescheiterten Upload 10 Minuten). Schaden: Das an den Kunden gehende PDF weicht von der Datenbank ab — z. B. andere IBAN → **Zahlungsumleitung**; GoBD-Archiv verfälscht, dauerhaft und ohne Meldung. Insider + Rennen → Mittel; bei breitem Fenster eher Hoch. | (1) **Prüfsumme am Beleg festschreiben** wie beim Angebot (`confirm_invoice_artifact`, gated, einmalig, `artifact_pdf_sha256`/`artifact_xml_sha256`); (2) **Download und Mail-Anhang nur nach Hash-Vergleich** ausliefern; (3) `missingArtifacts` → `verifyArtifacts`: Existenz **und** Hash; (4) Rückweg wie N2: DELETE-Policy für unbestätigte Artefakte der reservierenden Person im Fenster, Server räumt und lädt neu. Bestandsdaten: einmaliger Abgleich aller Artefakte gegen die deterministische Neuerzeugung. |

## Belegtabelle (live, 22.11.2026)

| Probe | Ergebnis |
|---|---|
| P1: Mitglied legt `zugferd.pdf` einer festgeschriebenen Rechnung ohne Reservierung ab | abgewiesen (RLS) |
| P2: dasselbe mit Reservierung (wie der Server per Gate) | **angenommen** (`INSERT 0 1`) |
| Spalte mit Prüfsumme an `invoices` | keine |
| Download-Route | signiert den Pfad ohne Vergleich |
| `missingArtifacts` | `storage.list` → nur Dateinamen |

**Zu verifizieren:** die tatsächliche Breite des Rennfensters im normalen Festschreiben (zwei Sitzungen, Schleife mit Uploads während des Klicks). Angebotene Auflösung: Probe-Skript mit Zeitmessung gegen `next start`.

## DATEV-Export — ohne Befund

| Prüfpunkt | Ergebnis |
|---|---|
| Pfad vorhersagbar? | nein — `exportId` erzeugt der Server zufällig; Mitglieder können `datev_export_uploads` zwar lesen, das Fenster bis zum Upload sind aber Millisekunden |
| Folge einer Fälschung | Server-Upload scheitert → `abandonPackage`, „Es wurde nichts exportiert“; kein `datev_exports`-Datensatz zeigt auf die Datei; Prüfsumme des Pakets wird gespeichert (`p_zip_sha256`) |
| Rückweg | DELETE-Policy für verwaiste Pakete (`is_deletable_datev_export`) |

Hinweis: Lesbarkeit von `datev_export_uploads` für Mitglieder ist nicht nötig — enger schneiden wie bei den beiden anderen Reservierungstabellen (dort kein SELECT).
