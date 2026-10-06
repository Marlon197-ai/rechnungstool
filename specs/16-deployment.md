# 16 — Deployment (Vercel, Validierungs-Container, Prod-Supabase)

**Status:** ⏸️ zurückgestellt — das Projekt wird vorerst nicht deployt (Entscheidung aus `implementierungsplan.md`). Die Spec steht geschrieben bereit, damit die offenen „→ 15/16"-Verweise aus 02, 06, 07, 10 und 14 ein Ziel haben. — **Review 04.09.2026:** sieben Befunde im Plan (S1–S7) und fünf im Validierungsdienst (V1–V5); V1–V4 und S4 sind im Code behoben, S1–S3 und S5–S7 sind als Akzeptanzkriterien in diese Spec eingezogen. Siehe Nachlese am Ende.

## Ziel
Nach diesem Paket läuft die App unter einer echten URL auf Vercel gegen ein **eigenes Prod-Supabase-Projekt** (EU), der Validierungs-Container läuft auf **Fly.io in der EU** und ist nur mit Token erreichbar, und das KOSIT-/veraPDF-Gate ist auch in Produktion ein Laufzeit-Gate — nicht nur ein CI-Check. Migrationen wandern per CLI aus dem Repo in die Prod-DB, nicht per MCP von Hand. Kein Secret liegt im Client-Bundle.

## Abhängigkeiten
- **Spec 15** (Git, GitHub & CI): Repo, PR-Gate und die Pipeline, an die das Deployment andockt.
- **Spec 07** (Validierungs-Container + Finalisierung): das Dockerfile und der HTTP-Dienst existieren dort bereits lokal; hier werden sie betrieben.
- **Spec 06**: gebündelte Assets (Subset-Schrift, sRGB-ICC-Profil) müssen im Serverless-Bundle landen (`includeFiles`) — der dort notierte offene Punkt wird hier geschlossen.
- **Spec 14**: der zeitgesteuerte Löschlauf und der Runbook-Storage-Schritt brauchen in Produktion einen definierten Ort.

## Out of Scope
- **Eigene Domain, E-Mail-Zustellung (Custom SMTP), Monitoring-/Alerting-Stack** → Backlog bzw. Betrieb. Hier: lauffähiges Deployment, nicht der volle Betriebsapparat.
- **Backup:** war bis zum Review 04.09.2026 hier ausgenommen — zu Unrecht (S1). Der anbieterunabhängige Export der Belege ist jetzt Akzeptanzkriterium; out of scope bleibt allein alles, was darüber hinausgeht (Mehrfach-Ziele, automatisierte Restore-Tests, Aufbewahrungs-Tooling).
- **Der lokale Import-Worker** (Guideline 008): läuft bewusst dort, wo Ollama läuft, und wird nicht deployt. Der Umzug auf einen EU-GPU-Server ist ein eigenes Thema (Backlog).
- **Autoscaling, Mehr-Regionen, Blue/Green** → nein. Ein Solo-MVP.
- **Migration der bestehenden Dev-Daten nach Prod** → nein. Prod startet leer.

## Akzeptanzkriterien

