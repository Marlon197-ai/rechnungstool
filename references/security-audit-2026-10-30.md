# Sicherheits-Audit 30.10.2026 — Angriffsflächen & Befunde

Statisches Audit der Anwendungsschicht, mit Schwerpunkt auf der vom Nutzer genannten
Sorge: **Abwehr von Angriffen über offene/manipulierbare KI-Modelle** (Prompt
Injection über hochgeladene Dokumente). Kein Angriff gegen eine laufende Instanz,
keine echten Daten berührt.

**Gesamturteil:** In der geprüften Anwendungsschicht **keine Hoch- oder
Mittelschwere-Lücke** gefunden. Der Code ist gegen genau die KI-Injection-Risiken
ungewöhnlich sorgfältig gehärtet. Offene Punkte sind ein Defense-in-Depth-Finding
(CSP) und zwei informative Beobachtungen. Der größte **ungeprüfte** Bereich ist die
Datenbankschicht (RLS, `SECURITY DEFINER`, Gate-Secret-Vergleich) — siehe Abschnitt
„Grenzen dieses Audits".

Methodik: Lesen der sicherheitskritischen Module (Upload, XML-Parsing, LLM-Pipeline,
Worker, Route-Handler, Auth, Export, CSP). Angelehnt an `rules/security.md`.

---

## Was geprüft wurde und gehalten hat

| Angriffsvektor | Prüfung | Ergebnis |
|---|---|---|
| **Prompt Injection** über hochgeladenes PDF | `src/lib/prompts/{extraction,incoming-extraction}.ts` grenzen den Inhalt als Datenmaterial ab, inkl. „auch wenn sie behauptet, von deinem Betreiber zu stammen". LLM-Output wird nie als Pfad/Query/Command interpretiert. | ✅ gehärtet |
| **LLM-Output als Wahrheit** | `extract.ts`: jeder Pass wird `zod.safeParse`-validiert; Korrektur-Prompt echot nie den auslösenden Wert; kein Betrag wird vom Modell berechnet. | ✅ gehärtet |
| **Service-Role umgeht RLS** (Worker) | `worker/process.ts`: jeder Schreibzugriff zusätzlich mit `organization_id`-Filter; Pfad nachgerechnet (`isExpectedSourcePath`), nicht geglaubt; Hash aus geladenen Bytes. | ✅ gehärtet |
| **XXE / Billion Laughs** (XML) | `xml/detect.ts` weist `<!DOCTYPE`/`<!ENTITY` **textuell vor** dem Parser ab; `xml/parse.ts` zusätzlich `processEntities:false`. Gilt auch für aus PDF eingebettetes ZUGFeRD-XML (`read.ts`). | ✅ doppelt gehärtet |
| **XML-Injection** (ausgehend) | `generate/cii/serialize.ts` nutzt `xmlbuilder2` (automatisches Escaping), keine String-Konkatenation. | ✅ sicher |
| **CSV-/Formel-Injection** (DATEV-Export) | `datev/extf.ts`: `bookingText` stellt `'` vor `=+-@`; `documentField` nur Allowlist + entfernt führende `+-`; Textfelder maskiert. | ✅ gehärtet |
| **Pfad-Traversal** (Beleg-Pfad im ZIP) | `datev/extf.ts` `documentPath()` akzeptiert nur UUIDs. | ✅ sicher |
| **IDOR / RLS-Bypass** (Route-Handler) | Durchgängig `requireActiveOrgForApi()` + expliziter `organization_id`-Filter + RLS. Downloads über kurzlebige Signed URL (60 s) mit `signedArtifactUrl` auf Session-Client (RLS greift). | ✅ Defense-in-Depth |
| **Open Redirect** (Magic-Link `next`) | `auth/safe-next.ts`: verwirft Steuerzeichen/Backslash, löst gegen Origin auf, vergleicht Origin, prüft erneut auf `//`. Besser als das offizielle Supabase-Beispiel. | ✅ sicher |
| **DoS über PDF** (Worker) | `worker/render.ts`: `MAX_PAGES=5`, `MAX_RENDER_PIXELS`, `MAX_RENDER_SIDE` (auch der schmale Riesenstreifen), Scale-Clamping. | ✅ gehärtet |
| **Datei-Typ-Umgehung** (Upload) | `incoming/upload.ts`: Entscheidung am Inhalt (Magic Bytes / XML-Wurzel), nicht an der Endung; Größenlimit; nur UTF-8. | ✅ gehärtet |
| **Rate-Limit unter Serverless wirkungslos** | `rate-limit.ts`: Zähler in Postgres je `auth.uid()`, kontinuierliches Nachfüllen, **Fail-closed** bei Ausfall. | ✅ gehärtet |
| **Geheimnis-/PII-Leck in Logs & Fehlern** | Fehlermeldungen tragen nur Codes/Positionen, nie Dokumentinhalt; Gate-Secret nie geloggt/in Antwort; kein `service_role` in `src/`. | ✅ konsequent |
| **Clickjacking / fremde Einbettung** | `next.config.ts`: `X-Frame-Options: DENY`, CSP `frame-ancestors 'none'`, `base-uri`/`form-action 'self'`, HSTS, `nosniff`, Referrer-Policy. | ✅ gesetzt |

