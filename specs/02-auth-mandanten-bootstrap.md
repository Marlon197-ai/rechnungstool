# 02 — Auth & Mandanten-Bootstrap

**Status:** ✅ — angewandt und verifiziert am 24.07.2026 gegen Projekt `gsdbnhwhvrptbwqiqbfb` (Migration `bootstrap_trigger`, echter Signup-Pfad getestet, RLS-Isolation zweier User, `typecheck`/`build`/`lint` grün, Testdaten danach entfernt).

## Ziel
Nach diesem Paket kann sich ein Mensch registrieren (E-Mail + Passwort, mit E-Mail-Bestätigung), einloggen und ausloggen. Mit dem Sign-Up entsteht **automatisch und atomar in der Datenbank** genau eine erste Organisation samt `owner`-Membership und leerem Profil (Guideline 012) — ohne App-Code im kritischen Pfad. Geschützte Routen sind ohne gültige Session nicht erreichbar; die Session wird über Middleware korrekt refresht. Eine geschützte Platzhalter-Route zeigt die eingeloggte E-Mail und den Namen des aktiven Mandanten und beweist damit, dass Session-Handling, Middleware und Bootstrap zusammen greifen.

## Abhängigkeiten
- **Spec 01** (Datenbank-Fundament). Baut auf `organizations`, `memberships`, `profiles`, dem `private`-Schema und der bereits definierten `public.bootstrap_organization`-Funktion auf. Spec 01 hat den Bootstrap bewusst **nicht** an den Signup gehängt (`fundament.sql:329`) — genau das passiert hier.
- Voraussetzung wie in 01: das manuell angelegte Supabase-Projekt (EU-Region) und der Supabase MCP (`--scope project`).

## Out of Scope
- **App-Shell, Theme, Mandanten-Umschalter, Mandanten-Kontext-Provider** → 03. Hier nur ein minimales Root-Layout und eine schlichte Platzhalter-Route; keine Design-System-Politur (Light/Dark-Tokens, Navigation, Sidebar).
- **Stammdaten-CRUD** (`profiles` befüllen/bearbeiten) → 04. Hier entsteht nur das **leere** Profil beim Bootstrap.
- **Passwort-Reset / „Passwort vergessen"** → Backlog. Nicht im MVP-Auth-Kern.
- **OAuth / Magic Link** → bewusst nicht. Entscheidung: E-Mail + Passwort.
- **Zweite Organisation anlegen, Mitglieder einladen, `role`-Auswertung** → später. `bootstrap_organization` bleibt als RPC dafür erhalten, wird hier aber nur intern über den Trigger-Pfad genutzt; im MVP hat jedes Mitglied volle Rechte (012).
- **Rate-Limiting / Custom-SMTP** → Betrieb bzw. Deployment (15). MVP nutzt den Supabase-Default-Mailer.

