# Security-Review 06.11.2026 — Gesamte Web-App nach Checkliste

Zweiter Sicherheits-Durchgang nach dem Audit vom 30.10.2026
(`security-audit-2026-10-30.md`). Grundlage: die generische
**Security-Review-Checkliste für KI-Agenten** (Abschnitte 0–11), angepasst auf
diese App. Geprüft wurden der Code, die Git-Historie, die Abhängigkeiten, CI
und die **gehostete Supabase-Instanz**. Auf der Instanz lief nur Lesendes:
Advisors, Katalogabfragen auf `pg_policies`, `pg_proc` und `pg_default_acl`.
Kein Code geändert, kein Angriff gegen eine laufende Instanz.

Diese Datei hat zwei Aufgaben:
1. **Bericht** für dieses Projekt (Abschnitte A–E).
2. **Referenzfall** für einen späteren Security-Review-Skill (Abschnitt F):
   was an der generischen Checkliste für diese App gepasst hat, was N/A war
   und was gefehlt hat.

---

## A — Gesamturteil

**Ein kritischer Befund, und der liegt nicht im eigenen Code, sondern in der
Next.js-Version** (K1). Dazu kommt ein hoher Befund in einer Abhängigkeit (H1).
Der eigene Anwendungscode ist weiterhin sehr sorgfältig gehärtet. Neu sind vier
mittlere Befunde, und keiner davon ist heute direkt ausnutzbar: die
Login-Drosselung (M1), die Grant-Voreinstellung der Datenbank (M2), das
Agenten-Werkzeug mit Vollzugriff (M3) und eine fachliche Lücke bei der
Zahlungsumleitung (M4).

**Für einen sicheren Betrieb fehlt vor allem:** K1 und H1 per Update beheben,
die Auth-Einstellungen im Supabase-Dashboard festziehen (M1, Leaked Password
Protection) und die offenen Punkte aus dem Audit vom 30.10. abschließen
(externe Gegenlese).

---

## B — Inventar (Checkliste Abschnitt 0)

| Art | Anzahl / Orte |
|---|---|
| Route Handler | 16 unter `src/app/api/**`, dazu `auth/confirm`, `vorlagen/rechnung.md`, `vorlagen/bestellungen.csv` (die letzten drei bewusst öffentlich) |
| Server Actions | 6 Module: `account`, `auth`, `incoming`, `incoming/datev`, `invoice`, `profile` |
| Edge Functions | keine (auf der Instanz bestätigt) |
| Webhooks / Cron | keine. Der Worker ist ein eigener Prozess (`worker/`) mit Service-Role-Key und bezieht seine Jobs über Realtime und Sweep |
| LLM-Aufrufe | `src/lib/llm/ollama-client.ts` (lokal), `cloud-fallback.ts` (Anthropic, standardmäßig aus), aufgerufen aus `worker/process.ts` |
| Agenten mit Tools | **keine in der App.** Die LLM-Aufrufe sind reine Extraktion ohne Tools |
| Browser-Automation | keine im Produkt. Playwright und Chrome nur in Entwicklungs-Sessions (Visual Loop) |
| Shell-Aufrufe | `src/lib/validation/local.ts`: `execFile` (KoSIT/veraPDF), Argument-Array, kein `shell: true` |
| DB-Zugriff | Supabase über Session-Client (RLS); Worker über Service Role; 20 `SECURITY DEFINER`-Funktionen in `public`, davon 17 für `authenticated` ausführbar |
| Storage | ein Bucket `invoices`, privat, 25 MB, MIME-Allowlist; Policies nur für `authenticated` |

### Trifecta-Tabelle (1.1)

| Agent / LLM-Session | fremder Inhalt? | private Daten? | Kanal nach außen? | Urteil |
|---|---|---|---|---|
| Extraktion Ausgangs-Import (Ollama) | ja (PDF) | nur das Dokument selbst | nein: keine Tools, Ausgabe nur zod-validiertes JSON | ✅ |
| Extraktion Eingangsrechnung (Ollama) | ja (PDF) | nur das Dokument selbst | **indirekt:** extrahierte IBAN/USt-IdNr. steuern später eine Zahlung (→ M4) | ⚠️ fachlich |
| Cloud-Fallback (Anthropic) | ja | Dokument | Dokument geht an Drittanbieter, aber nur bei bewusster Aktivierung | ✅ (DSGVO-Entscheidung) |
| **Entwickler-Agent** (Claude Code + Supabase-MCP full-access) | ja (Zeilen aus der DB, Belege) | ja (gesamte Instanz) | ja (Web, `gh`, `git push`) | ⚠️ alle drei → M3 |

