# 03 — App-Shell, Theme & Mandanten-Kontext

**Status:** ✅ — verifiziert am 26.07.2026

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
- [x] Die aktive Organisation wird **server-seitig** aufgelöst (`getActiveOrg()`: gültige `active_org`-Cookie-Wahl, sonst erste Membership) und im Header angezeigt. Ohne Membership (Grenzfall) sauberer Fallback statt Absturz.
- [x] Alle Shell-Routen bleiben ohne Session unerreichbar (Proxy aus 02 greift unverändert; Nachweis: Redirect auf `/login`).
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
