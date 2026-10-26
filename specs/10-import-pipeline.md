# 10 — Import-Pipeline (Worker, Extraktion, Parser)

**Status:** ✅ (Worker als Prozess am 24.10.2026 erstmals und am 25.10.2026 erneut am Stück grün — siehe Debrief)

## Ziel
Nach diesem Paket kann eine PDF- oder Markdown-Datei hochgeladen und zu strukturierten Rechnungsdaten verarbeitet werden — ohne dass diese schon eine Rechnung werden. Markdown wird **deterministisch** in einem Vercel-Stage geparst (scheitert hart bei Template-Abweichung). PDFs verarbeitet ein **eigenständiger lokaler Worker**, der Jobs via Supabase Realtime zieht, die Datei aus Storage lädt, das lokale Ollama-Vision-Modell aufruft und das Ergebnis zurückschreibt. Das Extraktionsergebnis liegt samt Feld-Confidence am `import_jobs`-Datensatz und wartet auf das Review (11) — erst dessen Bestätigung macht daraus einen Entwurf. Hochgeladene Dateien sind durchgehend **Daten, nie Instruktionen**.

## Abhängigkeiten
- **Spec 05** (`InvoiceDraft` + Steuer-Engine): die Pipeline mündet über den **File-Adapter** in `InvoiceDraft`; die Persistenz als Entwurf ist aber 11.
- **Spec 03** (Shell/Realtime/Mandanten-Kontext): Upload-Einstieg und Statusanzeige leben in der Shell; `organization_id` aus `getActiveOrg()`.
- **Spec 01** (`import_jobs` + Lease-Spalten `claimed_by`/`claimed_at`, RLS): Grundtabelle; hier kommen Statusmaschine und Ergebnisspalten dazu.
- **Voraussetzung (lokal):** Ollama mit einem Vision-Modell. Auf der Dev-Hardware (4 GB VRAM, siehe `learning.md`/Memory) `qwen2.5vl:3b` zum Verdrahten/Smoke-Testen; Modellqualität wird nicht hier final entschieden.

## Out of Scope
- **Split-View-Review-UI, Feld-für-Feld-Bestätigung, Confirm → Entwurf-Persistenz** → 11. Hier entsteht nur das Extraktionsergebnis + Confidence am Job; der File-Adapter wird gebaut/getestet, aber die draft-Rechnung legt 11 an.
- **Reiche Upload-UX (Dropzone, Fortschritt)** → 11. Hier nur ein **minimaler** Upload-Einstieg + Statusanzeige, damit die Pipeline end-to-end testbar ist.
- **Mehrere Rechnungen pro Datei** → nicht im MVP (ein Dokument = eine Rechnung).
- **CRM-Adapter** → später; die Schnittstelle muss ihn ohne Umbau aufnehmen.
- **Golden-Set-Messung / finale Modellwahl** (Guideline 014) → eigener Evaluationsschritt, hier nur referenziert.
- **Produktives Worker-Deployment (EU-GPU-Server)** → Ops/15.

## Entscheidung (dokumentiert, bitte bestätigen): Worker-Authentifizierung
Der Worker ist ein **separater Backend-Prozess** (nicht die Next.js-App, nicht client-side) und muss Jobs über Org-Grenzen ziehen (Realtime), Quelldateien aus Storage laden und Ergebnisse zurückschreiben. Dafür nutzt er einen **Service-Role-Key, der ausschließlich in seiner eigenen Umgebung liegt** — nie im Web-App-Bundle, nie client-side. `rules/security.md` verbietet den Service-Role-Key im **App-Pfad**; der Worker ist die einzige zusätzlich sanktionierte Ausnahme neben MCP/Setup und erzwingt die Mandantentrennung selbst im Code (schreibt nur auf die `organization_id` des geclaimten Jobs). Alternative (falls unerwünscht): ein dedizierter Auth-Service-Account mit eigener RLS — mehr Aufwand, im Multi-Tenant-Fall unpraktisch.

