# Review 02.10.2026 — Befunde mit Belegen

**Stand:** Branch `spec/stand-bis-21` (Commit `9863e05`, „Stand bis Spec 21"), geprüft am 02.10.2026.
**Umfang:** Bugs und Sicherheitslücken im gesamten Repository; Befunde aus dem ersten Durchgang (Stand `main` vom 07.09.) gegen den aktuellen Stand nachgeprüft und belegt.

## So wurde belegt

| Art | Bedeutung |
|---|---|
| **SQL-Beleg** | Alle 42 Migrationen des Stands auf PostgreSQL 16 mit einer Supabase-Attrappe (Rollen `anon`/`authenticated`/`service_role`, `auth.uid()` aus `request.jwt.claims`, `storage.objects` mit RLS und `storage.foldername()`). Jede Prüfung läuft als `authenticated` mit gesetztem JWT, also wie ein direkter PostgREST-Aufruf, in einer Transaktion mit ROLLBACK. Die vorhandenen 15 SQL-Tests des Repos laufen auf dieser Attrappe grün. Damit ist die Attrappe tragfähig, ersetzt aber keine echte Supabase. |
| **Reproduktion** | Der betroffene Code wurde mit präparierten Eingaben ausgeführt und das Ergebnis gemessen. |
| **Code-Beleg** | Datei und Zeile, aus denen das Verhalten zwingend folgt. Ausgeführt wurde nichts. |

Eine echte Supabase-Instanz ließ sich in dieser Umgebung nicht starten: Die Egress-Policy blockiert die Image-Registry (`public.ecr.aws`, 403).

## Übersicht

| # | Befund | Schwere | Status | Beleg |
|---|---|---|---|---|
| B1 | Import-Upload scheitert an der Storage-RLS | Hoch (Bug) | **bestätigt → behoben (Spec 18)** | SQL |
| B2 | Präpariertes PDF: Speicher-DoS im Worker plus endlose Wiederholung | Hoch (DoS) | **bestätigt → behoben (27.10.)** | Reproduktion + SQL |
| B3 | Rate-Limits umgehbar, Import-Schleife direkt per PostgREST | Mittel | **bestätigt** | SQL + Code |
| B4 | Archivpfade festgeschriebener Rechnungen lassen sich belegen | Mittel (Innentäter, GoBD) | **bestätigt** | SQL |
| B5 | `updateDraft`/`deleteDrafts` nicht atomar | Mittel (Bug) | bestätigt | Code |
| N1 | Open Redirect über `next=/%09/…` in `/auth/confirm` | Niedrig | **bestätigt (Teilkette)** | Reproduktion + Code |
| N2 | Karenzsperre greift nicht für Storage, Eingangstabellen, Festschreiben/Storno | Niedrig | **bestätigt** | SQL |
| N3 | `deleteDrafts` prüft den Typ seines Arguments nicht | Niedrig | bestätigt | Code |
| N4 | Wegwerf-Skripte und CSS-Backup committet | Hygiene | bestätigt | Dateien |
| N5 | SQL-Test 20 läuft nicht in der CI | Niedrig (neu) | bestätigt → behoben | Code |
| N6 | Ausgangs-Import sieht Eingangs-Jobs | Niedrig (neu, latent) | bestätigt → behoben | Code |

---

## B1 — Import-Upload scheitert an der Storage-RLS (Hoch, Bug)

**Was:** `POST /api/imports` lädt über die Nutzersitzung nach `{org}/imports/{job}/quelle.(pdf|md)` hoch (`src/lib/import/source.ts`, `sourcePath`). Die Migration `20260804185922_spec07_artifact_path_hardening.sql` hat die einzige INSERT-Policy auf `storage.objects` auf genau zwei Ordnerebenen und die Dateinamen `zugferd.pdf`/`xrechnung.xml` verengt. Eine Policy für Quelldateien legt keine Migration an.

**Folge:** Jeder Upload endet mit 502 („Die Datei konnte nicht abgelegt werden.") und hinterlässt einen Job ohne `source_path`. Die CI fängt das nicht, weil kein SQL-Test den Storage-Insert der Quelldatei prüft. Funktioniert es auf eurem Supabase-Projekt doch, liegt dort eine Policy, die in keiner Migration steht.

**Beleg (SQL, als `authenticated`, eigener Job, eigener Mandant):**
```
=== B1: Import-Quelldatei ueber Nutzersitzung hochladen (Spec-10-Pfad)
ERROR:  new row violates row-level security policy for table "objects"
```

**Stand der Behebung:** Behoben mit Spec 18. Die Migration `20261003090000_spec18_incoming_upload.sql` (Spec 18) ergänzt die Policy `invoice_import_sources_insert`. Sie erlaubt nur `{org}/imports/{job}/quelle.<typ>` für einen eigenen Job **ohne** `source_path`, mit Dateinamen passend zum Dateityp und ohne Karenzsperre.

## B2 — Präpariertes PDF: Speicher-DoS im Worker und endlose Wiederholung (Hoch)

**Was (a):** `worker/render.ts:69` legt die Canvas in der Seitengröße aus dem PDF an (`getViewport({ scale: 2 })`, Z. 67), ohne Obergrenze. Bis zu 5 Seiten werden gerendert (`MAX_PAGES`).

**Beleg (Reproduktion, `renderPdfPages` direkt aufgerufen):**

| Präpariertes PDF | Ergebnis |
|---|---|
| 1 Seite 595 pt (A4-Breite) | 0,7 s, ≥ 473 MB RSS (Grundlast des Prozesses) |
| 1 Seite 5000 pt | 4,7 s, ≥ 777 MB |
| 1 Seite 8000 pt | 12 s, ≥ 1398 MB |
| **5 Seiten 8000 pt, Datei 1092 Bytes** | **55 s, ≥ 5137 MB** |
| 1 Seite 14400 pt | Fehler `Create skia surface failed` |

Eine 1-KB-Datei treibt den Worker also auf über 5 GB. Auf einer kleineren Maschine stirbt der Prozess am Speicher; das betrifft dann die Importe **aller** Mandanten.

**Was (b):** Der Skia-Fehler ist keine `RenderError`. `worker/process.ts:106` wirft ihn weiter, `enqueue` stellt den Job 60 s zurück (`worker/index.ts:91`), der Job bleibt auf `extracting`. Nach Ablauf des Leases holt `sweep()` ihn erneut (`worker/index.ts:117–124`). `claim_import_job` zählt dabei keinen Versuch mit:

```
claim 1: extracting
claim 2 nach Lease-Ablauf: extracting
B2b: retry_count nach zwei Claims = 0
```

Ein solcher Job kommt deshalb nie zur Ruhe (Poison Job). Bei Seiten knapp unter der Skia-Grenze wiederholt sich der Speicherpeak aus (a) bei jedem Claim.

**Vorschlag:** Die Pixelzahl je Seite begrenzen (Skalierung so wählen, dass Breite × Höhe ≤ ca. 25 MP; sonst `RenderError`). Jeden Fehler beim Rendern als `RenderError` behandeln. Im Claim `retry_count` erhöhen und ab N Versuchen auf `failed` setzen.

## B3 — Rate-Limits umgehbar (Mittel)

**Was (a):** `src/lib/rate-limit.ts:33` hält die Zähler in einer `Map` im Prozessspeicher. Bei mehreren Instanzen gilt jedes Limit pro Instanz, nach einem Neustart ist es zurückgesetzt.

**Was (b):** Wichtiger: Die Statusübergänge der Import-Pipeline lassen sich mit eigener Sitzung direkt über PostgREST auslösen, an `ADVANCE_LIMIT` vorbei. `failed → uploaded` und `extracting → uploaded` sind für `authenticated` erlaubt, und jedes `uploaded` stellt der Worker erneut in die Warteschlange. Mit `IMPORT_CLOUD_FALLBACK` kostet das Anthropic-Budget.

**Beleg (SQL, als `authenticated`):**
```
uploaded → extracting → failed → uploaded → extracting → uploaded
B3: Zyklen ok, status=uploaded, retry_count=0
```

**Vorschlag:** Neustarts nur über eine RPC mit Zähler und Obergrenze zulassen und `status` für `authenticated` nicht direkt änderbar machen (Spaltenrecht oder Trigger-Bedingung `auth.role()`).

## B4 — Archivpfade festgeschriebener Rechnungen lassen sich belegen (Mittel, Innentäter/GoBD)

**Was:** `private.is_artifact_path` (Migration `20260804185922`, Z. 63) verlangt nur `status <> 'draft'`. Jedes Mitglied darf deshalb über die Storage-API an den Archivpfad einer festgeschriebenen oder stornierten Rechnung schreiben, solange dort noch kein Objekt liegt.

**Beleg (SQL, als `authenticated`, festgeschriebene `pdf_only`-Rechnung):**
```
B4a: xrechnung.xml zu pdf_only-Rechnung angelegt: 1
B4b: fehlendes zugferd.pdf von Nutzer angelegt: 1
```

**Folge:** (a) Bei `pdf_only` ist der Platz für `xrechnung.xml` dauerhaft frei; die App liefert ihn zwar nicht aus (`carriesFormat`), er liegt aber im GoBD-Archiv. (b) Scheitert nach dem Festschreiben die Archivierung (Status `incomplete`), kann ein Mitglied ein beliebiges PDF unterschieben. Die Reparatur meldet dann zwar `ArtifactMismatchError`, der Download liefert aber das untergeschobene Dokument.

**Vorschlag:** Den Dateinamen an `output_mode` binden und ein kurzes Zeitfenster nach `finalized_at` setzen, oder Artefakte nur noch über eine Gate-RPC bzw. serverseitig ablegen.

## B5 — `updateDraft` und `deleteDrafts` nicht atomar (Mittel, Bug)

**Code-Beleg:** `src/lib/invoice/actions.ts:263` aktualisiert den Kopf samt Summen (`invoiceRow(draft, totals)`), erst `:294` ersetzt die Positionen in einem zweiten Request. Scheitert der zweite, steht ein Entwurf mit neuen Kopfsummen und alten Positionen da. `assert_invoice_totals` fängt das beim Festschreiben ab; Liste und Umsatz zeigen bis dahin aber falsche Werte. `deleteDrafts` löscht erst die Positionen (`:520`), dann die Köpfe. Scheitert der zweite Schritt, bleiben Entwürfe ohne Positionen zurück.

**Vorschlag:** Beides jeweils in eine RPC (eine Transaktion).

## N1 — Open Redirect über `next=/%09/…` (Niedrig)

**Was:** `safeNext` in `src/app/auth/confirm/route.ts` weist `//` und `/\` ab (Z. 44–46), nicht aber Steuerzeichen.

**Beleg (Reproduktion):**
```
safeNext laesst durch: true "/\t/evil.example"
Header-Wert: "/\t/evil.example"
Browser-Aufloesung (WHATWG URL): https://evil.example/
```

Next.js übernimmt die URL aus `redirect()` unverändert in den `Location`-Header (`node_modules/next/dist/client/components/redirect.js:48/62`, `server/route-modules/app-route/module.js:459`). Browser entfernen Tabs beim Parsen; aus dem Ziel wird damit `https://evil.example/`.

**Einschränkung:** Der Redirect folgt erst nach einer erfolgreichen Verifizierung. Ein Angreifer bräuchte einen gültigen eigenen Bestätigungslink. Mit dem würde das Opfer zusätzlich im Konto des Angreifers angemeldet (Login-CSRF). Den Ablauf im Browser habe ich nicht ausgeführt.

**Vorschlag:** `new URL(value, origin)` bilden und `origin` vergleichen, dann `pathname + search` weitergeben.

## N2 — Karenzsperre lückenhaft (Niedrig)

**Beleg (SQL, als `authenticated` mit offenem Löschantrag):**
```
N2: offener Loeschantrag: 1
N2a: Storage-Insert trotz Sperre: 1
N2b: Eingangsbeleg trotz Sperre angelegt: 1
N2c: Gegenprobe import_jobs (Sperre greift dort):
ERROR:  new row violates row-level security policy for table "import_jobs"
```

Zusätzlich prüfen `finalize_invoice`, `cancel_invoice` und `apply_incoming_checks` (alle `SECURITY DEFINER`) `private.account_locked()` nicht (`pg_get_functiondef` enthält keinen Aufruf). Heute schützt davor nur der Proxy. Die Eingangstabellen aus Spec 17 haben `for all`-Policies ohne Sperre, anders als die übrigen Tabellen seit Spec 14.

## N3 — `deleteDrafts` ohne Typprüfung (Niedrig)

**Code-Beleg:** `src/lib/invoice/actions.ts:478/488`: Die Server Action nimmt `ids: string[]` und ruft direkt `ids.filter(...)` auf. Server Actions sind öffentliche Endpunkte; ein manipulierter Aufruf mit einem Nicht-Array führt zu einem 500er statt zu einer Fehlermeldung. Kein Datenrisiko.

## N4 — Wegwerf-Dateien committet (Hygiene)

`scripts/dbg-gate-env.ts`, `scripts/dbg-storno-preflight.ts`, `scripts/dbg-tmp.ts`, `scripts/dbg-write-gate-sql.ts` (laut eigenem Kommentar nach Gebrauch zu löschen) und `src/app/globals.css.backup-20260726-111154`. Secrets fand ich in der Git-Historie keine.

## N5 — SQL-Test 20 nicht in der CI (Niedrig, neu)

`supabase/tests/20-incoming-checks.test.sql` existiert, `.github/workflows/ci.yml` startet aber nur bis Test 17 (Z. 333). Der Kommentar dort verlangt ausdrücklich, dass jedes neue Skript mit seinem Arbeitspaket aufgenommen wird. Lokal ist der Test grün.

## N6 — Ausgangs-Import sieht Eingangs-Jobs (Niedrig, neu, noch latent)

Seit Spec 17 teilen sich beide Richtungen `import_jobs` (`kind`). `src/app/(app)/import/page.tsx` (Abfrage Z. 32) und `src/app/api/imports/[id]/advance/route.ts` filtern nicht auf `kind = 'outgoing_draft'`. Sobald Spec 18 Eingangs-Jobs anlegt, erscheinen sie in der Ausgangs-Importliste, und die Ausgangs-Stufe könnte einen Eingangs-PDF-Job auf `uploaded` zurücksetzen. **Korrektur:** Der Worker filtert bereits auf `kind = 'outgoing_draft'` (`worker/index.ts`, Sweep und Realtime) — die Aussage im ersten Stand dieser Datei war falsch. **Behoben** in Spec 18 für Import-Liste, Ausgangs-Stufe, Review-Laden und `confirmImport`.

---

## Erledigt bzw. nicht mehr zutreffend

- **B1** behoben mit Spec 18 (Migration `20261003090000_spec18_incoming_upload.sql`, Policy `invoice_import_sources_insert`; SQL-Test 18 prüft sie, Gegenprobe ohne Policy rot).
- **N5** behoben: SQL-Tests 18 und 20 laufen in der CI.
- **N6** behoben (siehe dort, inkl. Korrektur zum Worker).
- **B2** behoben am 27.10.2026: (a) `worker/render.ts` begrenzt jede Seite auf 8 MP und 8192 px Kantenlänge (Skalierung statt Abweisung), (b) jeder Fehler beim Rendern endet als `RenderError` → `failed`, (c) Migration `20261027090000_review_b2_claim_versuche.sql`: Der Claim zählt Übernahmen abgelaufener Leases in `retry_count` und beendet den Job ab dem dritten Abbruch als `failed` (`worker_attempts_exhausted`); `release` zählt nicht. Belege: `tests/worker-render.test.ts`, SQL-Test 10b (in der CI), Gegenproben je Teil rot.
- Offen: B3, B4, B5, N1, N2, N3, N4.