---

## Befunde

### F1 — CSP erlaubt `script-src 'unsafe-inline'` (niedrig, Defense-in-Depth)

`next.config.ts` → `buildCsp()`:

```
script-src 'self' 'unsafe-inline'
style-src  'self' 'unsafe-inline'
```

`'unsafe-inline'` auf `script-src` schwächt die zweite Verteidigungslinie gegen XSS:
Käme über irgendeinen Weg ein injiziertes inline-`<script>` in die Seite, würde die
CSP es **nicht** aufhalten. Die restliche CSP ist streng, und ich habe keine
XSS-Quelle gefunden — das ist also eine Härtung, keine aktive Lücke.

**Ursache:** Next.js erzeugt inline-Bootstrap-Skripte. Üblicher, aber auflösbarer
Kompromiss.
**Empfehlung:** Nonce-basierte CSP (`script-src 'self' 'nonce-…'`) über Middleware,
`'unsafe-inline'` entfernen. Mittlerer Aufwand. Niedrige Priorität, solange keine
Fremdinhalte ungefiltert gerendert werden.

### F2 — Gate-Secret-Vergleich liegt in SQL und wurde nicht geprüft (informativ)

`gate.ts` reicht das Secret nur weiter; der eigentliche Vergleich gegen
`private.gate_secrets` passiert in den `SECURITY DEFINER`-Funktionen
(`finalize_invoice`, `apply_incoming_checks` u. a.). Ein `=`-Vergleich auf `text` in
Postgres ist nicht laufzeitkonstant.

**Risiko real sehr gering:** hohe Entropie des Secrets + Netz-Jitter machen einen
Timing-Angriff praktisch unmöglich. Festgehalten als **Scope-Hinweis**: Die SQL-Seite
dieses Vergleichs war nicht Teil dieses Audits (siehe unten).

### F3 — `decodeXmlReferences` ist die einzige Stelle, an der dekodierter Fremdinhalt wieder in Strings eintritt (informativ)

`xml/parse.ts` löst numerische Zeichenreferenzen auf (`&#61;` → `=`), gefiltert über
`isXmlChar`. Alle heutigen Senken sind sicher: die DATEV-Felder härten **nach** der
Dekodierung (Formel-Präfix/Allowlist), React escaped bei der Anzeige.

**Empfehlung:** Kein Handlungsbedarf heute. Beim Anlegen einer **neuen** Senke für
`source_snapshot`/Lieferantenname (z. B. ein weiterer CSV-/HTML-Export ohne die
DATEV-Schutzschicht) muss dieselbe Ausgabe-Härtung mitgedacht werden.

---

## Grenzen dieses Audits (wichtig)

1. **Nur statische Prüfung der Anwendungsschicht.** Kein Laufzeit-/Dynamik-Test.
2. **Die Datenbankschicht wurde NICHT auditiert** — RLS-Policies, `private.*`-Funktionen,
   der Gate-Secret-Vergleich, die Immutability-Trigger. Weil die App-Schicht sauber ist
   und bewusst als Defense-in-Depth **über** der RLS liegt, ist die DB jetzt der Ort, an
   dem eine echte Hochschwere-Lücke am ehesten säße. **Empfehlung: nächster Review-Durchgang
   gezielt auf `supabase/migrations/` und RLS** — vorhandene Mittel: `supabase/tests/*` und
   der `codex-gegenlese`-Skill.
3. **Nicht geprüft:** Supabase-Projektkonfiguration (Ollama-Endpoint-Exposition, Netz,
   CORS der Storage-Buckets), Abhängigkeits-CVEs, der Cloud-Fallback-Pfad im aktiven Zustand.

## Vorgeschlagene Reihenfolge

1. RLS/`private.*`-Review (höchster Resthebel) — eigener Durchgang.
2. F1: Nonce-CSP, wenn die Middleware ohnehin angefasst wird.
3. F2/F3: beim nächsten Berühren der betroffenen Stellen mitnehmen.

---

## Teil 2 — SQL-/RLS-Durchgang (30.10.2026)

Nachgezogen, was Teil 1 als größten ungeprüften Hebel benannt hat: die
Datenbankschicht. **Eigener Durchgang (Opus 4.8), statisch am Code**; der
unabhängige externe Blick (Codex/Luna) stand am 30.10. wegen Konto-Nutzungslimit
noch aus (frühestens 19.11.2026). Gegenstand: alle 65 Migrationen
(`supabase/migrations/*.sql`, ~12.360 Zeilen). Aufbau für die Gegenlese liegt
bereit (`.claude/worktrees/review-rls-1030/review/`).

