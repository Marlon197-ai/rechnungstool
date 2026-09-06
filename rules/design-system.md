# Design-System

Zielniveau: Linear, Vercel, Raycast, Cal.com, Stripe Dashboard. **Nicht**: Default-Bootstrap, Default-shadcn-Demo, generisches Admin-Template.

Das Theme wird visuell auf [tweakcn.com](https://tweakcn.com) gebaut und als CSS-Variablen nach `src/app/globals.css` übernommen. **`globals.css` ist die Single Source of Truth für Farben.** Keine Hex-Werte in Komponenten — immer Tokens.

Ein tweakcn-Export ist eine Palette, kein fertiges Theme: er kennt die Projekt-Tokens dieses Systems nicht (Flächen 1–3, Final-Messing, Dokumentblatt, Inset-Ring) und liefert Slots, die im Kontext nicht funktionieren. Die Übernahme ist deshalb immer selektiv und wird im Kopf von `globals.css` begründet — Slot für Slot markiert als übernommen, ergänzt, repariert oder verworfen (guidelines 022).

## Harte Regeln

| Regel | Konkret |
|---|---|
| Dark Mode von Anfang an | Beide Themes werden gleichzeitig gebaut und geprüft, nie nachgereicht |
| Keine flachen Farben | Gradients, Abstufungen, Layering statt einfarbiger Flächen |
| Keine harten `#000`/`#fff` | Abgestufte Neutrals mit leichtem Farbstich |
| Hover **und** Focus auf jedem interaktiven Element | Focus sichtbar per `focus-visible`, tastaturbedienbar |
| Motion gestaffelt nach Eigenschaft | **100–120ms** für Farbe/Hintergrund, **160–200ms** für Transform/Opacity. Easing `cubic-bezier(0.25, 0.46, 0.45, 0.94)`. Nie abrupte Zustandswechsel |
| Radien klein & dicht | **Default 8px** (`rounded-lg`) für Cards/Inputs, **6px** für Badges/kleine Controls, **12–16px** nur für große Container und Modals. Kein `rounded-2xl` an Standard-Elementen |
| Elevation im Dark Mode über Inset-Ringe | **1px-Inset-Ring** (`rgba(255,255,255,0.06)`) statt Schatten. Mehrschichtige, weiche Schatten nur für schwebende Ebenen (Modal, Dropdown, Popover) |
| `tabular-nums` überall wo ein Betrag steht | `font-variant-numeric: tabular-nums` — nicht optional. Beträge stehen stellengerecht untereinander, das Komma springt nie |

## Farb-Tokens

Werte in OKLCH (Primärnotation, wie shadcn v4 / tweakcn). **Quelle der Palette ist der tweakcn-Export vom 26.07.2026**, unverändert abgelegt unter `references/tweakcn-export.css`; gebaut wird `src/app/globals.css`. Die Übernahme ist selektiv (guidelines 022): Farbfamilie aus dem Export, Struktur-Tokens (Flächen, Final, Dokumentblatt, Inset-Ring) ergänzt, drei Slots repariert, Schrift und Radius nicht übernommen. Diese Tabelle ist die Begründung, nicht die Single Source.

### Dark Mode (Arbeitsfläche)

| Rolle | OKLCH | Verwendung |
|---|---|---|
| Grund | `oklch(0.242 0.0271 246.8)` | Body — blaugraue Tiefe, kein hartes `#000` |
| Fläche 1 | `oklch(1 0 0 / 3%)` | Cards, Standardebene |
| Fläche 2 | `oklch(1 0 0 / 6%)` | leicht erhöht (Toolbar, aktive Zeile) |
| Fläche 3 | `oklch(1 0 0 / 9%)` | Popover/Menu-Fläche |
| Seitennavigation: Hover / Aktiv | `oklch(1 0 0 / 5%)` / `oklch(1 0 0 / 8%)` | zwei unterscheidbare Zustände auf dem Sidebar-Grund |
| Karte/Popover (deckend) | `oklch(0.2686 0.0289 241)` | schwebende Ebenen — halbtransparent wäre über Inhalt unlesbar |
| Rahmen | `oklch(0.4441 0.0623 241)` → Hover `oklch(0.52 0.068 241)` | 1px-Border; Inset-Ring bleibt `oklch(1 0 0 / 8%)` |
| Text primär | `oklch(0.9549 0.0158 216.7)` | kein hartes `#fff` |
| Text sekundär | `oklch(0.7574 0.0521 217)` | Labels, IDs, Metatext |

### Light Mode (Arbeitsfläche)

| Rolle | OKLCH | Verwendung |
|---|---|---|
| Grund | `oklch(0.99 0.004 225)` | minimal getönt, damit weiße Karten darauf lesbar sind |
| Fläche 1 / Karte | `oklch(1 0 0)` | Cards auf getöntem Grund |
| Fläche 2 / 3 | `oklch(0.975 0.006 225)` / `oklch(0.955 0.009 225)` | erhöhte Ebenen |
| Seitennavigation: Grund / Hover / Aktiv | `oklch(0.975 0.006 225)` / `oklch(0.9615 0.012 226)` / `oklch(0.95 0.018 228)` | **eigener Hover-Token** (`--sidebar-hover`): Fläche 2 trägt im Light Mode denselben Wert wie der Sidebar-Grund, der Hover war dort unsichtbar (Visual Loop 06.09.2026) |
| Rahmen | `oklch(0.9288 0.0155 222.7)` → Hover `oklch(0.88 0.025 222.5)` | sichtbar, nicht weiß |
| Text primär | `oklch(0.425 0.0707 236.4)` | blaugrau statt schwarz |
| Text sekundär | `oklch(0.6786 0.0405 222)` | Labels, IDs, Metatext |

### Akzente (rollentragend, nicht dekorativ)

| Rolle | OKLCH | Bedeutung |
|---|---|---|
| **Interaktiv** (Light) | `oklch(0.6146 0.1072 229.5)` | Petrol/Cyan aus dem Export. Primär-Aktionen, Fokus-Ringe, Links |
| **Interaktiv** (Dark) | `oklch(0.7 0.105 227)` | dasselbe Petrol, für den dunklen Grund aufgehellt. **Abweichung vom Export**, der hier Fast-Weiß setzt — damit wäre der Interaktiv-Akzent im Dark Mode farblos und die Fokus-Rolle nicht mehr erkennbar |
| Fokus-Ring | Interaktiv bei `/ 0.5` | `focus-visible`, in beiden Modi |
| **Final** (Siegel) | `oklch(0.74 0.085 78)` dark · `oklch(0.58 0.09 78)` light | Gedecktes Messing. Kennt der Export nicht, bleibt gesetzt: **nicht Grün** — Grün heißt „bezahlt", Zahlungen sind out of scope. Steht komplementär zum kalten Petrol |
| Fehler | `oklch(0.52 0.16 28)` light · `oklch(0.7 0.15 28)` dark | Farbton des Exports, Helligkeit auf Textniveau korrigiert — das exportierte Apricot (L 0.83/0.90 bei C 0.03–0.04) liest sich nicht als Fehler |
| Storniert | Text sekundär | Entsättigt, kein Rot. Betrag durchgestrichen |
| Entwurf | Text sekundär | Rein neutral, kein Farbakzent |

### Light Mode (Dokument-Layer)

Die Rechnung selbst erscheint als helles Blatt auf der dunklen App — trägt die Bedeutung „Urkunde vs. Arbeit" (siehe `references/design-analysis.md` §4).

| Rolle | ~Hex | Verwendung |
|---|---|---|
| Dokumentblatt | `rgb(250,250,249)` | minimal warm, damit es nicht als „heller Dialog" gelesen wird |
| Blatt-Schatten | `rgba(50,50,93,0.25) 0 30px 60px -12px, rgba(0,0,0,0.3) 0 18px 36px -18px` | echter Stripe-Schatten mit negativem Spread — das Blatt schwebt |

Status ohne Farbe erkennbar: **farbiger Punkt (4–6px) + Label**, Fläche neutral (`rgba(255,255,255,0.04)`), Farbe steckt nur im Punkt — nie ein farbig gefüllter Pill (sonst wird die Rechnungsliste bunt).

## Komponenten-Patterns

**Rechnungsstatus** — farbiger Punkt + Label (siehe Farb-Tokens), nie als nackter Text und nie als gefüllter Pill. Ohne Farbe allein am Label erkennbar:
`● Entwurf` neutral · `● Final` Messing · `● Storniert` entsättigt, Betrag durchgestrichen · `● Stornorechnung` Messing mit Ring, Betrag negativ. Kein Grün — Grün wäre „bezahlt", und Zahlungen sind out of scope.

**Rechnungsliste** — dichte, saubere Tabelle. Filter als **Inline-Toolbar direkt über der Tabelle**: Suche, Status-Chips, Zeitfilter nebeneinander. Kein Filter-Panel, keine versteckten Filterzustände — der aktive Filter ist immer sichtbar.

**Zeitfilter** — Presets (Heute/Woche/Monat/Jahr) als Segmented Control **plus** freier Zeitraum über Datepicker. Dashboard und Umsatz-Ansicht teilen sich denselben Filter-State.

**Umsatz-Ansicht** — eigene Seite, hochwertiges Chart mit Gradient-Fill, weichen Achsen, gedämpftem Grid. Werte immer formatiert (EUR, deutsche Notation).

**Import-Review (Split-View)** — Quelldokument links (PDF-Viewer bzw. Markdown-Ansicht), editierbare extrahierte Felder rechts. Unsicher extrahierte Werte sind deutlich markiert und müssen aktiv bestätigt werden. Der User muss jeden Betrag gegen die Quelle prüfen können, ohne den Kontext zu wechseln.

**Finalisieren** — Modal mit expliziter Bestätigung. Die Unveränderbarkeit wird im Modal klar benannt, nicht nur impliziert. Der bestätigende Button ist die einzige primäre Aktion im Modal.

**Empty States** — je eigener Zustand mit Text und nächster Aktion für: frischer Account ohne Rechnungen, Import in Arbeit, fehlgeschlagener Import, leeres Filterergebnis. Nie eine leere Tabelle ohne Erklärung.

## Formatierung
Deutsche Notation durchgängig: `1.234,56 €`, Datum `TT.MM.JJJJ`. App-Sprache ist Deutsch.
