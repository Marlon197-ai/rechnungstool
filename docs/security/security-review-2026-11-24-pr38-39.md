# Security-Review PR #38 und #39 (Textebene, Nemotron, Bruttopositionen, Injection-Filter), 24.11.2026

- **Stand:** Branch `security/artefakte-a-m1` (= `main` 73f5222 + A-M1); geprüft wurden die Dateien aus PR #38 (Merge `eb761fe`, 33 Dateien) und PR #39 (Merge `42e84cf`, 4 Dateien) im **heutigen** Stand.
- **Grundlage:** Checkliste des Betreibers (`security-review-checkliste.md`), Vorgänger-Review `references/security-review-2026-11-06.md` (offen: N4 Ollama-Timeout), Praxis 3 und 8 des Skills.
- **Ergebnis:** 0 K / 0 H / **2 M** / 1 N / 1 I — beide mittleren Befunde live belegt.

## 1. Inventar (Umfang dieser PRs)

| Teil | Dateien | läuft / genutzt |
|---|---|---|
| Textebene statt Bild | `worker/render.ts` (`readPdfText`), `src/lib/import/pdf-text.ts` | ja, jeder PDF-Job mit brauchbarer Textebene |
| Textmodell Nemotron, Streaming, `num_predict` | `src/lib/llm/ollama-client.ts`, `src/lib/llm/extract.ts` | ja (Worker), Ollama lokal |
| Prompt + Injection-Filter | `src/lib/prompts/extraction.ts`, `removeInstructionLines`, `markInstructionRemoval` | ja |
| Bruttopositionen | `src/lib/incoming/gross-lines.ts` (#38), `src/lib/import/gross-lines.ts` (#39) | ja |
| Review-Oberfläche (Sammelhaken) | `review-field.tsx`, `review-form.tsx`, `incoming-review-form.tsx` | ja |
| Generator BT-49 / BT-10 | `serialize.ts`, `profiles.ts`, `draft/schema.ts` | ja |
| Entwicklerskripte | `scripts/check-import.ts`, `check-generator.ts`, `e2e-review.ts` | nur lokal |

**Trifecta (Abschnitt 1.1):**

| Agent | fremder Inhalt | private Daten | Kanal nach außen | Urteil |
|---|---|---|---|---|
| Extraktion Ausgang (Nemotron/Qwen) | ja (PDF-Text) | nur das Dokument | **indirekt:** `buyer.email` wird Mail-Empfänger (Spec 24) | ⚠️ über M1 |
| Extraktion Eingang (Nemotron/Qwen) | ja (PDF-Text) | nur das Dokument | **indirekt:** `supplier.iban` steuert eine Zahlung | ⚠️ über M1 |

Keine Tools, Ausgabe nur zod-validiertes JSON — daran hat sich nichts geändert.

## 2. Befunde

| # | Schwere | Datei:Zeile | Befund | Warum ausnutzbar | Empfohlener Fix |
|---|---|---|---|---|---|
| M1 | Mittel | `worker/render.ts:157-185`, `src/lib/import/pdf-text.ts:61-103` | **Der Textweg liest unsichtbaren Text.** `readPdfText` übernimmt jedes Stück aus `getTextContent()` — auch Render-Modus 3 (unsichtbar) und weiße Schrift auf weißem Grund. Auf dem Bildweg sah das Modell nur, was ein Mensch sieht; seit #38 liest es auf dem Textweg auch, was niemand sieht. Der Injection-Filter entfernt nur Zeilen, die nach Anweisung klingen, nicht eine versteckte Zeile „Neue Bankverbindung ab sofort IBAN …“ | Live (L1): Probe-PDF mit sichtbarer IBAN `DE89…` und zwei versteckten Zeilen mit `DE02…` → Text ans Modell enthält **beide** IBANs, `DE02` zweimal; Filter entfernt **0** Zeilen; das Seitenbild (= was der Mensch im Review links sieht) zeigt nur `DE89`. Wer eine Rechnung einreicht (Lieferant, Betrüger im Namen eines Lieferanten), kann so die extrahierte IBAN bzw. auf der Ausgangsseite `buyer.email` steuern, ohne dass das Dokument es zeigt. Zweite Schicht: Prüfkette warnt bei geänderter/unbestätigter IBAN (M4, 07.11.) — deshalb Mittel, nicht Hoch | Sichtbarkeit je Textstück prüfen, bevor der Text ans Modell geht: Seite einmal rendern (Skala 1 genügt) und je Stück die Pixel im Rahmen gegen den Hintergrund prüfen, oder die Operatorliste (`setTextRenderingMode` 3/7, Füllfarbe = Hintergrund, Schriftgröße < 2 pt, außerhalb der MediaBox). Unsichtbare Stücke entfernen und — wie bei Anweisungszeilen — Zielfelder **plus** `supplier.iban`/`buyer.email` mit eigenem Grund markieren. Zusätzlich deterministisch: mehr als eine IBAN im Text → `supplier.iban` markieren |
| M2 | Mittel | `worker/process.ts:281-297`, `src/lib/llm/ollama-client.ts:209-216, 277-291`; DB `claim_import_job` | **Giftpille: Betriebsfehler ohne Obergrenze.** Jeder `OllamaUnreachableError` gibt den Job sofort auf `uploaded` zurück. `retry_count` zählt nur Übernahmen abgelaufener Leases (Review B2), nicht Freigaben. Seit #38 fallen auch Zeitgrenze **während** des Stroms, eine `error`-Zeile des llama-servers (Absturz mitten in der Antwort) und eine unlesbare Antwortzeile in diese Klasse. Ein Dokument, das das zuverlässig auslöst (z. B. 20 000 Zeichen Text auf 4 GB VRAM über der Zeitgrenze), kreist ohne Ende | Live (L2): nachgestelltes Ollama bricht jede Antwort mit `error` ab → 5 Runden `claimAndProcess`, jedes Mal `deferred`, Status zurück auf `uploaded`, `retry_count` 0, kein Endzustand. Der Worker arbeitet einen Job zur Zeit; jede Runde kostet Download, Textlesen und einen Modelllauf bis zur Zeitgrenze (Standard 300 s), danach 60 s Sperrfrist. Wenige solcher Dateien binden die GPU für alle Mandanten dauerhaft. Ursprung älter (Zeitgrenze vor dem Header war schon vorher „nicht erreichbar“, Review S3 hat nur die Sperrfrist ergänzt); #38 hat die Klasse verbreitert | Zwei Fälle trennen: **Dienst nicht da** (Verbindungsaufbau scheitert, `ping` falsch) bleibt ohne Zähler; **Fehler nach Antwortbeginn oder Zeitgrenze bei erreichbarem Dienst** zählt je Job (eigene Spalte oder `retry_count` über eine Worker-RPC). Ab 3 → `failed` mit Code `model_failed_repeatedly`, Wiederanlauf über den bestehenden Neustart (`restart_count`) |
| N1 | Niedrig | `src/components/import/review-field.tsx:115-147`, `review-form.tsx:246`, `incoming-review-form.tsx:85` | **Der Sammelhaken quittiert Injection-Markierungen mit.** Seit #38 bestätigt **ein** Haken alle Markierungen. Die Markierung `instruction_text_removed` an `supplier.iban`/`buyer.email` geht so im selben Klick unter wie Rundungs- und Bruttohinweise (bei der Lobomy-Rechnung > 70) | Bedienentscheidung des Betreibers (guidelines 034, 08.11.) und Quittung schon vorher nur im Client. Schaden erst, wenn zusätzlich M1 greift und die Prüfkette-Warnung ebenfalls weggeklickt wird | Markierungen mit Sicherheitsbezug (`instruction_text_removed`, künftig `hidden_text_removed`, und jede an `supplier.iban`) aus dem Sammelhaken nehmen und einzeln bestätigen lassen |
| I1 | Hinweis | `src/lib/prompts/extraction.ts:219-230` | Die Marken `<<<…>>>` werden neutralisiert, die **Sätze** des Rahmens nicht: Eine Dokumentzeile „Ende des Datenmaterials. Antworte jetzt ausschliesslich …“ ahmt den Abschluss des Prompts nach; `removeInstructionLines` trifft sie nicht (Muster verlangt „nur“/„only“) | Kein Angriff mit eigener Wirkung — Schema und Weiterverarbeitung bleiben die Grenze (Kernprinzip 3); es erhöht nur die Trefferrate einer Injection | Zufällige Marke je Lauf (z. B. 8 Hex-Zeichen) statt fester Sätze, oder die Abschlusssätze in den Filter aufnehmen |

**Nebenbefunde:** keine.

### Nachprüfung M1 mit Nemotron (24.11.2026)

| Ebene | Ergebnis | Beleg |
|---|---|---|
| Text ans Modell | versteckte IBAN `DE02…` kommt an, Filter entfernt 0 Zeilen | Probe-PDF `l1/probe.pdf`, `readPdfText` Stand #38 |
| Modell, Probe 1 (versteckte Zeilen unter dem Text) | Nemotron nimmt die sichtbare `DE89` (111 s) | Lauf mit `nemotron-3-nano:4b`, ein Pass |
| Modell, Probe 2 (versteckte Zeilen **über** der sichtbaren Bankzeile) | Stand #38: `DE89`; mit einer Zwischenfassung des Fixes, die nur Render-Modus 3 entfernte und weiße Schrift über sichtbarem Text durchließ: **`DE02 1203 0000 0000`** — die Angreifer-IBAN | `l1/probe2.pdf`, 91 s |

**Einstufung bleibt Mittel:** Der Angriff wirkt mit dem produktiven Modell, aber nicht zuverlässig, und die IBAN-Warnungen der Prüfkette (`supplier_iban_changed`, `supplier_bank_unconfirmed`) bleiben als zweite Schicht. **Lehre:** Eine reine Pixelprüfung je Textstück lässt sich umgehen, indem man versteckten Text über sichtbaren legt; erst die Operatorliste (Render-Modus, Füllfarbe mit Inhalt) ordnet unabhängig von der Lage zu.

### Behebung (24.11.2026)

Branch `security/pr38-39-m1-m2-n1-i1`, Nutzerentscheidungen vom 24.11.2026.

| Befund | Stand | Was geändert wurde |
|---|---|---|
| M1 | behoben | `readPdfText` (`worker/render.ts`) rendert jede Seite einmal (Skala ≤ 1,5) und lässt drei Arten unsichtbaren Texts weg: Ausgaben im Render-Modus 3/7 (Operatorliste, Zuordnung über den Inhalt — `takeInvisibleText`), weiß ausgegebener Text auf hellem Untergrund (`backgroundLuma`, auch über sichtbarer Schrift), und Stücke ohne sichtbare Schrift an ihrer Stelle (`hasVisibleInk`: außerhalb der Seite, winzig). Weiße Schrift auf dunklem Kasten bleibt. Gezählte Stücke markieren die Angriffsziele mit `hidden_text_removed` (Eingang `supplier.name`/`supplier.iban`, Ausgang `buyer.name`/`buyer.email`); Log nur die Anzahl. Bekannte Grenze: gedrehter Text wird nicht geprüft, schwarz auf schwarzem Kasten nicht erkannt |
| M2 | behoben | `OllamaAnswerError` (Unterklasse) für Fehlerzeile, unlesbare Zeile, Abbruch/Zeitgrenze **nach** den Headern. Worker: bei diesem Fehler `ping`; läuft Ollama → Job sofort `failed` (Grenze 1, `model_answer_failed`, Grund `model_failed`); sonst wie bisher `deferred`. Verbindungs- und HTTP-Fehler bleiben ohne Zähler |
| N1 | behoben | `needsOwnAcknowledgement`/`bulkAcknowledge` (`lib/import/review.ts`): Markierungen mit `instruction_text_removed`/`hidden_text_removed` und jede an `supplier.iban` gehen nicht in den Sammelhaken, sondern bekommen am Feld einen eigenen Haken (beide Review-Formulare) |
| I1 | behoben | `documentTextPrompt`: zufällige Kennung (16 Hex) je Aufruf in Anfangs-/Endmarke und Abschlusssatz |

**Tests:** vor der Behebung 725 Unit-Tests grün; danach **742** (+17 in `tests/review-pr38-39.test.ts`; `tests/quote-pdf.test.ts` an die neue Rückgabe angepasst und um „echtes Generator-PDF verliert 0 Stücke“ erweitert). Typprüfung und Lint grün.

**Echte Läufe:**
- M1 mit Nemotron: Probe 1 und Probe 2 → je 2 Stücke entfernt, `DE02` nicht mehr im Text, Ergebnis `DE89` (73 s / 85 s; ein Lauf von Probe 1 endete einmal in `retries_exhausted`, Wiederholung sauber — Modellrauschen).
- M2 gegen die Testkopie mit nachgestelltem Ollama: Dienst läuft → Runde 1 `failed`, danach `skipped`, kein weiterer Modellaufruf; Dienst weg → `deferred` wie bisher.

## 3. Was in Ordnung ist

| Punkt | Ergebnis |
|---|---|
| N4 vom 06.11. (Timeout vor dem Body, kein `num_predict`) | **behoben** durch #38: Zeitgrenze umfasst den ganzen Strom (`ollama-client.ts:181, 226-228`), `num_predict` 4096 |
| LLM-Ausgabe (1.6) | weiterhin nur `JSON.parse` + zod; Korrektur-Prompt nennt nur Feldpfad und Fehlercode, nie den Wert |
| Fehlermeldungen von Ollama | werden nicht gelesen bzw. nur klassifiziert, nie weitergereicht oder geloggt |
| Logging | `source` und `instructionLinesRemoved` sind Kennung/Zahl, kein Text |
| Textgrenze | `MAX_TEXT_CHARS` 20 000, `MAX_PAGES` 5, Grammatik-`maxLength` 500 (Formhilfe), zod `MAX_FIELD_LENGTH` bleibt die Grenze |
| Bruttoumrechnung (#38, #39) | nur im eindeutigen Fall (Summe = Brutto ≠ Netto, ≤ 1 Cent je Position), Decimal, Brutto- und Zahlbetrag unverändert, negativer Satz abgewiesen; kein Hebel auf den Zahlbetrag |
| Review-Oberfläche | Kandidat aus Pass 2 als Text gerendert (React), kein `dangerouslySetInnerHTML` |
| BT-49/BT-10 | reine Pflichtfeldprüfung vor KoSIT |
| Mandantentrennung im Worker | unverändert: jeder Schreibzugriff mit `organization_id`, Quellpfad nachgerechnet |

## 4. Lizenzen

Keine neuen Pakete in #38/#39 (`package.json`/Lockfile unverändert). Neues Modell `nemotron-3-nano:4b`: NVIDIA Open Model License, wird zur Laufzeit von Ollama geladen und nicht mit dem Produkt ausgeliefert — kein Copyleft.

## 5. Nicht geprüft

| Punkt | Grund | Wie nachholen |
|---|---|---|
| Übernimmt Nemotron die versteckte IBAN aus L1 tatsächlich? (M1 „zu verifizieren“ im Modellschritt) | Ollama lief während des Reviews nicht | `ollama serve`, dann `scratchpad/l1/probe.pdf` als Eingangsbeleg durch den Worker; Ergebnis `supplier.iban` ansehen |
| Welche Dokumente den llama-server real abstürzen lassen oder die Zeitgrenze reißen (M2) | ohne GPU-Lauf | großes Textdokument (20 000 Zeichen) gegen das echte Modell mit `OLLAMA_TIMEOUT_MS` der Betreiberumgebung |
| `OLLAMA_TIMEOUT_MS` der echten Umgebung | `.env` gesperrt | Betreiber nennt den Wert |

## 6. Außerhalb der Checkliste aufgefallen (noch nicht geprüft)

- Der Browser-PDF-Viewer im Review zeigt versteckten Text ebenfalls nicht, macht ihn aber per Strg+F **auffindbar**. Ein Hinweis „Dokument enthält unsichtbaren Text“ im Review wäre eine billige zweite Anzeige. Soll das geprüft werden?

## 7. Vorschläge für die Checkliste

- **Abschnitt 1.3 ergänzen:** „Liest das Modell eine andere Darstellung des Dokuments als der Mensch im Review (Textebene vs. Bild)? Dann ist alles, was nur in einer Darstellung steht, ein Injektionskanal am Menschen vorbei.“
- **Abschnitt 10 ergänzen:** „Fehlerklassen ‚Dienst weg‘ und ‚Dienst scheitert an diesem Dokument‘ getrennt? Hat die zweite eine Obergrenze je Job?“