### Prod-Supabase
- [ ] Eigenes Prod-Projekt in der **EU-Region** angelegt (Region dashboard-seitig bestätigt — offener Punkt aus dem 01-Debrief); das bestehende Projekt bleibt Dev.
- [ ] Alle Migrationen aus `supabase/migrations/` per **CLI** (`supabase db push`) angewendet, **nachdem** `list_migrations` gegen die Dateinamen geprüft wurde (Reconciliation-Hinweis aus dem 01-Debrief). Keine Hand-Migration über Dashboard oder MCP gegen Prod.
- [ ] `get_advisors` (security **und** performance) gegen Prod: **keine Findings außerhalb einer benannten Positivliste** (Review 04.09.2026, S3). Die Liste steht in dieser Spec (siehe Nachlese), jeder Eintrag mit einem Satz Begründung; `auth_leaked_password_protection` steht **nicht** darin, sondern ist in Prod eingeschaltet. Ein Finding, das nicht auf der Liste steht, ist ein Fehler — dafür gibt es die Liste.
- [ ] **GoBD-Aufbewahrung überlebt den Anbieter** (Review 04.09.2026, S1): ein wiederkehrender, dokumentierter Export der finalisierten Rechnungen samt Archiv-Artefakten (ZUGFeRD-PDF, XRechnung-XML) aus Supabase heraus an einen Ort, der nicht am selben Konto hängt — plus **eine geübte Wiederherstellung**, bei der ein exportierter Beleg aus dem Export allein rekonstruiert wird. PITR ersetzt das nicht: Sie deckt Tage, die Aufbewahrungspflicht zehn Jahre. Der Weg steht im Runbook.
- [ ] Storage-Bucket samt RLS-Policies in Prod vorhanden; RLS-Trennung mit zwei echten Prod-Konten nachgewiesen (Testkonten danach entfernt).
- [ ] Auth-Konfiguration in Prod gesetzt: Site-URL, Redirect-URLs, „Confirm signup"-Vorlage auf `token_hash` (offener Handoff-Punkt aus dem 02-Changelog-Eintrag).
- [ ] Der zeitgesteuerte Lauf aus 14 ist in Prod aktiv und einmal nachweislich gelaufen.

### Vercel
- [ ] Projekt verbunden, Production-Deploy von `main`, Preview-Deploys pro PR. Der Build nutzt dieselben Schritte wie die CI.
- [ ] Env-Variablen gesetzt und **korrekt getrennt**: `NEXT_PUBLIC_*` nur für die zwei öffentlichen Supabase-Werte; Container-URL und -Token ausschließlich server-side. Nachweis: Suche im ausgelieferten Client-Bundle nach dem Container-Token und dem Service-Role-Key → **null Treffer**.
- [ ] Gebündelte Assets aus 06 (Schrift, ICC-Profil) sind zur Laufzeit vorhanden — nachgewiesen durch eine echte Finalisierung in Produktion, nicht durch einen Blick in die Konfiguration.
- [ ] Geschützte Routen greifen in Produktion (`proxy.ts`-Matrix per curl gegen die Prod-URL, unauth und authed).
- [ ] Node-Runtime-Anforderung von `proxy.ts` (02) ist in Produktion erfüllt.
- [x] **Security-Header sind gesetzt** — **vorgezogen am 06.09.2026** mit dem Spec-03-Review (dort S3, guidelines 026), weil sie eine Repo-Änderung kosten und kein Deployment: CSP, `Strict-Transport-Security`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy` und `frame-ancestors`/`X-Frame-Options` über `headers()` in `next.config.ts`. Gemessen an einer echten Antwort eines lokalen Produktionsservers.
- [ ] **Offen bleibt der Nachweis am Betrieb:** Header einer Prod-Antwort im Debrief, und der PDF-Download funktioniert dort weiterhin. **Lokal belegt am 06.09.2026** (Visual Loop zu Spec 03, Befund V2): Die erste Fassung der CSP hat die Vorschau gebrochen, weil Vorschau und Download mit `307` auf eine signierte Storage-URL weiterleiten; seit `connect-src`/`object-src`/`frame-src` den Supabase-Ursprung zulassen, bettet die Vorschau ein und der Download liefert `200 application/pdf`.
- [ ] **Vercel-Function-Logs enthalten keine PII, keine Beträge, keine Dokumentinhalte** (Review 04.09.2026, S7/V5) — dieselbe Zusage wie für die Container-Logs, geprüft an den Logs eines echten Finalisierungslaufs. Der Anwendungscode hält Namen, Anschriften und Beträge in den Händen, und die Validierungsreports, die er zurückbekommt, tragen den Dokumentinhalt.

### Validierungs-Container (Fly.io, EU)
- [ ] Container aus dem 07er Dockerfile in der Region **fra** deployt, mit Healthcheck; Kaltstart bleibt unter dem Function-Timeout des Finalisierungs-Requests (gemessen, nicht geschätzt) — sonst wird scale-to-zero abgeschaltet und das im Debrief begründet.
- [ ] **Nur über `https` angesprochen** (Review 04.09.2026, S4): `VALIDATOR_URL` in der Vercel-Env beginnt mit `https://`. Erzwungen wird das seit dem Review im Code — `assertSecureValidatorUrl` lässt Klartext nur gegen Loopback zu und wirft sonst `ValidatorUnavailableError`, das Finalisieren bricht also ab, statt das Token im Klartext zu verschicken. Nachweis: ein `http://`-Wert in einer Preview-Umgebung blockiert das Finalisieren.
- [ ] **Nicht ohne Token erreichbar:** Aufruf ohne bzw. mit falschem Bearer-Token → 401, mit gültigem Token → Prüfergebnis. Der Token liegt nur in der Vercel-Server-Env und in den Fly-Secrets, nie im Repo, nie im Client, nie im Log.
- [ ] **Laufzeit-Gate in Produktion belegt:** eine echte Finalisierung in Prod läuft über den deployten Container; eine absichtlich ungültige Rechnung wird in Prod abgelehnt und **verbrennt keine Nummer** (Guideline 009 + Gap-Sicherheit aus 07).
- [ ] Container-Logs enthalten keine PII, keine Beträge, keine Dokumentinhalte. Seit dem Review 04.09.2026 (V4) landen dort dafür die internen Fehlertexte, die vorher in der Antwort standen — Pfade und Kommandozeilen, kein Dokumentinhalt.
- [ ] **Die Auslastungsgrenze ist auf die gewählte Maschine eingestellt** (Review 04.09.2026, V2): `VALIDATOR_MAX_CONCURRENT` passt zu Speicher und CPU der Fly-Maschine, gemessen an einer echten Prüfung — Vorgabe 2. Nachweis: bei Überlast antwortet der Dienst `503` mit `retry-after`, statt in die Speichergrenze zu laufen.