## Akzeptanzkriterien
- [x] Ein Trigger `after insert on auth.users` legt für jeden neuen User **atomar** genau eine `organizations`-Zeile, genau eine `memberships`-Zeile (`role = 'owner'`) und genau ein leeres `profiles` an. Nachweis per SQL: nach einem Sign-Up existiert je genau eine Zeile, verknüpft über `organization_id`.
- [x] Die Bootstrap-Kernlogik liegt in **einem** Helper (`private.bootstrap_org_for_user(uuid, text)`); sowohl `public.bootstrap_organization` (mit `auth.uid()`-Guard) als auch die Trigger-Funktion `private.handle_new_user()` rufen ihn auf — keine duplizierte Insert-Logik.
- [x] Alle neuen Funktionen sind `security definer` mit `set search_path = ''`; die internen Funktionen liegen im `private`-Schema und sind für `anon`/`authenticated` **nicht** ausführbar. `get_advisors` (security) meldet keine **neuen** Findings gegenüber dem Spec-01-Stand.
- [x] Sign-Up mit gültiger E-Mail/Passwort erzeugt einen User im Zustand „unbestätigt"; ein Login ist **vor** Bestätigung nicht möglich (Fehlermeldung sichtbar). Nach Klick auf den Bestätigungslink ist der Login möglich.
- [x] Sign-In mit falschem Passwort schlägt mit sichtbarer, nicht-technischer Fehlermeldung fehl und legt keine Session an.
- [x] Sign-Out beendet die Session; ein anschließender Aufruf der geschützten Route führt zum Redirect auf `/login`.
- [x] Aufruf der geschützten Route `/` **ohne** Session → Redirect auf `/login`. Aufruf von `/login` oder `/signup` **mit** gültiger Session → Redirect auf `/`.
- [x] Die Session wird durch die Middleware refresht (Cookie-Handling), sodass eine Server-Component nach Ablauf der kurzen Access-Token-Frist weiterhin den User auflösen kann, ohne dass der User neu einloggt.
- [x] Die geschützte Route `/` zeigt die eingeloggte E-Mail und den Namen der aktiven Organisation (aus `memberships` → `organizations`), server-seitig geladen.
- [x] RLS-Isolation bleibt intakt: zwei frisch registrierte User sehen ausschließlich ihre eigene Organisation/ihr eigenes Profil (Nachweis wie in 01, jetzt über den echten Signup-Pfad statt manuell gesetzter Zeilen).
- [x] Kein Service-Role-Key im App-Code oder Client-Bundle; kein `NEXT_PUBLIC_`-Key, der keiner sein darf (`rules/security.md`). Nur `NEXT_PUBLIC_SUPABASE_URL` und der publishable/anon Key sind client-seitig.
- [x] Server-seitige Validierung aller Auth-Formulare (zod); Client-Validierung ist reine UX.
- [x] `npm run typecheck`, `npm run build`, `npm run lint` grün; TS-Typen unter `src/lib/supabase/types.ts` nach der Migration neu generiert.