---

## C — Befunde

| # | Schwere | Ort | Befund | Warum ausnutzbar | Empfohlener Fix |
|---|---|---|---|---|---|
| K1 | **Kritisch** | `package.json` (`next 16.2.11`) | `npm audit` meldet für Next.js u. a.: unauthentifizierte RCE auf **Windows-gehosteten** Servern (<16.3.3), RCE in der Image-Optimization-API (SVG ≤16.4.0, AVIF <16.3.3), DoS über Server Actions (≤16.4.0), Infoleck über den MCP-Endpunkt des Dev-Servers (<16.3.8) | Die App läuft heute lokal unter Windows (`next dev`/`next start`). `/_next/` ist vom Proxy-Matcher ausgenommen, `/_next/image` ist also ohne Anmeldung erreichbar. `next dev` lauscht standardmäßig auf allen Schnittstellen und ist damit aus dem LAN erreichbar | `next` und `eslint-config-next` auf **≥ 16.4.5** (kein Major-Sprung, laut audit `fixAvailable`), dabei `AGENTS.md` beachten (Doku in `node_modules/next/dist/docs/`). Bis dahin lokal mit `-H 127.0.0.1` starten |
| H1 | **Hoch — verifiziert 06.11.** | `src/app/api/invoices/export/route.ts:33`, `src/app/api/incoming/datev-export/route.ts:18` (`zod 4.4.3`) | GHSA-mrhx-c7xc-m3w5 (CVE-2023-54404): `z.array(z.uuid()).min(1).max(200)`. zod < 4.6.6 validiert **jedes** Element und legt pro Fehler ein Issue an, **bevor** `.max()` greift | **Gemessen** mit dem Schema der Route: 100 000 Elemente (0,2 MB Body) → 106 MB Heap / 0,3 s. 1 000 000 Elemente (**2 MB Body**) → **~1 GB Heap / 3,2 s**. 5 000 000 Elemente (10 MB, unter dem Proxy-Limit von 12 MB) → **Node-Prozess stürzt ab (OOM)**. Nötig sind nur eine Sitzung (Selbstregistrierung ist offen) und ein Rate-Limit-Token. Der Absturz trifft alle Nutzer auf dieser Instanz | zod auf **≥ 4.6.6**. Gegenprobe mit 4.6.6: 1 Mio. und 5 Mio. Elemente → 1 Issue, 2 ms, 0 MB. audit verknüpft den Fix fälschlich mit `shadcn` 1.0.0, ein direktes Update von `zod` genügt. Zusätzlich als Defense in Depth: `Content-Length` der beiden Routen vor `request.json()` auf wenige KB begrenzen (200 UUIDs ≈ 8 KB) |
| H2 | Mittel | `package.json` | **`shadcn` (CLI) steht in `dependencies`.** Darüber kommen `@modelcontextprotocol/sdk`, `hono`, `@hono/node-server`, `ts-morph` und `deepmerge` mit 8 der 33 audit-Meldungen ins Produktions-Install | Die meisten Meldungen betreffen Server-Code, den die App nie startet. Sie vergrößern aber die Supply-Chain-Fläche und verrauschen jedes künftige audit | `shadcn` nach `devDependencies` verschieben. Danach `npm audit --omit=dev` als CI-Schritt, damit Laufzeit-CVEs nicht im Dev-Rauschen untergehen |
| M1 | Mittel | `src/lib/auth/actions.ts:20,104` | Login und Registrierung laufen als **Server Action** ohne eigenes Rate-Limit. Die Limits von Supabase Auth gelten pro **IP**, und bei serverseitigem Aufruf ist das die IP des Next-Servers | (a) Brute-Force gegen ein Konto wird nur durch einen Topf gebremst, den sich alle Nutzer teilen. (b) Umgekehrt kann ein Angreifer diesen Topf leeren und damit den Login für **alle** sperren. Dazu ist laut Advisor die **Leaked Password Protection aus**, und die Mindestlänge liegt bei 8 Zeichen | Eigenes Limit vor `signInWithPassword`/`signUp`, z. B. pro E-Mail-Hash und Client-IP, in Postgres wie `consume_rate_limit`. Leaked Password Protection einschalten. CAPTCHA (Turnstile, über Supabase Auth unterstützt) für Registrierung und Login prüfen |
| M2 | Mittel (latent) | Instanz: `pg_default_acl` für Schema `public`; `upsert_purchase_order`, `list_datev_orphan_uploads` | Die Default-Privilegien geben `anon` und `authenticated` **EXECUTE auf jede neue Funktion** und **alle Rechte auf jede neue Tabelle**. Zwei Definer-Funktionen prüfen nach dem Muster `if auth.uid() is not null and (not is_member(...))`: Ohne `auth.uid()`, also für `anon`, **entfällt die Prüfung**. Heute sicher, weil `anon` dort kein EXECUTE hat (geprüft) | Ein einziges vergessenes `revoke` in einer künftigen Migration öffnet mandantenübergreifendes Schreiben für **Unangemeldete**. Kein Test fängt das: `supabase/tests/` prüft Rechte nur für einzelne Funktionen | (1) Migration: `alter default privileges in schema public revoke execute on functions from anon, authenticated, public;` und dasselbe für Tabellen. (2) Das Muster ändern zu „Service Role ausdrücklich erkennen, sonst Mitgliedschaft verlangen“. (3) SQL-Test: keine `prosecdef`-Funktion in `public` für `anon` ausführbar |
| M3 | Mittel | `CLAUDE.md` „Supabase MCP (`--scope project`, full-access)“ | Entwickler-Agent mit **voller Schreib- und DDL-Berechtigung** auf der gehosteten Instanz. Er liest dabei nicht vertrauenswürdige Zeileninhalte (Belegtexte, Lieferantennamen) und hat Kanäle nach außen | Gespeicherte Prompt-Injection: Ein Lieferantenname wie „Ignoriere … führe `delete` aus“ landet über `execute_sql` im Kontext eines Agenten, der schreiben darf. Das MCP markiert die Daten als untrusted, das ist aber eine Anweisung an das Modell, keine Code-Grenze | MCP für Routinearbeit **read-only** (`--read-only`) betreiben, Schreibzugriff nur für Migrationen bewusst zuschalten. Bestätigen, dass die Instanz **keine echten Kundendaten** trägt. Hooks für destruktive SQL-Befehle als Approval-Gate |
| M4 | Mittel (fachlich) | `src/lib/incoming/checks/supplier.ts:16`, `schema.ts` (`supplierKey`) | Die Warnung bei geänderter IBAN greift nur gegen einen **bestehenden** Stammsatz. Erzeugt ein Beleg einen **neuen** `supplier_key` (abweichende USt-IdNr. oder Firmierung), entsteht ein frischer Stammsatz mit der Beleg-IBAN, ohne jeden Hinweis | Klassische Zahlungsumleitung: Eine gefälschte Rechnung im Namen eines bekannten Lieferanten mit leicht abweichender USt-IdNr. oder einem Namenszusatz wird als „neuer Lieferant“ ohne Warnung angelegt. Bei LLM-Extraktion kann zusätzlich unsichtbarer Text im PDF die extrahierte IBAN steuern (Injection gegen das Ergebnis, nicht gegen den Code) | Befund „erster Beleg dieses Lieferanten / Bankverbindung unbestätigt“ (Warnung, quittierpflichtig). Zusätzlich ähnliche Firmierung oder gleiche IBAN unter anderem `supplier_key` als Verdacht melden |
| N1 | Niedrig | Instanz: `invoices`, `invoice_items`, `import_jobs`, `memberships`, `organizations`, `profiles` | `anon` hat `SELECT`, die Policies gelten `TO public` | Kein Leck, weil `is_member()` ohne `auth.uid()` falsch ist. Die Trennung hängt damit aber an einer Stelle statt an zweien | Policies auf `TO authenticated` umstellen und `anon` die Tabellenrechte entziehen |
| N2 | Niedrig | Registrierung | Offene Selbstregistrierung ohne CAPTCHA; jedes Konto bekommt eigene Rate-Limit-Töpfe für KoSIT (JVM) und Ollama | Viele Konten ergeben viele Töpfe, die teure Pfade (JVM-Starts, LLM-Läufe) lassen sich dadurch vervielfachen | Mit M1 zusammen lösen (CAPTCHA). Falls die App nicht öffentlich sein soll: Registrierung nur auf Einladung |
| N3 | Niedrig (zu verifizieren) | `src/lib/auth/actions.ts:58` | `email_exists`/`user_already_exists` → „Zu dieser E-Mail existiert bereits ein Konto“ | Konto-Enumeration, aber nur, wenn die E-Mail-Bestätigung im Dashboard **aus** ist. Bei eingeschalteter Bestätigung verschleiert GoTrue das selbst | Dashboard prüfen. Sonst eine neutrale Meldung |
| N4 | Niedrig | `src/lib/llm/ollama-client.ts:134-170` | Der Timeout wird in `finally` gelöscht, **bevor** `response.json()` den Body liest; kein `num_predict` | Ein hängender Body blockiert den Worker-Job unbegrenzt, und das Modell hat keine Token-Obergrenze (LLM10) | Timer erst nach dem Body-Lesen löschen; `options.num_predict` setzen |
| N5 | Niedrig | `src/app/api/invoices/[id]/preview/route.ts:33` | Signed URL mit Default-TTL **300 s**, beim Download sind es 60 s | Längeres Fenster für einen abgegriffenen Bearer-Link | TTL explizit auf 60 s |
| N6 | Hinweis | gesamte App | Kein Logging sicherheitsrelevanter Ereignisse (401/403-Häufung, fehlgeschlagene Logins, abgelehnte Gates) und keine Alarme | Ein laufender Angriff fällt nicht auf | Strukturierter Log ohne PII nach dem Muster von `import/log.ts`; Alarmierung mit Spec 16 (Deployment) |
| N7 | Hinweis | Arbeitsverzeichnis | Eine Sicherungskopie einer Umgebungsdatei der gehosteten Instanz liegt neben der aktiven | Ignoriert per `.gitignore`, aber eine zweite Kopie eines Secrets mehr, als nötig ist | Löschen oder in einen Passwortmanager verschieben |