### Übernommen aus 15 (26.08.2026)
- [ ] **Branch-Protection auf `main`**: direkte Pushes blockiert, PR erforderlich, `verify`/`db`/`einvoice-fixtures` als **required checks**. Nachweis: ein direkter Push auf `main` wird abgelehnt. In 15 nicht umsetzbar — GitHub antwortet für ein privates Repo im Free-Plan sowohl bei der klassischen Protection als auch bei Rulesets mit `403: Upgrade to GitHub Pro or make this repository public`. Setzt also ein Konto-Upgrade voraus; solange gilt das Merge-Regime per Konvention, nicht per Sperre.
- [ ] `.env.local.example` existiert mit allen benötigten Variablennamen **ohne Werte**. In 15 offen geblieben, weil der Hook jeden Shell-Befehl mit dem Muster `.env` sperrt. Spätestens hier fällig, weil 16 die Env-Matrix ohnehin auseinandersortiert (Container-URL/-Token server-side, nur zwei `NEXT_PUBLIC_*`).

### Rechtliches und Konten (Review 04.09.2026)
- [ ] **Betroffeneninformation nennt die Schlüsselbildung** (Art. 13/14 DSGVO, nachgetragen am 20.09.2026 mit Spec 18): Die Datenschutzerklärung bzw. Betroffeneninformation muss ausdrücklich sagen, dass aus den Angaben des Rechnungsausstellers ein **Lieferantenschlüssel** gebildet und dauerhaft gespeichert wird — und dass dieser **im Einzelfall die IBAN** ist (`supplierKey()` in `src/lib/incoming/schema.ts`, Kette USt-IdNr. → Steuernummer → IBAN → Firmierung). Anlass: Die IBAN steht damit normalisiert in einer **zweiten** Spalte (`suppliers.supplier_key`, `incoming_invoices.supplier_key`) und nicht nur in `suppliers.iban`. Rechtsgrundlage ist unverändert Art. 6 Abs. 1 lit. b und c DSGVO i. V. m. § 147 AO — offenzulegen ist die Verarbeitung, nicht ihre Zulässigkeit. **Das ist eine Vorbedingung, keine Nacharbeit:** Bis Spec 16 verarbeitet die App keine echten Belege und hat keine Betroffenen; mit dem ersten echten Beleg muss dieser Satz stehen.
- [ ] **Auftragsverarbeitung geregelt, bevor der erste echte Beleg entsteht** (S2): AV-Vertrag nach Art. 28 DSGVO mit **jedem** der drei Verarbeiter (Vercel, Fly.io, Supabase) abgeschlossen und abgelegt; Verzeichnis der Verarbeitungstätigkeiten (Art. 30) geschrieben; die technischen und organisatorischen Maßnahmen (Art. 32) dokumentiert — für das meiste davon gibt es die Belege bereits in 14 (Löschpfad, Karenzfrist, Zugriffsprotokoll) und hier (EU-Region, Verschlüsselung im Transport, Zugriffsbeschränkung). Die EU-Region allein ersetzt keines dieser Papiere. Ablage: `references/dsgvo/`, verlinkt aus dem Runbook.
- [ ] **Zwei-Faktor-Authentifizierung auf allen vier Konten** (S6): GitHub, Vercel, Fly.io, Supabase. Im Solo-Betrieb ist ein übernommenes Konto der wahrscheinlichste Totalschaden — größer als jedes Token im Code, weil daran Quellcode, Deployment, Prüfdienst und die Belege gleichzeitig hängen. Recovery-Codes liegen außerhalb dieser Konten.
- [ ] **Branch-Protection hat ein Datum oder eine Begründung** (S6, aus 15 übernommen): entweder das Konto-Upgrade ist gemacht und die Sperre steht, oder in dieser Spec steht ausdrücklich, dass das Merge-Regime bis auf Weiteres Konvention bleibt — kein drittes „irgendwann".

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

