# Code-Konventionen

## Benennung
- Dateien: `kebab-case.ts` / `kebab-case.tsx`
- React-Komponenten: `PascalCase`
- Hooks: `use`-Präfix (`use-invoice-filter.ts` → `useInvoiceFilter`)
- Server Actions: Verb-first (`createInvoiceDraft`, `finalizeInvoice`)
- Datenbank: `snake_case` für Tabellen und Spalten

## TypeScript
- `strict: true`. **Kein `any`, kein `@ts-ignore`.** Wenn ein Typ nicht passt, ist das Design falsch, nicht der Typ.
- Supabase-Typen generiert, nicht handgeschrieben (`supabase gen types typescript`).
- Externe Daten sind `unknown`, bis sie zod-validiert sind.

## React / Next.js
- **Server Components sind der Default.** `"use client"` nur, wenn Interaktivität, Browser-API oder Hook es erzwingt — und dann so weit unten im Baum wie möglich.
- Datenmutation über Server Actions, nicht über Client-Fetches an eigene Routes.
- Route Handler nur, wo ein echter HTTP-Endpunkt gebraucht wird (z. B. Pipeline-Stufen, Datei-Download).
- Next.js 16: vor dem Schreiben den passenden Guide in `node_modules/next/dist/docs/` lesen — die APIs weichen von älterem Wissen ab.

## Geld und Zahlen
- **Geldbeträge ausschließlich mit einer Decimal-Library.** Nie `number`-Arithmetik, nie `parseFloat` auf Beträgen.
- In der DB `numeric`, nie `float`/`double`.
- Gerundet wird nur an definierten Stellen nach den EN-16931-Regeln (siehe `rules/invoicing.md`), nicht beiläufig beim Formatieren.

## Validierung
- **Jeder LLM-Output wird zod-validiert, bevor er irgendwo landet.** Kein Zugriff auf ein Feld eines nicht validierten Modell-Outputs.
- Jede Formular-Eingabe wird server-seitig validiert — Client-Validierung ist reine UX.

## Struktur
Fachlogik lebt in `src/lib/`, nicht in Komponenten. Wenn eine Datei zu groß wird, macht sie zu viel — aufteilen entlang fachlicher Grenzen, nicht nach Dateigröße.

## Hygiene
- **Kein `console.log` in committetem Code.** Für Betriebsdaten strukturiertes Logging — ohne PII, Beträge oder Secrets.
- Keine auskommentierten Code-Leichen, keine `TODO`s ohne Eintrag in `backlog.md`.
- Kommentare erklären *warum*, nicht *was*.
