# E-Rechnungs-App

Web-App zum Erstellen konformer E-Rechnungen nach **EN 16931** — als **ZUGFeRD** (PDF/A-3 mit eingebettetem XML) und **XRechnung** (reines XML), validiert gegen das KOSIT-Prüftool.

Kernidee der Architektur: **Die Eingabequelle ist von der Rechnungserzeugung entkoppelt.** Jede Quelle liefert über einen Adapter dasselbe normalisierte `InvoiceDraft`-Objekt; nur dieses geht in den Generator. Eine neue Quelle ist ein neuer Adapter, kein Umbau.

## Was die App kann (MVP)

- **Rechnung per Formular** — Empfänger, Positionen, Rechnungs- und Leistungsdatum
- **Datei-Import** — Markdown mit festem Template (deterministischer Parser, kein LLM) und beliebige PDFs (Extraktion durch ein lokales, selbstgehostetes Modell). Beides mündet in einen editierbaren Entwurf mit **Pflicht-Review** im Split-View: Quelldokument links, extrahierte Felder rechts.
- **E-Rechnung erzeugen** — ZUGFeRD und XRechnung, pro Rechnung wählbar
- **Dashboard** — alle Rechnungen, Filter nach Tag/Woche/Monat/Jahr plus freiem Zeitraum, Entwürfe editierbar
- **Umsatz-Ansicht** — aggregierter Umsatz als Chart, gleiche Filterung
- **GoBD-Disziplin** — gapless Rechnungsnummern, finalisierte Rechnungen unveränderbar, Korrektur nur via Storno + Neuausstellung
- **Export** — PDF- und XML-Download

Bewusst außerhalb des MVP: CRM-Anbindung, Mobile-App, Peppol-Versand, Batch-Import, wiederkehrende Rechnungen, Multi-Währung, Teams, Mandanten, Monetarisierung. Siehe `backlog.md`.

## Stack

Next.js 16 (App Router) · React 19 · TypeScript strict · Tailwind CSS v4 · shadcn/ui + Lucide · Supabase (EU-Region: PostgreSQL, RLS, Auth, Storage, Realtime) · lokales LLM via Ollama (nur für den Datei-Import) · Vercel

## Loslegen

```bash
npm run dev        # http://localhost:3000
npm run build      # Produktions-Build
npm run typecheck  # tsc --noEmit
npm run lint
```

Umgebungsvariablen gehören in `.env.local` (gitignored). Secrets sind ausschließlich server-side.

**Pflicht, sonst lässt sich keine Rechnung festschreiben:**

| Variable | Wofür |
|---|---|
| `FINALIZE_GATE_SECRET` | Nachweis, dass `finalize_invoice`/`cancel_invoice` aus dem Serverpfad kommen (guidelines 009, Nachtrag 04.08.2026). Muss **denselben Wert** tragen wie `private.gate_secrets` in der Datenbank. Nie mit `NEXT_PUBLIC_`-Präfix, nie geloggt. |
| `INCOMING_CHECKS_GATE_SECRET` | Dasselbe für die Eingangsseite (Spec 18/20): Nur mit ihm ersetzt der Server Prüf- und KoSIT-Befunde eines Eingangsbelegs (`apply_incoming_checks`, `apply_incoming_validation`, `apply_po_match`) und schreibt einen DATEV-Exportlauf fest (`export_incoming_invoices`, Spec 22). Wert = Zeile `incoming_checks` in `private.gate_secrets`. Fehlt er, bleiben Eingangsbelege ungeprüft und der Export gesperrt. |

Wechseln geht in beliebiger Reihenfolge nicht — DB und App müssen zusammenpassen:

```sql
insert into private.gate_secrets (name, secret) values ('finalize', '<neuer wert>')
  on conflict (name) do update set secret = excluded.secret, updated_at = now();
-- Eingangsseite, eigener Wert:
insert into private.gate_secrets (name, secret) values ('incoming_checks', '<neuer wert>')
  on conflict (name) do update set secret = excluded.secret, updated_at = now();
```

## Dokumentation

| Datei | Inhalt |
|---|---|
| `references/kurztour.md` | **Einstieg:** Rundgang durch Ausgang und Eingang, Code-Orte, lokaler Start, Prüfbefehle |
| `CLAUDE.md` | Router für die Arbeit im Projekt — welche Rule wann gilt |
| `rules/` | Verbindliche Regeln: Design-System, Code-Konventionen, Rechnungslogik, Sicherheit, Verifikation, Tech-Stack |
| `guidelines.md` | Architektur-Entscheidungen mit Begründung und verworfenen Alternativen |
| `implementierungsplan.md` | Arbeitspakete mit Abhängigkeiten und Status |
| `specs/` | Eine nummerierte Spec pro Feature |
| `references/` | Discovery-Findings, Design-Analyse, Kickoff-Auftrag |
| `backlog.md` · `changelog.md` · `learning.md` | Ideen-Parkplatz, Protokoll, Debriefs |