## Nachlese — Review 04.09.2026

Gelesen: diese Spec, `validator/server.mjs`, `validator/Dockerfile`, `src/lib/validation/{index,http}.ts`, `next.config.ts`; dazu `get_advisors` gegen das laufende Projekt. Zwei Ebenen, weil die Spec zurückgestellt ist: **der Plan** (was er zusichert, was er offenlässt) und **die Artefakte, die er betreiben soll** — der Validierungsdienst ist seit dem 27.07.2026 geschrieben, aber nie im Netz gelaufen.

**Was getragen hat.** Kein Start ohne Token (`process.exit(78)`, die anonyme Ausnahme muss ausdrücklich getippt werden), 32-MB-Grenze mit Abbruch schon beim Empfang, 120-s-Timeout je JVM, temporäre Verzeichnisse im `finally` immer entfernt, keine einzige Abhängigkeit. Der Client hat ein Timeout und hält die Container-URL aus Fehlermeldungen heraus. Und es gibt keinen dritten Fall: Fehlt der Validator, bricht die Finalisierung ab, statt ungeprüft durchzulassen.

### Befunde im Plan

**S1 — GoBD-Aufbewahrung hatte im Deployment keinen Platz.** *(hoch)* „Backup-Strategie über den Supabase-Default hinaus" stand unter Out of Scope. Für diese App ist das keine Betriebsfrage, sondern die Kernzusage: Rechnungen sind zehn Jahre aufbewahrungspflichtig und auf DB-Ebene unveränderbar gemacht. **Unveränderbar schützt gegen Änderung, nicht gegen Verlust.** Fällt das Prod-Projekt aus — Kontosperre, Fehlbedienung, Anbieterproblem —, sind alle Belege samt Archiv-Artefakten weg, und PITR über sieben oder dreißig Tage hilft im Jahr drei nicht. Neues Kriterium unter „Prod-Supabase", Out of Scope entsprechend enger gefasst.

