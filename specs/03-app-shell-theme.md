# 03 — App-Shell, Theme & Mandanten-Kontext

**Status:** ✅ — verifiziert am 26.07.2026. **Review 06.09.2026:** fünf Befunde (S1–S5) im Code, zwei weitere (V1, V2) im nachgezogenen Visual Loop — alle am selben Tag behoben und belegt. Nachlese am Ende.

**Gebaut:** shadcn (`radix-nova`, Radix-Basis, Lucide) initialisiert; `globals.css` mit Token-Set Light+Dark und `@theme`-Mapping inkl. projektspezifischer Tokens (Flächen 1–3, Final-Messing, Dokumentblatt, Inset-Ring, `ease-standard`, `--radius: 8px`); Fonts Inter + JetBrains Mono über `next/font`; `ThemeProvider` (next-themes, Default Dark, `enableSystem={false}`, `suppressHydrationWarning`) + Umschalter; `getActiveOrg()` in `src/lib/tenant/active-org.ts`; App-Shell `(app)/layout.tsx` mit Sidebar, Header (Mandant + Toggle + Nutzer-Menü mit Abmelden) und Fallback ohne Membership; vier Platzhalter-Routen mit je eigenem Empty State; `/` → `/dashboard`; `DocumentSheet`-Primitive mit Beispiel auf dem Dashboard; Auth-Seiten auf das Theme gehoben.

**Verifiziert:** `npm run typecheck`, `npm run lint`, `npm run build` grün (Build-Ausgabe zeigt alle Routen); Auth-Guard headless geprüft — `/dashboard` ohne Session → 307 auf `/login`, `/login` → 200.

**Visual Verification (26.07.2026, `browser-use --headed`, Light + Dark):** Shell mit Sidebar und Header, Navigation in Default/Hover/Fokus/aktiv, Nutzer-Menü offen, alle vier Empty States, `DocumentSheet` mit `tabular-nums`-Beträgen und Stripe-Schatten. Theme-Umschalter wechselt App-weit; der Klassenwechsel passiert über ein synchrones Inline-Script vor dem ersten Paint (im ausgelieferten HTML verifiziert), deshalb kein Theme-Flash. Radien, Rahmen und Inset-Ringe entsprechen `rules/design-system.md`.

**Nachtrag zum tweakcn-Export:** eingezogen am 26.07.2026, selektiv statt 1:1 — der Export kennt die Projekt-Tokens nicht und liefert im Light Mode unsichtbare Flächen (guidelines 022). Rohexport unter `references/tweakcn-export.css`, Token-Tabellen in `rules/design-system.md` nachgezogen. Der Interaktiv-Akzent ist damit Petrol/Cyan statt Indigo; Messing als Final-Siegel bleibt.

**Ein Befund, nicht behoben:** Die Sidebar scrollt auf langen Seiten mit aus dem Bild. Kein Verstoß gegen das Design-System, deshalb in `backlog.md` statt hier.

## Ziel
Nach diesem Paket hat die App ihre visuelle Identität und ihr Grundgerüst: das in `rules/design-system.md` festgelegte Theme liegt als Single Source in `globals.css` (dunkle Arbeitsfläche, gedämpftes Indigo als Interaktiv-Akzent, Messing als Final-Siegel), Light **und** Dark werden gleichzeitig gebaut und sind per Umschalter wählbar (Default Dark). Eingeloggte Nutzer sehen eine App-Shell mit Seitennavigation, Header mit der aktiven Organisation und Nutzer-/Logout-Menü; die künftigen Bereiche (Dashboard, Rechnungen, Umsatz, Stammdaten) existieren als navigierbare Platzhalter mit sauberen Empty States. Die aktive Organisation wird server-seitig aufgelöst und ist die eine Stelle, gegen die alle folgenden Features arbeiten.