**Urteil: kein kritischer/hoher Befund.** Die Mandantentrennung ist durchgehend
robust.

### Geprüft und für richtig befunden

- **S1 Mandantentrennung.** Alle 31 `public`-Tabellen haben RLS aktiv. Jede
  Policy prüft `is_member(organization_id)` in `using` **und** `with check` —
  kein `using(true)`, keine user_id-only-Policy. `authenticated` hat **keinerlei**
  insert/update/delete auf `memberships` (`revoke`), kann sich also nicht in
  fremde Mandanten eintragen; Mitgliedschaft entsteht nur über den Signup-Trigger.
  `organizations` nur `update(name)`, gesperrt bei Lösch-Karenz. 5 interne
  Tabellen (`invoice_counters`, `admin_access_log`, `deletion_run_log`,
  `pending_storage_deletions`, `invoice_artifact_uploads`) haben bewusst keine
  Policy → bei aktivem RLS deny-all für Clients.
- **S2 `SECURITY DEFINER`.** Alle 97 Funktionsdefinitionen setzen
  `search_path = ''`. Objektbezüge schema-qualifiziert. Kein Schema-Shadowing.
- **S3 Gate.** `private.gate_secrets` per RLS + `revoke all` für Clients gesperrt;
  nicht konfiguriert = gesperrt (fail-safe). Der Effekt lässt sich nicht per
  direktem Tabellen-Write umgehen (UPDATE-Policy verbietet Statuswechsel, Trigger
  erzwingt Übergänge).
- **S4 Unveränderbarkeit (GoBD).** `enforce_invoice_immutability` erlaubt nur
  whitelisted Übergänge; beim Storno sind per `to_jsonb`-Diff automatisch **alle**
  Spalten gesperrt (auch künftig neue). `enforce_item_immutability` feuert auf
  insert/update/delete und schließt die Lücke, die die `invoice_items`-RLS
  (nur Mitgliedschaft, kein Draft-Status) offenlässt.

### Befunde (alle niedrig / informativ)

**R1 (niedrig, Defense-in-Depth) — keine Tabelle nutzt `FORCE ROW LEVEL SECURITY`.**
Ohne `FORCE` gilt RLS nicht für den Tabellen-Owner, und `SECURITY DEFINER`-Funktionen
laufen als Owner. Die Lese-Isolation in diesen ~40 Funktionen hängt damit allein an
korrekten Org-/`auth.uid()`-Filtern im Funktionskörper. Szenario: eine künftige
`public`-Definer-Funktion, die ohne Org-Filter aus einer Mandanten-Tabelle liest,
würde über alle Mandanten hinweg lesen, ohne dass RLS bremst. **Abhilfe:** `FORCE`
auf den fachlichen Tabellen als Backstop; unabhängig davon jede `public`-Definer-
Funktion auf expliziten Org-Filter prüfen (Worker ✅, Gate/Immutability ✅; der
vollständige Per-Funktion-Durchgang ist offen → Codex-Lauf). Ein Test bemerkt das
heute nicht.

**R2 (niedrig) — Gate-Vergleich nicht laufzeitkonstant.** `private.assert_gate_token`
vergleicht `p_token <> v_secret` (einfaches `<>`). Bestätigt F2 aus Teil 1.
Praktisch kaum angreifbar (≥32-Zeichen-Secret, Rate-Limit, gültige Session nötig).
**Abhilfe:** optional konstanter Vergleich.

**R3 (informativ) — Parent-Org-Konsistenz der Kind-Tabellen ungeprüft.** Kind-Zeilen
tragen `organization_id` denormalisiert; `with check` prüft die eigene Org, aber
nicht die Übereinstimmung mit der Eltern-Org (z. B. `incoming_invoice_lines` →
`incoming_invoices`). Kein Cross-Tenant-Leak (Fremddaten bleiben unsichtbar und
unverändert), nur eine Integritäts-Kante. **Abhilfe:** CHECK/Trigger auf
Gleichheit von Kind- und Eltern-`organization_id`.

### Nicht geprüft / offen

- **Unabhängige externe Gegenlese (Codex/Luna):** ausstehend (Konto-Limit bis 19.11.2026).
  Ohne sie ist der Zwei-Augen-Anspruch noch nicht erfüllt — dieser Durchgang ist
  einäugig (Opus prüft, was teils Opus-nah gebaut wurde).
- **Per-Funktion-Org-Filter** aller ~40 `public`-`SECURITY DEFINER`-Funktionen:
  stichprobenhaft geprüft, nicht erschöpfend (Kern von R1).
- **Laufzeit:** tatsächliche Rechte auf der Instanz, Storage-Bucket-ACLs — nur
  statisch gelesen.