**S2 — Auftragsverarbeitung kam nicht vor.** *(hoch)* Die App verarbeitet personenbezogene Daten (Käufernamen, Anschriften, E-Mail-Adressen) und gibt sie an drei Verarbeiter: Vercel, Fly.io, Supabase. Spec 14 nimmt die DSGVO ernst — Löschpfad, Karenzfrist, Runbooks, Zugriffsprotokoll —, und ausgerechnet die Spec, die die Verarbeiter bereitstellt, verlangte weder AV-Vertrag noch Verzeichnis noch dokumentierte TOM. Ohne diese Papiere ist der Betrieb formal rechtswidrig, egal wie sauber der Code ist. Neuer Abschnitt „Rechtliches und Konten".

**S3 — das Advisor-Kriterium war so nicht erfüllbar** *(mittel)* und wäre deshalb beim ersten Lauf aufgeweicht worden. Verlangt war „ohne Findings"; der Advisor meldet gegen Dev heute vier Kategorien, und die meisten davon sind **beabsichtigt**. Die Positivliste, gegen die in Prod geprüft wird:

| Finding | Warum es bleiben darf |
|---|---|
| `private.gate_secrets` — RLS an, keine Policy | genau richtig: niemand außer den `SECURITY DEFINER`-Funktionen soll heran |
| `finalize_invoice`, `cancel_invoice`, `invoice_fingerprint` als `SECURITY DEFINER` für `authenticated` aufrufbar | beabsichtigt — sie **sind** der Gate-Pfad und hängen am Gate-Token |
| `admin_access_log`, `invoice_counters`, `pending_storage_deletions` ohne Policy | beabsichtigt: kein Client-Zugriff vorgesehen |
| `auth_leaked_password_protection` disabled | **kein Freibrief** — in Prod einzuschalten |

Ein Kriterium, das nur durch Wegsehen erfüllbar ist, wird weggesehen. Mit der Liste fällt dafür ein *neues* Finding auf.

**S4 — nichts erzwang `https` zum Container.** *(mittel)* `getValidator()` nahm `VALIDATOR_URL`, wie sie kam; `HttpContainerValidator` hängt das Bearer-Token an jeden Request. Ein versehentliches `http://…` in der Prod-Umgebung hätte das einzige Geheimnis des Dienstes im Klartext durchs Netz geschickt, und **nichts hätte es gemerkt**, weil die Prüfung ja funktioniert. Behoben im Code: `assertSecureValidatorUrl` (`src/lib/validation/index.ts`) lässt `https` durch und Klartext nur gegen Loopback — der Weg, auf dem der Container lokal geprüft wird. Alles andere wirft `ValidatorUnavailableError`, das Finalisieren bricht also ab (fail-closed, `rules/invoicing.md`). `tests/validator-url.test.ts` hält die sechs Fälle fest, die URL selbst steht in keiner Meldung.

**S5 — keine Security-Header geplant.** *(mittel)* `next.config.ts` enthält nur `proxyClientMaxBodySize`, im Projekt gibt es keine `headers()`-Konfiguration. Für eine Anwendung mit Sitzungscookies und PDF-Downloads fehlen CSP, HSTS, `X-Content-Type-Options` und ein Frame-Schutz. Als Kriterium unter „Vercel" aufgenommen — bewusst im Repo statt in einer Anbieter-Einstellung, aus demselben Grund wie `permissions:` im Workflow (S3 aus 15).

**S6 — die Konten selbst waren nicht abgesichert.** *(mittel)* Vier Konten tragen künftig alles: GitHub, Vercel, Fly, Supabase. Kein Kriterium verlangte 2FA. Passend dazu die aus 15 übernommene Branch-Protection, die an einem Konto-Upgrade hängt, das nirgends terminiert ist.