## Abhängigkeiten
- **Spec 02** (Auth & Mandanten-Bootstrap). Die Shell ist nur für eingeloggte Nutzer erreichbar (Proxy-Schutz aus 02), und der Mandanten-Kontext liest die beim Signup angelegte `owner`-Membership.
- **Manueller Input vor dem Build:** Das Theme wird laut `rules/design-system.md` visuell auf [tweakcn.com](https://tweakcn.com) gebaut (Basis: die Farb-Tokens in `rules/design-system.md`) und als CSS-Variablen exportiert. Dieser Export ist Voraussetzung für Task 3; bis er vorliegt, wird nicht mit Platzhalter-Hex gearbeitet.

## Out of Scope
- **Echte Feature-Inhalte** der Bereiche → jeweils eigene Spec: Rechnungsliste/Detail/Export (09), Dashboard & Umsatz-Chart (12), Verkäufer-Stammdaten-CRUD (04). Hier nur navigierbare Platzhalter mit Empty State, keine Daten, keine Tabellen, kein Chart.
- **Sichtbarer Mandanten-Umschalter, Org-Anlage, Umbenennen, Einladungen, `role`-Auswertung** → später (Guideline 012: der Umschalter ist die *letzte* UI-Arbeit). Hier nur server-seitige Auflösung der aktiven Org + Anzeige; der Cookie-Override wird vorbereitet, aber ohne UI zum Setzen.
- **Der reale Dokument-Layer** (helles Blatt als Rechnungs-Vorschau/PDF-Layout) → entsteht mit dem Generator/der Detailansicht (06/09). Hier nur das **Primitive** (eine `DocumentSheet`-Komponente + Tokens), an einem Beispiel gezeigt, nicht an echten Rechnungsdaten. Punkt 3 aus `references/design-analysis.md` §5 (Prototyp nötig) wird damit angestoßen, nicht abgeschlossen.
- **Chart-Bibliothek/Design** → 12 (bewusst erst mit echten Daten, `design-analysis.md` §5.2).
- **Passwort-Reset, Konto-Einstellungen** → Backlog.

## Akzeptanzkriterien
- [x] `globals.css` trägt das aus tweakcn exportierte Token-Set für **beide** Modi (Light + Dark), strukturiert nach `rules/design-system.md`: Neutrals (Grund + Flächen 1–3 als halbtransparentes Weiß, kein hartes `#000`/`#fff`), Interaktiv-Akzent (Indigo), Final-Akzent (Messing), Dokument-Blatt. Keine Hex-Werte in Komponenten — nur Tokens.
- [x] Tailwind v4 `@theme`-Mapping bildet die Tokens auf Utilities/shadcn-Variablen ab (`--background`, `--foreground`, `--primary`, `--border`, `--ring`, `--card`, … plus die projektspezifischen Flächen/Akzente). shadcn-Komponenten nutzen dieselben Tokens.
- [x] Theme-Umschalter (next-themes) schaltet App-weit zwischen Light und Dark; Default ist Dark; die Wahl überlebt einen Reload; **kein** Flash of Unstyled/Wrong Theme (SSR-sicher, `suppressHydrationWarning`).
- [x] Fonts via `next/font`: Inter (variabel) für UI, eine Monospace (z. B. Geist Mono/JetBrains Mono) für Rechnungsnummern/IDs. Kein Netzwerk-Font-Flash.
- [x] `tabular-nums`-Utility existiert und ist an einer Beispiel-Zahl nachweislich aktiv (Vorbereitung für Beträge, `rules/design-system.md` harte Regel).
- [x] Radien halten die Norm: 8px Cards/Inputs, 6px Badges/kleine Controls, 12–16px nur große Container/Modals; **kein** `rounded-2xl` an Standard-Elementen.
- [x] Jedes interaktive Element hat sichtbaren Hover **und** `focus-visible`-Ring (tastaturbedienbar); Motion gestaffelt (100–120ms Farbe, 160–200ms Transform) mit dem festgelegten Easing.
- [x] Elevation im Dark Mode über 1px-Inset-Ring statt Schatten; mehrschichtige Schatten nur an schwebenden Ebenen (Dropdown/Menu).
- [x] Die App-Shell rendert für eingeloggte Nutzer: Seitennavigation mit den vier Bereichen, Header mit Namen der aktiven Organisation und einem Nutzer-Menü mit **Abmelden**. Der aktive Navigationseintrag ist visuell markiert.
- [x] Navigation zu `/dashboard`, `/rechnungen`, `/umsatz`, `/stammdaten` funktioniert; jede Route ist eine Platzhalter-Seite mit **eigenem** Empty State (Text + nächste Aktion), nie eine leere Fläche. `/` leitet auf `/dashboard`.
- [x] Die aktive Organisation wird **server-seitig** aufgelöst (kanonisch `resolveActiveOrg()`: gültige `active_org`-Cookie-Wahl, sonst älteste Membership) und im Header angezeigt. Ohne Membership (Grenzfall) sauberer Fallback statt Absturz.
  *Präzisiert im Review 06.09.2026:* Die Auflösung kennt vier Zustände statt `ActiveOrg | null`; Seiten nehmen `requireActiveOrg()`, Route Handler `requireActiveOrgForApi()` — dort ist „kein Mandant" (`409`) etwas anderes als „nicht prüfbar" (`503`) und beides etwas anderes als „nicht angemeldet" (`401`, S2). Die Auswahl selbst ist als reine Funktion herausgezogen und getestet (S5).
- [x] **Ein stillgelegter Mandant ist datenbankseitig verschlossen** (Review 06.09.2026, S1, guidelines 025): `private.is_member()` verlangt `organizations.deleted_at is null`. Vorher stand die Regel allein im TypeScript-Filter der Auflösung — über PostgREST war der Mandant nach dem Löschlauf voll les- und schreibbar.
- [x] **Die Shell liefert Security-Header** (Review 06.09.2026, S3, guidelines 026): `frame-ancestors 'none'`/`X-Frame-Options`, `nosniff`, `Referrer-Policy`, `Permissions-Policy` immer; CSP und HSTS in der Produktion.
- [x] Alle Shell-Routen bleiben ohne Session unerreichbar (Proxy aus 02 greift unverändert; Nachweis: Redirect auf `/login`).
  *Präzisiert im Review 06.09.2026 (S4):* Der Proxy-Matcher nahm jeden Pfad aus, der auf eine Bildendung endete — `/rechnungen/foo.png` lief an ihm vorbei. Jetzt sind nur noch `/_next/` und das Favicon ausgenommen; gemessen antwortet `/rechnungen/foo.png` mit `307` auf `/login`.
- [x] Die Auth-Seiten (`/login`, `/signup`) sind mit dem neuen Theme gestaltet (nicht mehr das Spec-02-Provisorium), aber ohne Shell.
- [x] Visual Verification (Light **und** Dark): Shell, Navigation (Hover/Focus/aktiv), Nutzer-Menü offen, jeder Empty State, das `DocumentSheet`-Primitive. Screenshots gegen `rules/design-system.md` geprüft.
- [x] `npm run typecheck`, `npm run build`, `npm run lint` grün.

## Tasks
1. **shadcn initialisieren:** `npx shadcn@latest init` (Style/Neutral-Basis), `components.json` und `cn`-Util (`clsx` + `tailwind-merge`) anlegen. Die von shadcn generierten Theme-Blöcke werden in Task 3 durch den tweakcn-Export ersetzt, nicht doppelt gepflegt.
2. **Fonts** via `next/font` im Root-Layout einbinden (Inter variabel + Monospace), als CSS-Variablen an `@theme` übergeben.
3. **Theme-Tokens:** den tweakcn-Export (Voraussetzung, s. Abhängigkeiten) nach `globals.css` übernehmen, Light + Dark. `@theme`-Mapping auf Utilities/shadcn-Variablen; projektspezifische Tokens (Flächen 1–3, Final-Messing, Dokument-Blatt, Inset-Ring) ergänzen. Gegen die Tabelle in `rules/design-system.md` abgleichen.
4. **ThemeProvider** (next-themes) im Root-Layout, Default Dark, `suppressHydrationWarning`, kein Theme-Flash. Umschalter-Control (Icon-Button) für die Shell.
5. **Basis-shadcn-Komponenten** hinzufügen, die die Shell braucht (u. a. `button`, `dropdown-menu`, `avatar`, `separator`, `tooltip`) und auf die Tokens einschwören.
6. **Mandanten-Kontext:** `src/lib/tenant/active-org.ts` mit `getActiveOrg()` (server): liest `active_org`-Cookie, validiert gegen die Memberships des Users, fällt sonst auf die erste Membership zurück; gibt `{ id, name }` oder einen Null-Zustand zurück. Das ist die kanonische Auflösung, gegen die alle Folge-Features arbeiten.
7. **App-Shell:** Route-Group `(app)/layout.tsx` als Server Component — löst User + aktive Org auf, rendert Sidebar-Navigation, Header (Org-Anzeige + Theme-Umschalter + Nutzer-Menü mit Logout) und `{children}`. Aktiver Nav-State über den Pfad.
8. **Platzhalter-Routen** `(app)/dashboard|rechnungen|umsatz|stammdaten/page.tsx` mit je eigenem Empty State (Muster aus `rules/design-system.md`). `/` → Redirect auf `/dashboard`; die Spec-02-Platzhalterseite (`src/app/page.tsx`) wird dabei abgelöst.
9. **`DocumentSheet`-Primitive** (helles Blatt auf dunkler Fläche, Stripe-Schatten) als Komponente + Tokens, an einem statischen Beispiel gezeigt — Grundlage für die spätere Rechnungs-Vorschau, ohne echte Daten.
10. **Auth-Seiten** auf das neue Theme heben (Spec-02-Provisorium ersetzen), ohne Shell.
11. **Verifikation** nach `rules/verification.md`, Typ „UI-Komponente" (Visual Verification Loop) + Build-Gate.

## Validation
- **Theme/Tokens:** In beiden Modi prüfen, dass Flächen als halbtransparentes Weiß über dunklem Grund geschichtet sind (kein hartes Schwarz/Weiß), Radien der Norm folgen, Inset-Ringe statt Schatten im Dark Mode greifen. `tabular-nums` an einer Beispielzahl sichtbar wirksam (Ziffern stellengerecht).
- **Theme-Umschalter:** Toggle Light↔Dark, Reload → Wahl bleibt; initialer Load ohne Flash (Netzwerk-Throttle prüfen).
- **Visual Verification Loop** (`browser-use --headed`, Light + Dark): Shell mit Navigation (Default/Hover/Focus/aktiv), Nutzer-Menü offen, Theme-Umschalter, jeder der vier Empty States, `DocumentSheet`. Screenshots gegen `rules/design-system.md` (Farben, Radien, Motion, Elevation) abgleichen — Abweichungen benennen, nicht wegrunden.
- **Mandanten-Kontext:** eingeloggter User sieht im Header seine Org (aus Spec 02: die beim Signup angelegte). Cookie-Override manuell gesetzt → Auflösung ändert sich; ungültiger Cookie-Wert → Fallback auf erste Membership, kein Absturz.
- **Auth-Guard:** Shell-Route ohne Session → Redirect `/login` (Proxy aus 02 unverändert).
- **Build-Gate:** `npm run typecheck`, `npm run build`, `npm run lint` grün — Ausgabe zeigen.
- Danach die Checkliste aus `rules/verification.md` durchlaufen.

## Relevante Rules/Skills
- `rules/design-system.md` — **verbindlich**: Tokens, Radien, Motion, Elevation, `tabular-nums`, Status-Darstellung, Empty-State-Pflicht. Single Source ist `globals.css`.
- `references/design-analysis.md` — Begründung der Werte (gemessen), Signature-Richtung „dunkle App / helles Dokument" (§4), offene Punkte (§5).
- `rules/code-conventions.md` — Server Components als Default, `"use client"` so tief wie möglich (Theme-Umschalter, Menüs), kein `any`.
- `rules/tech-stack.md` — shadcn/ui + Lucide, Ordnerstruktur (`components/ui` = shadcn, Rest fachlich), Next.js-16-Guide-Pflicht (Route Groups, `next/font`).
- `rules/verification.md` — Typ „UI-Komponente": Light+Dark, Hover/Focus, Empty, Ladezustand, Fehlerzustand.
- Context7 MCP — Pflicht bei next-themes/Tailwind-v4-`@theme`/shadcn-v4- und Next.js-16-Route-Group-Details.

## Debrief
_Nach Abschluss ausfüllen._ Was hat länger gedauert als gedacht, welche Annahme war falsch, was gehört daraus in `learning.md` oder `guidelines.md`?

## Nachlese — Review 06.09.2026 (S1–S5)

Geprüft wurde gegen den **heutigen** Code, nicht gegen den Stand vom 26.07.2026: Mandanten-Auflösung, Shell-Layout, Proxy, Cookie-Profil, Prerender-Manifest und die RLS-Policies auf `organizations`/`memberships`. Die DB-Proben liefen per Supabase MCP, jede in einer Transaktion mit `rollback`.

**Was getragen hat.** Die Mandantentrennung hält auch ohne die Anwendung — fremde `organizations` und `memberships` sind für einen echten Nutzer null Zeilen. Die Vier-Zustands-Auflösung trennt Betriebsfehler von gültigen Zuständen, und **jede** der sieben `(app)`-Seiten löst zusätzlich selbst auf, weil Next.js Layout und Seite nebenläufig rendert. Kein `(app)`-Pfad ist vorgerendert (Prerender-Manifest: nur `/`, `/login`, `/signup`, Fehlerseiten). Das Auth-Cookie trägt `httpOnly` über den `@supabase/ssr`-Default hinaus. Abmelden ist eine Server Action, kein GET-Link. `safeNext` in `/auth/confirm` schließt die protokollrelative Open-Redirect-Lücke des offiziellen Supabase-Beispiels.

**S1 — „stillgelegter Mandant" war eine Zusage der Anwendung.** *(mittel)* `organizations.deleted_at` wurde an genau einer Stelle im System ausgewertet: dem `.filter()` in `active-org.ts`. Gemessen vor der Behebung: der stillgelegte Mandant **sichtbar**, eine Rechnung darin **anlegbar**, die Stammdaten **änderbar**. Erreichbar nach dem Löschlauf, weil ein bereits ausgestelltes Access-Token bis `exp` gültig bleibt (PostgREST prüft die Signatur, nicht `auth.sessions`) und die Karenzsperre mit dem Statuswechsel auf `executed` wegfällt. Behoben in `private.is_member()` (guidelines 025), damit an einer Stelle statt in zwanzig Policies.

**S2 — die API-Antwort verwechselte einen Ausfall mit einer abgelaufenen Sitzung.** *(niedrig–mittel)* `getActiveOrg()` dampfte alle drei Nicht-`ok`-Zustände auf `null` ein, und vier Route Handler machten daraus pauschal `401 "Nicht angemeldet."` — ein Hänger der Membership-Abfrage schickte einen angemeldeten Nutzer zum Login, ohne Spur. Fail-closed war es immer, ehrlich nie. Neu `apiOrgFailureFor` (rein, getestet) und `requireActiveOrgForApi()`: `401`/`409`/`503`.

**S3 — die Shell lieferte keinen einzigen Security-Header.** *(niedrig, latent)* Kein `frame-ancestors`, keine CSP, keine `Referrer-Policy` — bei zwei nicht rückholbaren Aktionen in der Shell. Der Punkt war Spec 16 (S5) zugeordnet, die zurückgestellt ist. Jetzt in `next.config.ts` (guidelines 026), an einer echten Antwort gemessen.

**S4 — der Proxy entschied nach Dateiendung.** *(niedrig)* Jeder Pfad auf `.svg|.png|.jpg|.jpeg|.gif|.webp` lief am Proxy vorbei: kein Session-Refresh, kein `401` für API-Routen, keine Karenzsperre. Ausnutzbar war es nicht — UUIDs enden nicht auf `.png`, jede Seite prüft selbst, die DB hält die Sperre —, aber es hielt durch die zufällige Form der Routen. Matcher jetzt `/((?!_next/|favicon.ico).*)`.

**S5 — die kanonische Auflösung lief in keiner Pipeline.** *(niedrig)* `scripts/e2e-mandant.ts` prüft Cookie-Override und Redirect-Matrix sauber, braucht aber die laufende App und `E2E_PASSWORD`. Die Entscheidung selbst ist jetzt als `selectableOrgs`/`selectActiveOrg` herausgezogen und in `tests/active-org.test.ts` festgenagelt, die DB-Hälfte in `supabase/tests/03-mandanten-kontext.test.sql` — beide laufen in der CI.

**Belegt:** SQL-Proben vor und nach der Migration (vorher: 1 Zeile sichtbar, Insert erlaubt, 1 Zeile geändert — nachher: 0/`42501`/0, bei unverändert vollem Zugriff auf den aktiven Mandanten); neuer SQL-Test 03 grün und als Schritt im `db`-Job; `tests/active-org.test.ts` mit 12 Fällen; Header an einer echten Antwort des Produktionsservers gemessen (`/login` und eine API-Antwort); Redirect-Matrix nach dem Matcher-Umbau gemessen (`/dashboard`, `/rechnungen`, `/rechnungen/foo.png` → `307` `/login`; `/api/invoices/export` → `401`; `/login`, `/vorlagen/rechnung.md`, `/_next/static/...` → `200`). Dazu `npm test` (159), `typecheck`, `lint`, `build`.

**Offen geblieben:** Ein Nonce für die CSP steht im Backlog.

## Visual Loop — 06.09.2026 (V1, V2)

Nachgezogen unmittelbar nach dem Sicherheitsreview, gegen die laufende App (Chrome, angemeldete Sitzung, Light **und** Dark). Geprüft: Shell mit Seitennavigation, Navigation in Default/Hover/Fokus/Aktiv, Nutzer-Menü offen, Theme-Umschalter, alle fünf Bereiche, der Empty State „Keine Rechnung im aktiven Filter", das `DocumentSheet` an einem echten Beleg.

**Was getragen hat.** Der Umschalter wechselt App-weit und die Wahl überlebt den Reload (localStorage `theme`, Klasse `dark` am `<html>`). Der `focus-visible`-Ring ist in beiden Modi sichtbar (2px, mit Offset). Der aktive Navigationseintrag ist markiert und vom Hover unterscheidbar. Status steht überall als farbiger Punkt + Label, nie als gefüllter Pill. Beträge stehen stellengerecht. Die Signature-Richtung „dunkle App / helles Dokument" steht: der Beleg rendert als helles Blatt im `DocumentSheet` auf dunklem Grund. Das Umsatz-Diagramm rendert nach dem Mount, nicht sofort — im ersten Screenshot fehlt es, im zweiten steht es; kein Defekt, aber eine Falle für jeden künftigen Screenshot-Vergleich.

**V1 — der Hover der Seitennavigation war im Light Mode unsichtbar.** *(mittel)* `hover:bg-surface-2` auf dem Sidebar-Grund: gemessen trägt `--surface-2` im Light Mode **denselben** Wert wie `--sidebar` (beide `oklch(0.975 0.006 225)`, im Browser L 97.13 gegen L 97.13). Übrig blieb allein der Textfarbwechsel. Genau der Fall, vor dem guidelines 022 warnt (der Export kennt die Projekt-Tokens nicht und liefert im Light Mode unsichtbare Flächen) — und ein Verstoß gegen das Kriterium „sichtbarer Hover". Neu ein eigener Token `--sidebar-hover` in beiden Modi (Light `oklch(0.9615 0.012 226)`, Dark `oklch(1 0 0 / 5%)`), eingetragen in `rules/design-system.md`. Nachgemessen: Hover L 95.59 zwischen Grund (97.13) und Aktiv (94.28).

**V2 — die neue CSP hat die PDF-Vorschau gebrochen.** *(hoch, Regression aus S3)* Auf dem **Produktionsserver** zeigte die Detailansicht statt des Belegs den Fallback „Die PDF-Vorschau lässt sich in diesem Browser nicht einbetten." Ursache: `/api/invoices/[id]/preview` und `/download` liefern das Dokument nicht selbst aus, sondern leiten mit `307` auf eine signierte **Supabase-Storage-URL** — einen fremden Ursprung, den `object-src 'self'` und `connect-src 'self'` abweisen. Die CSP leitet den Ursprung jetzt aus der öffentlichen Supabase-URL ab und lässt ihn in `connect-src`, `object-src` und `frame-src` zu. Gegenprobe auf demselben Server: Vorschau bettet ein, `fetch` auf `/download?format=zugferd` liefert `200 application/pdf` (31.271 Bytes), `securitypolicyviolation` feuert nicht. Damit ist der Punkt aus Spec 16 („die CSP darf den PDF-Download nicht brechen") lokal belegt — im echten Betrieb steht er weiter aus.

**Nicht geprüft, mit Grund:** der Ladezustand (`loading.tsx` — er ist auf dieser Datenmenge zu kurz, um ihn ohne künstliche Drosselung zu treffen), der Fehlerzustand von `(app)/error.tsx` (bräuchte einen herbeigeführten Ausfall der Membership-Abfrage) und der Empty State eines frischen Kontos ohne Rechnungen (bräuchte die Anmeldung als `leer@example.test`). Der Filter-Empty-State steht stellvertretend, die anderen drei bleiben offen.