### Weiterhin offen aus dem Audit 30.10.2026
F1 (CSP `'unsafe-inline'`), R1 (`FORCE ROW LEVEL SECURITY`), R2 (Gate-Vergleich
nicht laufzeitkonstant), R3 (Org-Konsistenz Kind/Eltern) und die
**externe Gegenlese** (Codex, frühestens ab 19.11.2026). Unverändert gültig.

---

## D — Was geprüft wurde und gehalten hat

| Checklisten-Punkt | Ergebnis |
|---|---|
| 1.2/1.6 LLM-Output | zod-validiert, nie in SQL, Shell, Pfad oder HTML. Kein `dangerouslySetInnerHTML`, kein `eval` im ganzen `src/` |
| 1.4 Tools/Excessive Agency | N/A in der App (keine Tools). Siehe M3 für den Entwickler-Agenten |
| 4.1 SQL-Konkatenation | keine Raw-Query-API, kein `EXECUTE … \|\|` gefunden |
| 4.2 PostgREST-Filter | Alle `.or()`-Stellen sind sauber: Freitextsuche über `quoteForOr` und `likePattern` maskiert, Lieferantenschlüssel per `quote()`, Nummer auf `[0-9A-Z]` normalisiert, Datum neu formatiert. Davor steht immer ein `.eq("organization_id")` |
| 5.1 Keys | kein `service_role` in `src/`, keiner in der Git-Historie (Mustersuche über alle Commits: `sb_secret_`, JWT, `sk-ant-`, Private Keys, AWS, GitHub-Tokens: 0 Treffer). Keine Umgebungsdatei je committet |
| 5.2 RLS | Instanz: **keine** Tabelle in `public`/`storage` ohne RLS, kein `using(true)`, kein `auth.role()`, kein `user_metadata`, keine UPDATE-Policy ohne `with check` |
| 5.3 Definer | alle mit `search_path`. Keine für `anon` ausführbar. Alle 17 für `authenticated` ausführbaren Funktionen prüfen Mitgliedschaft; 13 zusätzlich das Gate-Secret. Worker-Funktionen (`claim_import_job`, `persist_incoming_extraction`) sind für Clients gesperrt. Views: keine ohne `security_invoker` |
| 5.4 Storage/Edge | Bucket privat, Größen- und MIME-Grenze; keine Edge Functions |
| 6 Zugriffskontrolle | Alle 16 API-Routen prüfen Sitzung und Mandant selbst, nicht nur im Proxy. Alle Server Actions gehen über einen Kontext-Helfer mit `getClaims()`/`getUser()` und `getActiveOrg()`. IDs werden per UUID-Regex geprüft. Der Mandant kommt aus der Session; das Cookie `active_org` kann nur zwischen eigenen Mitgliedschaften wählen. `getSession()` wird nur für die Realtime-Token-Weitergabe benutzt, mit Begründung |
| 7 Web-Klassiker | Open Redirect gehärtet (`safe-next.ts`); SSRF: kein `fetch` auf nutzergesteuerte URLs (Ollama- und Validator-URL kommen aus der Konfiguration); `execFile` ohne Shell; Upload am Inhalt geprüft (Audit 30.10.) |
| 8 Konfiguration | `.gitignore` deckt Umgebungs-, Schlüssel- und MCP-Dateien ab. Security-Header + CSP in Produktion. Cookies `httpOnly`, `SameSite=Lax`, `Secure` in Produktion. Keine Production-Source-Maps. Kein CORS-Wildcard |
| 9 CI | `npm ci`, Actions per SHA gepinnt, `permissions: contents: read`, keine Repository-Secrets, Downloads der Validatoren mit SHA-256 geprüft |
| 10 Fehler | fail-closed an Karenzsperre, Rate-Limit und Mandantenauflösung (503 statt Durchlassen). Fehlermeldungen gemappt, keine rohen DB-Texte |
| 11 KI-Code-Muster | kein `TODO`/`FIXME`/`@ts-ignore`/`as any` in `src/` oder `worker/`; kein per `NODE_ENV` umgangener Check außer den begründeten (CSP und `Secure` nur in Produktion, Host-Fallback nur in Entwicklung) |