**S7 — Logs nur auf einer Seite geprüft.** *(niedrig–mittel)* „Container-Logs enthalten keine PII" war ein Kriterium; für die Vercel-Function-Logs gab es kein Gegenstück, obwohl dort der Anwendungscode läuft, der Namen und Beträge in den Händen hält.

### Befunde im Dienst — behoben und belegt

**V1 — der Token-Vergleich war nicht konstantzeitig.** *(mittel)* `req.headers.authorization !== \`Bearer ${TOKEN}\`` bricht beim ersten abweichenden Zeichen ab. Über ein Netz ist das schwer auszunutzen, aber dieses Token ist die **einzige** Schutzschicht eines öffentlich erreichbaren Dienstes. Jetzt `timingSafeEqual` über die SHA-256-Abdrücke — über den Hash, damit beide Seiten immer gleich lang sind und auch die Länge des mitgeschickten Headers nichts verrät.

**V2 — kein Limit für gleichzeitige Prüfungen.** *(mittel)* Jeder authentifizierte Request startete eine JVM mit bis zu 120 s Laufzeit und 32 MB Eingabe, ohne Obergrenze für parallele Läufe. Auf einer kleinen Fly-Maschine genügen wenige gleichzeitige Finalisierungen für die Speichergrenze — und ein toter Container blockiert per Entwurf **jede** Finalisierung. `VALIDATOR_MAX_CONCURRENT` (Vorgabe 2) antwortet bei Überlast mit `503` und `retry-after`, und zwar **bevor** der Body gelesen wird: Wer abgewiesen wird, soll nicht erst 32 MB durch den Speicher schicken.

**V3 — `EXPECTED_SCENARIO[profile]` las einen Fremdstring als Objektschlüssel.** *(niedrig)* `?profile=__proto__` lieferte kein `undefined`, sondern ein Objekt, und die Meldung wurde unsinnig („erwartet war [object Object]"). Fail-closed war es schon vorher — der Beleg galt als ungültig —, deshalb niedrig. Jetzt `Object.hasOwn`.

**V4 — Fehlerantworten trugen interne Details nach außen.** *(niedrig)* `veraPDF lieferte keinen Bericht: ${error.message}` und der 500er-Zweig gaben Node-Fehlertexte weiter, in denen Programmpfade und die vollständige Kommandozeile stehen. Der Aufrufer ist authentifiziert, aber die Meldung wandert weiter in die App-Logs. Grund jetzt nur noch ins Container-Log, nach außen ein Satz.

**V5 — Beobachtung, kein Fehler:** Die zurückgegebenen KoSIT- und Mustang-Reports enthalten Dokumentinhalte. Der Container selbst loggt sie nicht (richtig so) — aber alles, was die App damit tut, unterliegt „keine PII in Logs". Genau dafür gibt es jetzt das Kriterium aus S7.

**Belegt** (`node validator/server.mjs` lokal, Java absichtlich fehlend): `/health` ohne Token erreichbar; falscher Token, **gleich langer** falscher Token und fehlender Header je `401`; richtiger Token kommt durch; unbekannter `/validate/`-Pfad `404`; bei `VALIDATOR_MAX_CONCURRENT=1` liefert die zweite gleichzeitige Prüfung `503` mit `retry-after: 5`; `?profile=__proto__` ohne „[object Object]"; keine Pfade und kein Kommandozeilenname in einer Antwort. Dazu `npm test` mit `tests/validator-url.test.ts`.

**Die Reihenfolge, die daraus folgt:** S1 und S2 sind keine Härtungen, sondern **Voraussetzungen**. Ohne AV-Verträge darf die App nicht produktiv laufen, und ohne Aufbewahrungskonzept verspricht sie eine GoBD-Konformität, die sie im Ernstfall nicht halten kann. Alles andere sind Verbesserungen an einem im Kern vernünftigen Plan.

## Debrief
_Nach Abschluss ausfüllen._ Was hat länger gedauert als gedacht, welche Annahme war falsch, was gehört daraus in `learning.md` oder `guidelines.md`?