## Akzeptanzkriterien
- [x] Migration verfeinert `import_jobs` (per MCP angewandt, `get_advisors` ohne neue Findings, TS-Typen neu): Status-Enum (`uploaded` → `parsing`/`extracting` → `extracted` → `failed`; `confirmed` reserviert für 11), `file_type` (`pdf`/`markdown`), `extraction_result jsonb`, `field_confidence jsonb`, `error_text`, `retry_count`, `original_filename`, `invoice_id` (nullable, 11 setzt es).
- [x] **Upload** (Vercel Route Handler): Allowlist **nur PDF + Markdown**, server-seitig am Inhalt geprüft (Magic Bytes, nicht nur Endung); Größenlimit; Dateiname sanitisiert; Ablage in Storage unter mandantengetrenntem Pfad mit RLS; `import_jobs`-Zeile (`uploaded`, `file_type`). Nicht-erlaubte Datei (z. B. `.docx`/`.exe`) wird abgelehnt. Endpunkt **rate-limited**.
- [x] **Markdown-Pfad (Vercel-Stage, `/api/imports/[id]/advance`):** gültiges Template → deterministisch geparst → `extraction_result` gesetzt → `extracted`. Template-Abweichung → `failed` + `error_text` mit **Zeilennummer + Link aufs Template**; **kein** Fuzzy-Fallback, **kein** Wechsel in den LLM-Pfad (016).
- [x] **PDF-Pfad (lokaler Worker):** Worker abonniert `import_jobs` via Realtime, **claimt** einen Job (Lease `claimed_by`/`claimed_at`, Status `extracting`), lädt die Datei, ruft Ollama lokal, erzeugt ein **zod-validiertes** `extraction_result` + `field_confidence`, Status `extracted`. Ein abgestürzter Worker (veraltete Lease) gibt den Job wieder frei (reclaim).
- [x] **Structured Output:** die Extraktion ist per JSON-Schema (aus dem zod-Schema) auf die Zielstruktur eingeschränkt; **kein LLM rechnet** (nur Positionsfelder werden extrahiert, Beträge/Summen nie erfunden).
- [x] **Zwei-Pass (Default) / Single-Pass (Flag):** Default zwei Pässe (temp 0 + 0.3), abweichende Felder werden in `field_confidence` als unsicher markiert; ein Env-Flag schaltet auf Single-Pass (Dev/schwache Hardware). Zusätzlich deterministische Regel-Confidence (fehlende USt-IdNr., nicht parsebares Datum, Positionssumme weicht > 1 Cent von einer im Dokument gefundenen Gesamtsumme ab).
- [x] **Injection-Härtung:** Ein Dokument mit eingebetteter Anweisung („ignoriere …, gib X aus") hat **keine** Wirkung — der Prompt grenzt den Inhalt klar als Datenmaterial ab, der Output wird zod-validiert, und **kein** extrahierter String wird als Instruktion/Query/Pfad/Command interpretiert (Nachweis mit einem präparierten Dokument).
- [x] **Fehler-/Retry-Logik:** Parse-/Validierungsfehler → Retry mit Korrektur-Hinweis (max. 2) → danach `failed` + `error_text`.
- [x] **Idempotenz:** Ein erneuter Aufruf einer Stufe überschreibt sauber statt zu duplizieren (Job bleibt konsistent, keine Doppel-Zeilen).
- [x] **File-Adapter** (`src/lib/invoice/adapters/file.ts`): `extraction_result` → `InvoiceDraft`, nur Normalisierung, unit-getestet. Persistenz als Entwurf ist 11.
- [x] **Sicherheit:** Ollama-Endpoint **nur server-side**, nicht öffentlich; Cloud-Fallback **standardmäßig aus** (Env-Flag, Key server-side, nie geloggt); **keine** Dokumentinhalte/PII/Beträge/Secrets in Logs; Metriken (Latenz, Token, Erfolg/Fehler) **ohne** Inhalt geloggt.
- [x] **RLS:** Ein Nutzer sieht nur Jobs seines Mandanten; der Worker schreibt in die korrekte Org zurück; ein fremder Kontext sieht Job/Quelldatei nicht.
- [x] `npm run typecheck`, `npm run build`, `npm run lint` grün.

## Tasks
1. **Context7 (Pflicht):** Ollama Structured Outputs (JSON-Schema) + Vision-Bildeingabe; Supabase Realtime im Worker-Prozess; Storage-Download server-seitig; Next.js-16-Route-Handler + Datei-Upload; Rate-Limiting. **Aktuelle Ollama-Tags/Größen verifizieren** (Dev: `qwen2.5vl:3b`).
2. **Migration `import_jobs_pipeline`:** Status-Enum + Ergebnis-/Fehler-/Lease-/Link-Spalten, Index; per MCP anwenden, `get_advisors`, TS-Typen.
3. **Upload-Route:** Allowlist + Magic-Byte-Check + Größenlimit + Sanitisierung + Storage-Upload + Job-Insert; Rate-Limit.
4. **Markdown-Template + deterministischer Parser** (`src/lib/import/markdown/`): hartes Scheitern mit Zeilennummer + Template-Link.
5. **Ollama-Client** (`src/lib/llm/ollama-client.ts`, server-side) + **Prompts** (`src/lib/prompts/`, gehärtet) + Structured Output + Zwei-Pass/Single-Pass + Regel-Confidence + zod-Validierung + Retry.
6. **Cloud-Fallback** (`src/lib/llm/cloud-fallback.ts`) — standardmäßig deaktiviert, Key server-side.
7. **Worker** (`worker/` o. Ä., eigenständiger Node-Prozess): Realtime-Subscribe, Claim/Lease + Reclaim, Storage-Pull, Ollama, Rückschreiben, Metrik-Logging ohne Inhalt. Service-Credential auf die Worker-Umgebung beschränkt.
8. **File-Adapter** (`extraction_result` → `InvoiceDraft`), unit-getestet.
9. **Minimaler Upload-/Status-Einstieg** (rich UX in 11).
10. **Verifikation** nach `rules/verification.md`, Typ „Import-Pipeline".

## Validation
- **Echter Durchlauf** mit einem echten PDF **und** einer echten Markdown-Datei: jede Stufe einzeln prüfen, `import_jobs`-Status in der DB kontrollieren; `extraction_result`/`field_confidence` plausibel.
- **Markdown-Hartfehler:** eine Datei mit Template-Abweichung → `failed` + Zeilennummer + Template-Link; kein LLM-Fallback.
- **Idempotenz:** dieselbe Stufe zweimal aufrufen → gleicher Endzustand, keine Duplikate.
- **Injection:** ein Dokument mit eingebetteter Anweisung → keine Wirkung; Output trotzdem zod-valide, kein String als Command/Pfad interpretiert.
- **Lease/Reclaim:** Worker „abstürzen" lassen (Lease altern) → Job wird wieder claimbar.
- **RLS:** zweiter Mandant/Kontext → kein Zugriff auf Job/Quelldatei.
- **Sicherheit:** Logs prüfen — kein Dokumentinhalt/keine PII/Beträge/Secrets; Ollama-Endpoint nicht öffentlich; Cloud-Fallback aus.
- **Build-Gate:** `npm run typecheck`, `npm run build`, `npm run lint` grün — Ausgabe zeigen.
- Danach die Checkliste aus `rules/verification.md` durchlaufen.

## Relevante Rules/Skills
- `rules/security.md` — Untrusted Input & Injection-Härtung, Allowlist/Größenlimit/Sanitisierung, Storage-RLS, kein Service-Role-Key im App-Pfad (Worker als sanktionierte Ausnahme), Rate-Limiting, Idempotenz, keine PII/Inhalte/Secrets in Logs, lokales LLM nicht öffentlich, Cloud-Fallback aus.
- `rules/invoicing.md` — Adapter macht nur Normalisierung → `InvoiceDraft`, kein LLM rechnet, nicht eindeutige Werte markieren statt raten.
- `rules/tech-stack.md` — Ordner `src/lib/llm/`, `src/lib/prompts/`, `src/lib/invoice/adapters/`; Supabase MCP für die Migration; Next.js-16-Guide.
- `rules/verification.md` — Typ „Import-Pipeline" (echter Durchlauf PDF + Markdown, Stufen einzeln, Idempotenz, Injection-Test).
- `guidelines.md` 002 (Adapter), 003 (Status-Maschine, eine Stufe pro Request), 005 (lokales LLM), 008 (pull-basierter Worker + Lease), 014 (Modell/Aufbewahrung), 016 (Markdown hart scheitern, LLM-Zweitpass, Regel-Confidence).
- `learning.md` / Memory `dev-hardware-vram` — 4-GB-Dev-Realität: Pipeline lokal nur verdrahten/smoke-testen.
- Context7 MCP — Pflicht bei Ollama Structured Outputs/Vision, Realtime, Storage, Rate-Limiting.

## Debrief

**Nachtrag 25.10.2026 — die Kette am Stück.** `scripts/e2e-worker.ts` lief gegen den lokalen Stack von Null (Schlüssel nur als Prozessvariable, Konten über `scripts/setup-local-e2e.ts`): 50/50 grün — Rückstand per Aufräum-Runde, zweiter Job allein über Realtime, Storage-Pull, beide Pässe, Rückschreiben, sauberes Beenden. Der erste Versuch am 24.10. scheiterte an **jeder** Anfrage mit HTTP 400: Ollama 0.34 übersetzt `format` in eine llama.cpp-Grammatik, und `maxLength: 2000` wird dort `char{0,2000}` — zu viele Wiederholungen. Der Worker meldete das irreführend als `model_unreachable`, sichtbar war es nur im Ollama-Server-Log. `jsonSchemaOf` entfernt `maxLength` jetzt; die Grenze prüft weiter zod an der Antwort (`tests/llm-json-schema.test.ts`). Zweitens fiel ein Prüfpunkt des Skripts selbst: „die Bewertung deckt Felder ab" hielt nur, solange das Modell die Summen vertauschte — eine leere Map heißt „beide Pässe deckungsgleich". Ersetzt durch den Nachweis beider Pässe an den Ereignissen.

**Was bis 24.10.2026 offen war.** Der Worker als **Prozess** war nicht gelaufen. Er braucht den Service-Role-Key in `.env.worker`, die es zum Zeitpunkt der Verifikation nicht gab. Belegt sind die beiden Hälften einzeln — die Extraktionskette Render → Ollama → Structured Output → zod → Confidence (`scripts/check-extraction.ts`, gegen laufendes `qwen2.5vl:3b`) und der Claim mit Lease/Reclaim (direkt an `claim_import_job`) — nicht aber die Kette am Stück inklusive Storage-Pull und Rückschreiben. Ein wartender PDF-Job liegt dafür bereit.

**Die falsche Annahme war das eigene Upload-Limit.** `MAX_UPLOAD_BYTES` galt als die Grenze, an der eine zu große Datei abgewiesen wird. Tatsächlich puffert Next.js wegen `src/proxy.ts` jeden Request-Body mit einem Default von 10 MB und **schneidet darüber still ab** — ohne Fehler an den Client. Das eigene Limit lag exakt auf dieser Wand und war nie erreichbar; dass eine 10-MiB-Datei trotzdem abgewiesen wurde, lag am fehlenden Schluss-Boundary des abgeschnittenen Multipart-Bodies, also am Zufall. Konsequenz in `next.config.ts` und `learning.md`.

**Was länger gedauert hat als gedacht:** nicht das Bauen, sondern das Prüfen des Prüfens. Zwei Prüfpunkte im ersten E2E-Lauf waren falsch — einer davon **falsch grün** (der RLS-Download scheiterte an einem geratenen Bucket-Namen, nicht an der Policy). Ein Negativ-Test muss belegen, *woran* er scheitert; die Fehlermeldung gehört in die Ausgabe. Dazu zwei Fallen der Umgebung: per SQL angelegte Testnutzer scheitern an `NULL` in den GoTrue-Token-Spalten, und `process.exit()` mitten in einem Callback beendet ein grünes Skript auf Windows mit Exit 127.

**Was das Modell betrifft.** `qwen2.5vl:3b` liest Kopfdaten und Positionen wörtlich richtig, vertauscht aber die ausgewiesenen **Summen** zyklisch. Ohne Wirkung, weil `documentTotals` nie übernommen wird — und die Gegenprobe aus guidelines 016 hat den Widerspruch sauber als `totals_mismatch` markiert. Für Spec 11 folgt daraus: 13 markierte Felder bei einem einwandfreien Dokument sind auf dieser Hardware der Normalfall. Das Review-UI muss mit „fast alles unsicher" gut aussehen, sonst wird die Markierung zur Tapete.

**Nebenbefund außerhalb der Spec:** `scripts/check-tax-engine.ts` lief seit Spec 08 gar nicht mehr (fehlendes `precedingInvoice` im Test-Helfer) und sah dabei nur nach Absicherung aus. Behoben, 43 grün.

### Review 29.08.2026 — S1 bis S3

**Der Befund lag da, wo die Spec ihre eigene Ausnahme beschreibt.** Spec 10 begründet den Service-Role-Key im Worker damit, dass dieser „die Mandantentrennung selbst im Code erzwingt" — und `process.ts` löst das auch ein: Jeder Schreibzugriff trägt zusätzlich zum Primärschlüssel einen `organization_id`-Filter. Für den **Lesezugriff** galt das nicht. `source_path` ist eine Spalte wie jede andere, `grant … update … to authenticated` gilt für alle Spalten, `import_jobs_all` erlaubt jedes Update im eigenen Mandanten, und der Übergangs-Trigger prüfte ausschließlich den Status. Über PostgREST — von dem dieselbe Migration schreibt, er sei direkt erreichbar, „eine Regel, die nur im Route Handler steht, ist keine Regel" — war der Pfad also frei setzbar, und der Worker hätte ihn ohne Storage-Policy geladen.

Praktisch bremste nur, dass ein fremder Pfad zwei unratbare UUIDs enthält. Genau das ist der Grund, es trotzdem zu schließen: Die Grenze hielt durch Unkenntnis, nicht durch eine Prüfung. Die zweite Folge derselben Lücke braucht die Unkenntnis gar nicht — Spec 14 sammelt `import_jobs.source_path` in `pending_storage_deletions`, und der Runbook-Schritt löscht diese Objekte physisch. Ein umgebogener Pfad hätte die eigene DSGVO-Löschung auf ein fremdes, womöglich finalisiertes Artefakt gelenkt.

**Die Antwort ist kein Filter, sondern eine Nachrechnung.** Der Pfad ergibt sich vollständig aus `organization_id`, `id` und `file_type` — es gibt nichts zu erlauben, es gibt einen einzigen richtigen Wert. `isExpectedSourcePath` vergleicht ihn im Worker und in der Markdown-Stage; die Migration `spec10_source_path_guard` erzwingt Präfix und Unveränderbarkeit dort, wo PostgREST nicht vorbeikommt. Beides zusammen, weil keine der beiden Hälften allein reicht.

**S5 fiel dabei ab:** Die im Trigger zugesicherte Unveränderbarkeit der `organization_id` stand *hinter* dem Kurzschluss `if old.status = new.status then return new` — in genau dem Fall, in dem sie gebraucht wird, lief sie nie. Die RLS verhinderte den Sprung in einen fremden Mandanten; ein Nutzer mit zwei Mitgliedschaften konnte den Job zwischen ihnen umhängen.

**Zwei Grenzen, die dieselbe Form haben wie in Spec 09.** Der Markdown-Parser kannte kein Zeilenmaximum, das Schema keine Feldlänge. Bei 10 MiB erlaubtem Upload und rund vierzehn Byte je gültiger Positionszeile entsteht daraus ein `extraction_result` samt `field_confidence` in einem Vielfachen der Quelle — vollständig im Speicher der Function gebaut, in eine Tabellenzeile geschrieben, im Review Zeile für Zeile gerendert. `MAX_EXTRACTION_LINES` und `MAX_FIELD_LENGTH` stehen jetzt in `extraction.ts` und wirken in beiden Pfaden. Der Parser braucht sie **selbst**, weil der Markdown-Pfad sein Ergebnis nie durch `extractionSchema` schickt — eine Grenze allein im Schema hätte genau den Pfad nicht gedeckt, in dem sie am billigsten auszureizen ist.

**Und eine Rückkopplung, die nur im Betrieb sichtbar wird.** Ohne erreichbares Ollama gibt der Worker den Job sofort frei; das UPDATE kommt über die eigene Realtime-Subskription zurück, der Job wird erneut geclaimt, heruntergeladen, vollständig gerendert und scheitert am selben fehlenden Dienst. Serialisiert, aber unbegrenzt, und jede Runde kostet einen Storage-Download und ein PDF-Rendering. Eine Sperrfrist von 60 s je Job bricht die Schleife, ohne die schnelle Freigabe aufzugeben. Dass das keiner der Einzelnachweise gefunden hat, hat System: Beide Hälften des Workers sind belegt, die Kette am Stück ist es nicht — und die Schleife entsteht erst aus dem Zusammenspiel von Freigabe und eigenem Abonnement.

**Was aus der Verifikation folgte.** `scripts/check-import.ts` hat 145 Zusicherungen über genau diese Module und ist grün — läuft aber in keiner Pipeline, und `npm test` kannte von Spec 10 keine Zeile. Derselbe Befund wie B6 in Spec 08 und wie `parseInvoiceFilter` in Spec 09. `tests/import.test.ts` schließt die Grenzen, an denen fremde Eingabe zu einem Pfad, einer Datei oder einer Datenstruktur wird. Die DB-Seite ist am 01.09.2026 nachgezogen: `supabase/tests/10-import-pipeline.test.sql` — im Kopf von `check-import.ts` längst als Fundort genannt, aber bis dahin nicht vorhanden — deckt Pfad-Guard, `organization_id`-Immutabilität, Status-Maschine, Claim/Lease und die Mandantengrenze ab und läuft als dritter SQL-Schritt im `db`-Job der CI. Zwei Gegenproben belegen, dass die Zusicherungen greifen: ohne den Pfad-Guard bzw. mit der Trigger-Fassung von vor dem 29.08.2026 wird das Skript rot.
