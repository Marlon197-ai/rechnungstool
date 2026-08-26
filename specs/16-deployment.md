# 16 — Deployment (Vercel, Validierungs-Container, Prod-Supabase)

**Status:** ⏸️ zurückgestellt — das Projekt wird vorerst nicht deployt (Entscheidung aus `implementierungsplan.md`). Die Spec steht geschrieben bereit, damit die offenen „→ 15/16"-Verweise aus 02, 06, 07, 10 und 14 ein Ziel haben.

## Ziel
Nach diesem Paket läuft die App unter einer echten URL auf Vercel gegen ein **eigenes Prod-Supabase-Projekt** (EU), der Validierungs-Container läuft auf **Fly.io in der EU** und ist nur mit Token erreichbar, und das KOSIT-/veraPDF-Gate ist auch in Produktion ein Laufzeit-Gate — nicht nur ein CI-Check. Migrationen wandern per CLI aus dem Repo in die Prod-DB, nicht per MCP von Hand. Kein Secret liegt im Client-Bundle.

## Abhängigkeiten
- **Spec 15** (Git, GitHub & CI): Repo, PR-Gate und die Pipeline, an die das Deployment andockt.
- **Spec 07** (Validierungs-Container + Finalisierung): das Dockerfile und der HTTP-Dienst existieren dort bereits lokal; hier werden sie betrieben.
- **Spec 06**: gebündelte Assets (Subset-Schrift, sRGB-ICC-Profil) müssen im Serverless-Bundle landen (`includeFiles`) — der dort notierte offene Punkt wird hier geschlossen.
- **Spec 14**: der zeitgesteuerte Löschlauf und der Runbook-Storage-Schritt brauchen in Produktion einen definierten Ort.

## Out of Scope
- **Eigene Domain, E-Mail-Zustellung (Custom SMTP), Monitoring-/Alerting-Stack, Backup-Strategie über den Supabase-Default hinaus** → Backlog bzw. Betrieb. Hier: lauffähiges Deployment, nicht der volle Betriebsapparat.
- **Der lokale Import-Worker** (Guideline 008): läuft bewusst dort, wo Ollama läuft, und wird nicht deployt. Der Umzug auf einen EU-GPU-Server ist ein eigenes Thema (Backlog).
- **Autoscaling, Mehr-Regionen, Blue/Green** → nein. Ein Solo-MVP.
- **Migration der bestehenden Dev-Daten nach Prod** → nein. Prod startet leer.

## Akzeptanzkriterien

### Prod-Supabase
- [ ] Eigenes Prod-Projekt in der **EU-Region** angelegt (Region dashboard-seitig bestätigt — offener Punkt aus dem 01-Debrief); das bestehende Projekt bleibt Dev.
- [ ] Alle Migrationen aus `supabase/migrations/` per **CLI** (`supabase db push`) angewendet, **nachdem** `list_migrations` gegen die Dateinamen geprüft wurde (Reconciliation-Hinweis aus dem 01-Debrief). Keine Hand-Migration über Dashboard oder MCP gegen Prod.
- [ ] `get_advisors` (security **und** performance) gegen Prod ohne Findings.
- [ ] Storage-Bucket samt RLS-Policies in Prod vorhanden; RLS-Trennung mit zwei echten Prod-Konten nachgewiesen (Testkonten danach entfernt).
- [ ] Auth-Konfiguration in Prod gesetzt: Site-URL, Redirect-URLs, „Confirm signup"-Vorlage auf `token_hash` (offener Handoff-Punkt aus dem 02-Changelog-Eintrag).
- [ ] Der zeitgesteuerte Lauf aus 14 ist in Prod aktiv und einmal nachweislich gelaufen.

### Vercel
- [ ] Projekt verbunden, Production-Deploy von `main`, Preview-Deploys pro PR. Der Build nutzt dieselben Schritte wie die CI.
- [ ] Env-Variablen gesetzt und **korrekt getrennt**: `NEXT_PUBLIC_*` nur für die zwei öffentlichen Supabase-Werte; Container-URL und -Token ausschließlich server-side. Nachweis: Suche im ausgelieferten Client-Bundle nach dem Container-Token und dem Service-Role-Key → **null Treffer**.
- [ ] Gebündelte Assets aus 06 (Schrift, ICC-Profil) sind zur Laufzeit vorhanden — nachgewiesen durch eine echte Finalisierung in Produktion, nicht durch einen Blick in die Konfiguration.
- [ ] Geschützte Routen greifen in Produktion (`proxy.ts`-Matrix per curl gegen die Prod-URL, unauth und authed).
- [ ] Node-Runtime-Anforderung von `proxy.ts` (02) ist in Produktion erfüllt.

### Validierungs-Container (Fly.io, EU)
- [ ] Container aus dem 07er Dockerfile in der Region **fra** deployt, mit Healthcheck; Kaltstart bleibt unter dem Function-Timeout des Finalisierungs-Requests (gemessen, nicht geschätzt) — sonst wird scale-to-zero abgeschaltet und das im Debrief begründet.
- [ ] **Nicht ohne Token erreichbar:** Aufruf ohne bzw. mit falschem Bearer-Token → 401, mit gültigem Token → Prüfergebnis. Der Token liegt nur in der Vercel-Server-Env und in den Fly-Secrets, nie im Repo, nie im Client, nie im Log.
- [ ] **Laufzeit-Gate in Produktion belegt:** eine echte Finalisierung in Prod läuft über den deployten Container; eine absichtlich ungültige Rechnung wird in Prod abgelehnt und **verbrennt keine Nummer** (Guideline 009 + Gap-Sicherheit aus 07).
- [ ] Container-Logs enthalten keine PII, keine Beträge, keine Dokumentinhalte.