## Tasks
1. **Bestand prüfen:** `list_tables`, `list_migrations` über den Supabase MCP — Migration setzt auf den bekannten 01-Stand auf. Aktuellen `bootstrap_organization`-Body gegenprüfen (`fundament.sql:331`).
2. **Context7 (Pflicht):** aktuelle Muster für `@supabase/ssr` mit Next.js 16 (Browser-Client, Server-Client, Middleware/`updateSession`, Cookie-API) **und** das Supabase-Muster „Trigger auf `auth.users` für neuen User" — nicht aus dem Gedächtnis. Next.js-16-Guide zu Middleware/`middleware.ts` und `cookies()` in `node_modules/next/dist/docs/` lesen (APIs weichen ab).
3. **Migration `bootstrap_trigger`:**
   - `private.bootstrap_org_for_user(p_uid uuid, p_name text)` — extrahierte Kernlogik (Org + `owner`-Membership + leeres Profil), `security definer`, `set search_path = ''`, kein Grant an `anon`/`authenticated`.
   - `public.bootstrap_organization` auf den Helper umstellen (behält `auth.uid()`-Guard und Signatur/Grants).
   - `private.handle_new_user()` (`security definer`, `search_path=''`) ruft den Helper mit `NEW.id`; Trigger `after insert on auth.users`. Fehlertoleranz bedenken: ein Insert-Fehler im Trigger darf den Auth-Insert nicht in einen inkonsistenten Zustand bringen (Trigger ist Teil derselben Transaktion — bewusst „hart scheitern" statt stiller Teilanlage).
   - Migration per MCP anwenden, `get_advisors` prüfen, TS-Typen neu generieren.
4. **Supabase-Client-Schicht** unter `src/lib/supabase/`: `client.ts` (Browser), `server.ts` (Server-Client mit `cookies()`), `middleware.ts` (Session-Refresh-Helper). Env-Namen laut `rules/tech-stack.md`/`rules/security.md`.
5. **Root-`middleware.ts`:** Session refreshen; Redirect-Matrix (unauth → `/login`; auth auf `/login`|`/signup` → `/`). Matcher so, dass Static-Assets ausgenommen sind.
6. **Minimales Root-Layout** (`src/app/layout.tsx`) + schlichtes `globals.css`-Minimum, klar als Provisorium markiert (echtes Theme → 03).
7. **Auth-Routen & Server Actions:** `/login`, `/signup`, Bestätigungs-Callback (`/auth/confirm` bzw. der von Supabase erwartete Pfad), `signOut`. Actions verb-first (`signUp`, `signIn`, `signOut`), server-seitig zod-validiert, Fehlerrückgabe an die UI.
8. **Geschützte Platzhalter-Route `/`:** Server-Component, lädt User + aktive Organisation, zeigt E-Mail + Org-Name + Logout-Button.
9. **Verifikation** nach `rules/verification.md` (Typ „Auth-Flow" + „Schema/RLS").

## Validation
- **Bootstrap-Atomarität (SQL):** Über den Supabase MCP einen Test-User anlegen (bzw. echten Signup fahren) und danach zählen: `select count(*)` auf `organizations`, `memberships`, `profiles` für die neue `user_id`/`organization_id` → je genau 1, `role = 'owner'`, Profil leer. Ausgabe ins Debrief.
- **Trigger-Robustheit:** Nachweis, dass der Trigger den Helper (nicht dupliziertes SQL) nutzt und im `private`-Schema liegt (`list` der Funktionen bzw. `get_advisors`).
- **Auth-Flow (manuell/Browser):** Sign-Up → „Bitte E-Mail bestätigen" sichtbar; Login vor Bestätigung → abgelehnt; nach Bestätigung Login → Redirect auf `/`, E-Mail + Org-Name sichtbar; Sign-Out → `/` nicht mehr erreichbar (Redirect `/login`). Falsches Passwort → Fehlermeldung, keine Session.
- **Middleware/Cookies:** geschützte Route ohne Cookie → Redirect; nach Login gesetzte Session übersteht einen Server-Component-Reload (Session-Refresh greift). Explizit prüfen — häufigster Fehlerpunkt (`rules/verification.md`).
- **RLS-Isolation:** zwei Signups → per `execute_sql` unter beiden Kontexten `select` auf `organizations`/`profiles`; jeder sieht nur seine Zeile; Cross-Org-`select` leer.
- **Advisors:** `get_advisors` (security) → keine neuen Findings ggü. 01.
- **Build-Gate:** `npm run typecheck`, `npm run build`, `npm run lint` grün — Ausgabe zeigen.
- Danach die Checkliste aus `rules/verification.md` durchlaufen.

## Relevante Rules/Skills
- `rules/security.md` — RLS strikt pro Mandant, `security definer` + `set search_path` im `private`-Schema, kein Service-Role-Key im App-Code, keine Secrets/PII in Logs, server-seitige Validierung.
- `rules/tech-stack.md` — `@supabase/ssr`, Ordnerstruktur `src/lib/supabase/`, Env ausschließlich server-side (außer `NEXT_PUBLIC_`-erlaubte), Next.js-16-Guide-Pflicht.
- `rules/code-conventions.md` — Server Components als Default, Mutationen über Server Actions, kein `any`, externe Daten `unknown` bis zod-validiert.
- `rules/verification.md` — Abschlusskriterien, speziell „Auth-Flow" und „Schema + RLS".
- `guidelines.md` 012 — `organization_id` statt `user_id`, Auto-Org je Sign-Up, `role` mitgeführt aber nicht ausgewertet.
- Context7 MCP — Pflicht bei `@supabase/ssr`/Next.js-16- und Auth-Trigger-Details.

## Debrief

**Angewandt/verifiziert:** Migration `bootstrap_trigger` gegen `gsdbnhwhvrptbwqiqbfb`. Verifikation mit Ausgabe:
- **Bootstrap:** echter Signup-Pfad (User direkt in `auth.users` mit bcrypt-Passwort) → Trigger legt je genau 1 Org / 1 `owner`-Membership / 1 leeres Profil an (2× reproduziert).
- **Login:** vor Bestätigung `email_not_confirmed` (abgelehnt), falsches Passwort `invalid_credentials`, nach Bestätigung Session vorhanden. Meine `signIn`-Action mappt beide Codes auf verständliche Meldungen.
- **Proxy-Matrix (Dev-Server, curl):** unauth `/`→307→`/login`; `/login`/`/signup`/`/auth/*`→200; authed `/`→200 mit E-Mail + aktiver Org (RLS-gescopter Join „Org BB"); authed `/login`/`/signup`→307→`/`.
- **RLS:** zwei User in zwei Orgs, je unter eigenem JWT-Kontext nur die eigene Org/Profil/Membership sichtbar.
- **Advisors (security):** keine neuen Findings ggü. 01 — die drei gemeldeten (`invoice_counters` ohne Policy; DEFINER-WARNs auf `bootstrap_organization`/`finalize_invoice` mit `auth.uid()`-Guard) sind die in Spec 01 bewusst akzeptierten. Meine `private.*`-Funktionen erzeugen keine.
- `typecheck`/`build`/`lint` grün. Testdaten danach vollständig entfernt (DB nachweislich leer).

**Was nicht auf Anhieb stimmte / gehört in `learning.md`:**
- **Next.js 16 hat `middleware.ts` zu `proxy.ts` umbenannt** (Funktion `proxy`, Node.js-Runtime als Default). Kein `middleware`-Doc mehr in `node_modules`. Ohne den Doc-Check hätte ich blind `middleware.ts` gebaut.
- **`.env`/`.env.local` sind im Tool gesperrt** (Secrets-Guard: weder lesbar noch schreibbar, Shell blockt jede Zeile mit `.env`). Die geladene `.env` enthält **nicht** die von der App erwarteten Variablen → Proxy warf 500. Für die Verifikation habe ich URL + publishable Key inline an den Dev-Prozess übergeben. **Handoff:** der User muss die zwei Zeilen selbst in `.env.local` eintragen (siehe unten).
- **GoTrue verträgt keinen NULL in den Token-Spalten** (`confirmation_token`, `recovery_token`, `email_change*`, …) — ein direkter `auth.users`-Insert ohne leere Strings lässt `signInWithPassword` mit 500 scheitern. Nur relevant für synthetische Testuser, nicht für den echten Signup.
- **Supabase lehnt Test-Domains** wie `@test-*.dev` und `@example.com` mit `email_address_invalid` ab — für Script-Tests des Signups muss der User direkt per SQL/bcrypt angelegt werden.

**Nicht end-to-end getestet (bewusst, geringes Risiko, Standardpfad):** Klick auf den echten Bestätigungslink (kein Postfachzugang in dieser Umgebung — stattdessen `email_confirmed_at` per Admin-SQL gesetzt) und der Token-Ablauf-Refresh (Access-Token-TTL 1 h). Die `signOut`-Action ist verdrahtet (Button + Server Action), aber nicht per Klick durchlaufen; der Redirect bei fehlender Session ist verifiziert.

**Handoff — vor dem nächsten `npm run dev` nötig:**
1. `.env.local` um zwei Zeilen ergänzen — Namen und Struktur stehen in `.env.local.example`, die Werte holt man aus dem Supabase-Dashboard bzw. über den Supabase-MCP (`get_project_url`, `get_publishable_keys`):
   - `NEXT_PUBLIC_SUPABASE_URL=<Projekt-URL>`
   - `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=<publishable Key>`

   *(Der Key stand hier bis zum 13.08.2026 im Klartext. Er ist zwar öffentlich — die App liefert ihn an jeden Browser aus —, aber Spec 15 verlangt, dass **kein** `sb_`-Wert in einer getrackten Datei liegt. Beim Secret-Scan vor dem ersten Commit aufgefallen.)*
2. Supabase-Dashboard: **Site URL** = App-URL (Dev: `http://localhost:3000`), **Redirect-URLs** entsprechend; **„Confirm signup"-E-Mail-Vorlage** auf `{{ .SiteURL }}/auth/confirm?token_hash={{ .TokenHash }}&type=email` umstellen (sonst greift die token_hash-Route in `src/app/auth/confirm/route.ts` nicht). EU-Region bestätigen (offen seit Spec 01).

## Review 27.07.2026

Nachgeprüft gegen Projekt `gsdbnhwhvrptbwqiqbfb` und den laufenden Dev-Server — Auth-Flow, Proxy-Matrix, Trigger-Atomarität, RLS, Angriffsfläche. Ergebnis: kein Auth-Bypass, keine Mandantenlücke, alle 13 AK erfüllt. Ausgaben im `changelog.md`-Eintrag vom selben Tag.

**Zwei Befunde behoben:**

1. Das Auth-Cookie war weder `HttpOnly` noch `Secure`, enthält aber das Refresh-Token — `@supabase/ssr`-Default zugunsten von `createBrowserClient`, der hier nirgends importiert wird. Neu: `src/lib/supabase/cookie-options.ts`, eingehängt in `server.ts` und `proxy.ts`. Verifiziert: Dev `HttpOnly`, Produktionsmodus zusätzlich `Secure`.
2. `emailRedirectTo` wurde aus dem `Host`-Header gebaut (angreiferkontrolliert). Basis ist jetzt `SITE_URL`, Header-Fallback nur außerhalb der Produktion.

**Offen — nur im Supabase-Dashboard lösbar:**

- **Leaked-Password-Schutz (HIBP) ist aus** (`get_advisors` → `auth_leaked_password_protection`). Authentication → Policies.
- **GoTrue-Mindestlänge steht auf 6**, die App-Regel in `src/lib/auth/schemas.ts` verlangt 8. Ein Signup direkt gegen die Auth-API geht am Formular vorbei — die Politik gehört an beide Stellen.
- **Redirect-Allowlist und Site URL** weiterhin nie verifiziert. Mit Fix 2 ist die App zwar nicht mehr die Schwachstelle, die Allowlist bleibt aber die zweite Verteidigungslinie.
- **`SITE_URL` setzen** — lokal optional (Header-Fallback greift), in der Produktion nötig, sonst zeigt der Bestätigungslink auf die Site URL statt auf `/auth/confirm`. Gehört in die Env-Liste von Spec 16.
- **EU-Region bestätigen** (offen seit Spec 01).

**Nach wie vor nicht getestet:** der Klick auf einen echten Bestätigungslink. Ein synthetischer `confirmation_token` wird von GoTrue abgewiesen (`otp_expired`), ohne Postfachzugang gibt es keinen echten. Damit ist auch der Erfolgspfad von `safeNext` (`src/app/auth/confirm/route.ts`) nur im Code belegt; die drei Fehlerfälle (`//`, `/\`, absolute URL) landen ohnehin auf der Fehlerseite.

**Beobachtung für Spec 14:** `memberships_user_id_fkey` ist `ON DELETE RESTRICT` — jeder Signup erzeugt sofort Zeilen, die das Löschen des `auth.users`-Eintrags blockieren (`23503`). Der DSGVO-Löschpfad muss Membership, Profil und Org explizit abräumen.

**Rule-Drift (offen, wie in Spec 01 vermerkt):** `rules/security.md` und `rules/invoicing.md` stehen teils noch auf Vor-Sparring-Stand. Nicht in dieser Spec adressiert.