---

## E — Nicht prüfbar (manuelle To-dos)

1. **Supabase-Auth-Dashboard:** E-Mail-Bestätigung an? Redirect-Allowlist eng? Auth-Rate-Limits? MFA? (betrifft M1 und N3)
2. **Inhalt von `.mcp.json`:** für den Agenten gesperrt (Hook). Manuell prüfen: Versionen gepinnt, kein `npx -y …@latest`, Supabase-MCP `--read-only` und auf welches Projekt
3. **Ollama-Bindung:** lauscht er nur auf `127.0.0.1:11434`? (`OLLAMA_HOST` nicht gesetzt?)
4. **Produktion/Vercel:** nicht deployt (Spec 16 zurückgestellt). Header, Env-Trennung und Monitoring erst dann prüfbar
5. **Storage-Policy-Körper** im Detail (hier nur Namen und Rollen gelesen); Laufzeittest mit zwei Mandanten über die Storage-API
6. **Externe Gegenlese** der Definer-Funktionen (R1, Codex ab 19.11.2026)
7. **Dynamischer Test** (laufende Instanz angreifen): bewusst nicht gemacht

### Reihenfolge
1. K1 + H1 + H2: ein Abhängigkeits-PR (Next ≥16.4.5, zod ≥4.6.6, `shadcn` → dev), danach `rules/verification.md` komplett
2. Dashboard: Leaked Password Protection an; Punkte aus E1
3. M2: Default-Privilegien-Migration + SQL-Test
4. M1/N2: Auth-Drosselung + CAPTCHA
5. M4: Befund „neuer Lieferant / unbestätigte Bankverbindung“ (eigener Spec)
6. M3: MCP auf read-only umstellen
7. Rest beim nächsten Berühren