### Übernommen aus 15 (26.08.2026)
- [ ] **Branch-Protection auf `main`**: direkte Pushes blockiert, PR erforderlich, `verify`/`db`/`einvoice-fixtures` als **required checks**. Nachweis: ein direkter Push auf `main` wird abgelehnt. In 15 nicht umsetzbar — GitHub antwortet für ein privates Repo im Free-Plan sowohl bei der klassischen Protection als auch bei Rulesets mit `403: Upgrade to GitHub Pro or make this repository public`. Setzt also ein Konto-Upgrade voraus; solange gilt das Merge-Regime per Konvention, nicht per Sperre.
- [ ] `.env.local.example` existiert mit allen benötigten Variablennamen **ohne Werte**. In 15 offen geblieben, weil der Hook jeden Shell-Befehl mit dem Muster `.env` sperrt. Spätestens hier fällig, weil 16 die Env-Matrix ohnehin auseinandersortiert (Container-URL/-Token server-side, nur zwei `NEXT_PUBLIC_*`).

### Übergreifend
- [ ] Ein **Runbook** `references/runbooks/deployment.md`: Erst-Setup, Migrationspfad, Secret-Rotation, Rollback (Vercel-Redeploy + Fly-Release), Was-wenn-Container-tot (Finalisieren blockiert — bewusst, kein Bypass).
- [ ] `rules/tech-stack.md` und `README.md` beschreiben den Prod-Stand: was wo läuft, welche Env-Variable wohin gehört.
- [ ] Die CI aus 15 bleibt Merge-Gate; das Deployment hängt an `main`, nicht an einem manuellen Schritt.

## Tasks
1. **Context7 (Pflicht):** Vercel-Env-/Runtime-Konfiguration für Next.js 16 inkl. `includeFiles` für gebündelte Assets und Node-Runtime im Proxy; Fly.io-Deployment eines Java-Dienstes (Region, Secrets, scale-to-zero, Healthcheck); `supabase db push` gegen ein Prod-Projekt inkl. Migrations-Reconciliation. Nichts aus dem Gedächtnis.
2. **Prod-Supabase** anlegen (EU bestätigen), Migrationen per CLI pushen, Advisors prüfen, Storage + Auth konfigurieren.
3. **Fly.io**: `fly.toml`, Secrets, Deploy, Healthcheck, Token-Schutz, Kaltstart messen.
4. **Vercel**: Projekt verbinden, Env-Matrix setzen, `includeFiles` konfigurieren, Deploy, Client-Bundle auf Secrets absuchen.
5. **Prod-Durchstich:** Konto anlegen → Stammdaten → Rechnung → Finalisierung über den echten Container → Download. Danach Testdaten entfernen.
6. **Runbook + Doku** schreiben, `implementierungsplan.md` und `changelog.md` nachziehen.
7. **Verifikation** nach `rules/verification.md`, Typ „Deployment" (+ „Schema/RLS" gegen Prod).

## Validation
- **Migrationen:** `list_migrations` vor dem Push gegen die Dateinamen; nach dem Push Schema-Diff Dev↔Prod leer.
- **Secret-Leck-Test:** ausgeliefertes Client-Bundle nach Container-Token, Service-Role-Key und Ollama-URL durchsuchen → null Treffer (Ausgabe zeigen).
- **Container:** ohne Token → 401; mit Token → `{valid:true}` für eine gültige Fixture, `{valid:false}` + Report für eine kaputte. Kaltstartzeit gemessen und notiert.
- **Prod-Durchstich:** echte Rechnung finalisieren → KoSIT-/veraPDF-Report aus dem **deployten** Container zeigen, Artefakte im Prod-Storage, Nummer gapless.
- **Gap-Sicherheit in Prod:** ungültige Rechnung → Abbruch, Zähler unverändert.
- **Routen-Schutz:** curl-Matrix gegen die Prod-URL (unauth/authed).
- **RLS in Prod:** zwei Konten, kein Cross-Access; Testkonten danach entfernt.
- **Rollback geübt:** ein Redeploy der Vorversion auf Vercel und ein Fly-Release-Rollback einmal ausgeführt.
- Danach die Checkliste aus `rules/verification.md` durchlaufen.

## Relevante Rules/Skills
- `rules/security.md` — Secrets ausschließlich server-side, kein Service-Role-Key im App-Code, Container nicht öffentlich ohne Token, EU-Region, keine PII/Beträge in Logs.
- `rules/invoicing.md` — KOSIT bleibt Laufzeit-Gate ohne Bypass; ein toter Container blockiert das Finalisieren, statt es durchzulassen.
- `rules/verification.md` — Typ „Deployment": Build grün, Env gesetzt, geschützte Routen greifen, keine Secrets im Client-Bundle.
- `rules/tech-stack.md` — Stack und Env-Regeln, hier um den Prod-Stand zu ergänzen.
- `guidelines.md` 009 (Validierungs-Container als Runtime-Gate), **021** (Fly.io/EU + Token, getrenntes Prod-Projekt, Aufteilung 15/16), 001 (Stack), 008 (Worker bleibt lokal), 015/020 (Löschlauf in Prod).
- Context7 MCP — Pflicht bei Vercel-Konfiguration, Fly.io, Supabase-CLI gegen Prod.

## Debrief
_Nach Abschluss ausfüllen._ Was hat länger gedauert als gedacht, welche Annahme war falsch, was gehört daraus in `learning.md` oder `guidelines.md`?