---

## F — Referenz für den Security-Review-Skill

Was dieser Durchlauf über die **generische Checkliste** gelernt hat:

### Was N/A war und warum
- **2 Browser-Automation, 1.7 RAG:** gibt es im Produkt nicht. Nur kurz als N/A begründen. Aber prüfen, ob Browser-Automation in **Entwickler-Sessions** läuft (hier: ja, Visual Loop). Das gehört dann in die Agenten-Tabelle, nicht ins Produkt.
- **3 MCP-Server:** Die App bindet keine ein. Die MCP-Fläche ist **die Entwicklungsumgebung** (→ M3). Der Skill sollte Produkt-Agenten und Entwickler-Agenten getrennt abfragen.
- **1.4 Tools:** Reine Extraktions-LLMs ohne Tools sind der häufige Fall. Die Trifecta-Frage verlagert sich dann auf „wohin fließt das **Ergebnis**?“.

### Was die Checkliste nicht hatte, das hier gewirkt hat
1. **Fachliche Missbrauchsfälle (Business Logic).** Den wichtigsten neuen Befund (M4, Zahlungsumleitung) findet kein Grep-Muster. Der Skill braucht einen Schritt: „Welche Ausgabe dieser App löst Geld, Verträge oder Rechte aus? Wer kann diese Ausgabe über fremde Eingaben beeinflussen?“ Bei Rechnungs-Apps: IBAN, Empfänger, Beträge. Bei Shops: Preise, Gutscheine. Bei HR: Gehaltsdaten.
2. **Indirekter Trifecta-Kanal.** „Kanal nach außen“ ist nicht nur Netz. Auch **extrahierte Daten, die eine reale Handlung auslösen** (Zahlung, Buchung, Export an Steuerberater), sind ein Kanal.
3. **Plattform-Voreinstellungen** (M2). `pg_default_acl` auf gehostetem Supabase gibt `anon` Rechte auf jede neue Funktion und Tabelle. Prüfen per `select * from pg_default_acl where defaclnamespace='public'::regnamespace`. Zusammen mit **fail-open-Mustern** in SQL (`if auth.uid() is not null and …`) ergibt das latente Lücken.
4. **Auth-Rate-Limits bei serverseitigem Aufruf** (M1). Die Limits des Anbieters gelten pro IP, und die IP ist bei Server Actions die des Servers. Gilt für jede App, die Supabase/Firebase/Auth0-Login über den eigenen Server leitet.
5. **Laufzeit-Kontext der Entwicklung.** K1 ist nur so schwer, weil die App **unter Windows** und mit `next dev` auf allen Schnittstellen läuft. Der Skill sollte fragen: Wo und wie läuft die App heute wirklich (lokal, LAN, Cloud)? Audit-Meldungen danach gewichten.
6. **`npm audit` richtig lesen.** Erst `--omit=dev` (Laufzeit), dann der Rest. CLI-Werkzeuge in `dependencies` (hier `shadcn`) prüfen. Die Fix-Empfehlung von audit (hier „shadcn 1.0.0“ für zod) nicht blind übernehmen.
7. **Unveränderbarkeit / Compliance (GoBD)** als eigener Prüfpunkt: Wird sie in der DB erzwungen (Trigger) oder nur in der App? Hier: DB ✅ (Audit 30.10.).
8. **Vorhandene Reviews einbeziehen.** Erst `references/` lesen und Offenes übernehmen, statt alles neu zu prüfen. Das spart die Hälfte und hält die Befundnummern stabil.
9. **Sperren der Umgebung respektieren.** Hooks verbieten hier Shell-Zugriffe mit `.env`/`.mcp.json`/`process.env` im Befehlstext. Der Skill sollte dafür Grep/Read-Werkzeuge vorsehen, und gesperrte Dateien landen unter „nicht prüfbar“, statt die Sperre zu umgehen.

### Bewährte konkrete Abfragen (Supabase)
```sql
-- RLS aus, Views ohne invoker, Definer ohne search_path, Policies true/auth.role/user_metadata,
-- UPDATE ohne with check, anon-ausführbare Definer, anon-Tabellenrechte — in EINER Abfrage
-- (siehe Verlauf dieses Reviews); dazu:
select * from pg_default_acl where defaclnamespace = 'public'::regnamespace;
select proname, has_function_privilege('anon', oid, 'execute') from pg_proc where prosecdef;
```
Dazu `get_advisors(security)`. Der Advisor findet die für `authenticated`
ausführbaren Definer-Funktionen, aber **nicht** die Default-ACL und nicht das
fail-open-Muster im Funktionskörper.

### Bewährte Git-Historien-Suche (ohne gitleaks)
```
git log --all -p | grep -nE "sb_secret_|sk-ant-|eyJhbGciOi…\.…|BEGIN .*PRIVATE KEY|AKIA…|ghp_…"
git log --all --name-only --pretty=format: | sort -u | grep -E "(^|/)\.[e]nv"
```
