# Design-Analyse — Phase 3

Ergebnisse der Live-Exploration vom 23.07.2026. Untersucht wurden Linear, Raycast, Cal.com, Stripe Invoicing, Vercel Geist, sevDesk und die Invoice-Ninja-Demo.

**Methode:** Die Werte hier sind nicht geschätzt, sondern per CDP aus den laufenden Seiten ausgelesen — `getComputedStyle` über alle sichtbaren Elemente, nach Häufigkeit gewichtet. Screenshots liegen in `inspiration/` und `anti-inspiration/`. Nichts hier ist verbindlich; verbindlich ist `rules/design-system.md`, das auf Basis dieser Analyse geschärft wird.

---

## 1 — Gemessene Werte

### Dark-Mode-Grundlage

| | Linear | Raycast |
|---|---|---|
| Body-Hintergrund | `rgb(8, 9, 10)` | `rgb(7, 8, 10)` |
| Body-Text | `rgb(247, 248, 248)` | `rgb(255, 255, 255)` |
| Flächen darüber | `rgba(255,255,255,0.02)` → `0.03` → `0.05` | `rgba(255,255,255,0.05)` → `0.1` |
| Rahmen | `1px rgba(255,255,255,0.05)` (50×), `0.08` (19×) | `rgb(27,28,30)` als Ring |
| Sekundärtext | `rgb(98,102,109)`, `rgb(138,143,152)` | `rgb(106,107,108)`, `rgb(156,156,157)` |

**Das ist die wichtigste Einzelbeobachtung der ganzen Exploration:** Beide bauen Elevation **nicht** mit helleren Grautönen, sondern mit halbtransparentem Weiß auf einer nahezu schwarzen Grundfläche. Eine Karte ist `rgba(255,255,255,0.02)`, ihr Rahmen `rgba(255,255,255,0.05)`. Dadurch stimmt die Schichtung automatisch, egal wie tief verschachtelt wird — und man braucht keine Palette aus zwölf abgestuften Grautönen zu pflegen.

Beide vermeiden hartes `#000` (8,9,10 bzw. 7,8,10) und hartes `#fff` beim Text (Linear: 247,248,248). Das deckt sich exakt mit der Regel in `rules/design-system.md`.

### Gradients — subtil, nicht dekorativ

Gemessen bei Linear:
```
radial-gradient(circle, rgba(255,255,255,0.04) 0%, rgba(0,0,0,0) 50%)
linear-gradient(rgba(11,11,11,0.8) 0%, oklab(0.149576 ...) 100%)
```
Raycast:
```
radial-gradient(75% 75% at 50% 91.9%, rgb(18,18,18), rgb(13,13,13))
linear-gradient(rgba(255,255,255,0.03), rgba(255,255,255,0.1))
```

Die Gradients liegen bei **3–10% Opazität** und dienen der Lichtsimulation, nicht der Farbigkeit. „Keine flachen Farben" aus `rules/design-system.md` heißt hier also ausdrücklich *nicht* bunte Verläufe, sondern eine leichte Lichtquelle über einer neutralen Fläche. Raycast nutzt zusätzlich `oklab`/moderne Farbräume für die Interpolation — vermeidet die grauen Mittelzonen von sRGB-Verläufen.

### Radien — deutlich kleiner als erwartet

| Quelle | Häufigste Radien |
|---|---|
| Linear | `2px`, `4px`, `6px`, `9999px` |
| Raycast | `6px`, `8px`, `11px`, `12px`, `20px` |
| Geist (Vercel) | `4px`, `6px`, `12px` |
| Stripe | `4px`, `5px`, `6px`, `9px` |

**Das widerspricht unserer Regel.** `rules/design-system.md` schreibt `rounded-2xl` (16px) als Default vor — keine der Referenzen nutzt das für Standard-Elemente. 16px+ erscheint dort nur bei großen Marketing-Karten. Für dichte Datenflächen sind 6–8px die gemessene Norm, weil größere Radien bei kleinen Elementen die nutzbare Fläche fressen und die Zeilenausrichtung optisch stören. **Empfehlung: Regel korrigieren** (siehe Abschnitt 3).

### Typografie

| Quelle | Familie | Auffällig |
|---|---|---|
| Linear | Inter Variable + Berkeley Mono | Gewicht **510** statt 500 — variable Achse fein justiert; negatives Letter-Spacing (`-0.13px` bei 13px, `-0.165px` bei 15px) |
| Raycast | Inter + GeistMono | Positives Letter-Spacing bei kleinen Größen (`0.1px` bei 13px, `0.3px` bei 16px w600) |
| Stripe | sohne-var | Body durchgehend **w300** — ungewöhnlich leicht, funktioniert nur auf hellem Grund |
| Vercel | Geist + Geist Mono | 4px-Basis-Raster: `--geist-space` 4/8/12/16/24/32/40/64/96 |
| sevDesk | Roobert | 14px/20px als dominante Größe (1166×) — deutsche Buchhaltungs-UI ist dichter als US-SaaS |

Zwei übertragbare Muster:
- **Negatives Letter-Spacing skaliert mit der Schriftgröße** (Linear). Große Headlines brauchen enger, kleine Labels breiter.
- **Ein 4px-Raster** ist bei Vercel explizit als CSS-Variable ausgewiesen. Tailwinds Default-Skala ist dasselbe Raster — wir bekommen das geschenkt.

### Tabellenziffern — die Lücke

Messung über alle untersuchten Seiten: `font-variant-numeric: tabular-nums` kommt bei Linear **3×** vor, gegenüber 969 Elementen mit proportionalen Ziffern. Bei den übrigen Seiten praktisch gar nicht.

Für eine Rechnungs-App ist das der relevanteste Einzelunterschied. Beträge in einer Tabelle müssen stellengerecht untereinander stehen — mit proportionalen Ziffern springt das Komma von Zeile zu Zeile. Keine der Referenzen löst das, weil keine davon primär Geldbeträge listet. **Hier können wir besser sein als die Vorbilder**, und es kostet eine CSS-Zeile.

### Motion

| Quelle | Dauer | Easing |
|---|---|---|
| Linear | **0.1s** (Farbe/Hintergrund), **0.16s** (Transform/Opacity), 0.4s (Hintergrund groß) | `cubic-bezier(0.25, 0.46, 0.45, 0.94)` |
| Raycast | 0.2s (Shadow), 0.3s (Farbe), 0.4s (Opacity) | `cubic-bezier(0.23, 1, 0.32, 1)` |
| Stripe | 0.15s | `cubic-bezier(0.215, 0.61, 0.355, 1)` |
| sevDesk | 0.35s | `cubic-bezier(0.165, 0.84, 0.44, 1)` |

**Auch das widerspricht unserer Regel.** `rules/design-system.md` fordert „min. 150ms ease-out". Linear liegt bei Hover-Farbwechseln bei **100ms** — 150ms fühlt sich bei einem Hover bereits träge an. Die 150ms+ gelten für Bewegung (Transform, Opacity), nicht für Farbe. Die gemessenen Kurven sind alle ease-out-Varianten mit starkem Ausklingen (`0.23, 1, 0.32, 1` ist praktisch `easeOutQuint`).

### Shadows

Zwei klar getrennte Schulen:

**Dunkel (Linear/Raycast):** Schatten sind fast unsichtbar, die Tiefe kommt aus **Inset-Ringen**:
```
rgb(35,37,42) 0px 0px 0px 1px inset          /* Linear */
rgba(0,0,0,0.2) 0px 0px 12px 0px inset
rgb(27,28,30) 0 0 0 1px, rgb(7,8,10) 0 0 0 1px inset   /* Raycast, doppelter Ring */
```

**Hell (Stripe):** mehrschichtige, weit gestreute Schatten mit **eingefärbtem Blauton** statt neutralem Schwarz:
```
rgba(50,50,93,0.25) 0px 30px 60px -12px, rgba(0,0,0,0.3) 0px 18px 36px -18px
```
Der Trick ist der negative Spread — der Schatten sitzt nicht am Rand, sondern schwebt darunter. Und `rgba(50,50,93)` statt Schwarz verhindert den schmutzigen Grauschleier.

### Status-Badges (Linear, gemessen im Produkt-Screenshot)

Kein farbig gefüllter Pill. Stattdessen: **farbiger Punkt (4–6px) + Label in 12–13px**, auf `rgba(255,255,255,0.05)` mit `rgba(255,255,255,0.08)`-Rahmen und ~4px Radius. Die Farbe steckt ausschließlich im Punkt, nicht in der Fläche. Dadurch bleiben mehrere Badges nebeneinander lesbar, ohne dass die Zeile bunt wird.

Zusätzlich: IDs (`ENG-926`, `MKT-1028`) stehen in gedämpftem Grau **über** dem Titel, in kleinerer Größe — der Identifier ist Kontext, nicht Inhalt. Direkt übertragbar auf Rechnungsnummern.

---

## 2 — Was wir bewusst nicht übernehmen

**Invoice Ninja** (`anti-inspiration/invoice-ninja-generic-admin-template.png`) ist das Lehrstück. Gemessen und gesehen:
- Flaches Kräftig-Blau als Flächenfarbe über die gesamte Kopfzeile und in jedem Status-Badge — genau das „keine flachen Farben"-Verbot.
- Hartes `#fff` als Kartenfläche auf hellgrauem Grund, rechteckige Badges, `0px` Radius an den Kacheln.
- Kennzahlen-Kacheln ohne Hierarchie: drei gleich große Boxen, alle gleich gewichtet, Label unter der Zahl in Grau.
- **Der eigentliche Fehler:** Beträge sind gemischt formatiert (`$2,928.00` neben `€4.160,00` neben `£3,462.00`) und nicht stellengerecht ausgerichtet. In einer Finanz-App ist das kein Schönheitsfehler.
- Das Chart ist eine flache Linie auf `0` mit sichtbaren Gitterlinien und ohne Kontext — ein leerer Zustand, der nicht als leerer Zustand gestaltet ist.

**Cal.com** liegt in `anti-inspiration/` aus einem anderen Grund: gemessener Body `rgb(244,244,244)` mit `rgb(0,0,0)`-Text und Link-Farbe `rgb(0,0,238)` — das ist der Browser-Default-Blau. Kein Dark Mode auf der Marketing-Seite. Als Referenz für unsere Anforderungen unbrauchbar, obwohl die Marke insgesamt stark ist.

**Stripes Body-Gewicht 300** übernehmen wir nicht: Auf dunklem Grund wird ein 300er-Schnitt durch die Überstrahlung dünn und unruhig. Auf Dunkel ist 400 die Untergrenze.

---

## 3 — Drei Korrekturen an `rules/design-system.md`

Die Exploration hat drei Regeln widerlegt, die aus der Kickoff-Phase stammen und nicht gemessen waren:

| Regel bisher | Messung | Korrektur |
|---|---|---|
| `rounded-2xl` (16px) als Default | Keine Referenz nutzt 16px für Standard-Elemente; Norm ist 4–8px | **Default 8px** (`rounded-lg`) für Karten und Inputs, 6px für Badges/kleine Controls, 12–16px nur für große Container und Modals |
| „Smooth Transitions min. 150ms ease-out" | Linear: 100ms für Farbe, 160ms für Transform | **100–120ms für Farbe und Hintergrund, 160–200ms für Transform und Opacity**, Easing `cubic-bezier(0.25, 0.46, 0.45, 0.94)` |
| „Weiche, mehrschichtige Shadows" | Im Dark Mode nutzen die Referenzen praktisch keine Schatten, sondern Inset-Ringe | **Im Dark Mode: 1px-Inset-Ring statt Schatten.** Mehrschichtige Schatten nur für schwebende Ebenen (Modal, Dropdown, Popover) |

✅ **Freigegeben und übernommen** (23.07.2026): Alle drei Korrekturen sind in `rules/design-system.md` eingetragen, dazu `tabular-nums` als vierte harte Regel.

---

## 4 — Vorgeschlagene Designrichtung

### Das Problem mit den Vorbildern

Linear und Raycast sind Werkzeuge für **schnelle, häufige, folgenlose** Interaktion. Ein Issue anzulegen ist billig und jederzeit korrigierbar; das ganze Interface ist darauf optimiert, dass Handlungen leicht wirken.

Unsere App ist das Gegenteil. Der wichtigste Klick passiert selten, kostet Geld, wenn er falsch ist, und ist **per Datenbank-Trigger unumkehrbar**. Eine reine Linear-Kopie würde dem Finalisieren dieselbe Leichtigkeit geben wie dem Anlegen eines Entwurfs — und genau das wäre ein Designfehler mit finanziellen Folgen.

Die visuelle Sprache muss also zwei Zustände klar unterscheiden: **Arbeit** (leicht, schnell, korrigierbar) und **Urkunde** (schwer, langsam, endgültig).

### Signature: das Dokument ist hell, die Arbeitsfläche ist dunkel

Der eine Bruch, an dem sich die App merken lässt: Die **Anwendung** ist dunkel (`rgb(9,10,12)`, Flächen als `rgba(255,255,255,0.02–0.05)`, ganz nach der gemessenen Linear/Raycast-Mechanik). Die **Rechnung selbst** — Vorschau, Detailansicht, das PDF-Preview vor dem Finalisieren — erscheint als helles Blatt darauf, mit echtem Schatten nach Stripe-Machart (`rgba(50,50,93,0.25) 0 30px 60px -12px`).

Das ist keine Dekoration, sondern trägt die Bedeutung: Was du bearbeitest, ist Software. Was du finalisierst, ist ein Dokument. Der Moment, in dem das helle Blatt erscheint, **ist** der Vorschau-Schritt aus Guideline-Empfehlung 2 — der Point-of-no-Return bekommt eine eigene visuelle Bühne, statt nur ein Modal zu sein.

Nebeneffekt: Der ZUGFeRD-PDF-Layoutentwurf und die Bildschirm-Vorschau können dieselbe Gestaltung teilen. Was man sieht, ist was gedruckt wird.

### Farbe

| Rolle | Wert | Begründung |
|---|---|---|
| Grund | `rgb(9, 10, 12)` | Gemessene Norm, kein hartes Schwarz |
| Flächen | `rgba(255,255,255,0.02 / 0.04 / 0.06)` | Drei Ebenen reichen, Mechanik von Linear |
| Rahmen | `rgba(255,255,255,0.06)` / Hover `0.10` | Gemessen bei Linear |
| Text primär | `rgb(244, 245, 247)` | Kein `#fff` |
| Text sekundär | `rgb(138, 143, 152)` | Direkt von Linear übernommen, gute Lesbarkeit auf 0.02-Flächen |
| Dokumentblatt | `rgb(250, 250, 249)` | Minimal warm, damit es nicht als „heller Dialog" gelesen wird |
| Akzent interaktiv | Ein gedämpftes Indigo/Blau-Violett | Zurückhaltend, für Fokus-Ringe und Primär-Aktionen |
| **Finalisiert** | Gedecktes Messing/Bernstein | Siegel-Metapher, nicht Grün. Grün heißt in Finanz-UIs „bezahlt", und Zahlungen sind out of scope — ein grünes Badge wäre eine Lüge (deckt sich mit Guideline 017) |
| Storniert | Entsättigt + Durchstreichung im Betrag | Der Status ist eine Aufhebung, keine Warnung — kein Rot |
| Entwurf | Rein neutral, kein Farbakzent | Ein Entwurf ist noch nichts |

Die Akzentfarbe ist bewusst **nicht** Acid-Grün oder Vermilion und der Grund bewusst nicht Creme mit Serif — das sind die Muster, in denen KI-generiertes Design derzeit clustert, und sie hätten mit Buchhaltung nichts zu tun.

### Typografie

- **Body/UI:** Inter Variable — gemessen bei Linear und Raycast, variable Gewichtsachse erlaubt 510 statt 500.
- **Zahlen:** `font-variant-numeric: tabular-nums` **überall**, wo ein Betrag steht. Nicht optional. Das ist die Stelle, an der wir die Referenzen schlagen.
- **Rechnungsnummern und IDs:** Monospace in gedämpftem Grau, kleiner als der Kontext — Linear-Muster (`ENG-926` über dem Titel).
- **Skala:** 12 / 13 / 14 / 16 / 20 / 24 / 32, Letter-Spacing negativ ab 20px (`-0.01em`), leicht positiv bei 12–13px (`0.01em`).
- **Dichte:** sevDesks 14px/20px als dominante Größe ist der Referenzwert für deutsche Buchhaltungs-UIs — dichter als US-SaaS. Für die Rechnungstabelle übernehmen wir das.

### Status-Darstellung

Linears Muster direkt übernommen: **farbiger Punkt + Label**, Fläche neutral, Farbe nur im Punkt. Für die vier Status aus Guideline 017:

```
● Entwurf      neutraler Punkt, Fläche 0.04, Text sekundär
● Final        Messing-Punkt, Fläche 0.04, Text primär
● Storniert    entsättigter Punkt, Text sekundär, Betrag durchgestrichen
● Stornorechnung   Messing-Punkt mit Ring, Betrag negativ
```

Kein farbig gefüllter Pill — bei einer Liste mit gemischten Status würde die Tabelle sonst bunt, und die Kennzahlen darüber (die laut Guideline 017 nur Finalisierte zählen) verlören ihre Ruhe.

---

## 5 — Offene Punkte für die Umsetzung

1. ✅ **Akzentfarbe festgelegt** (23.07.2026): Interaktiv `oklch(0.66 0.13 273)` (gedämpftes Indigo), Final `oklch(0.74 0.085 78)` (gedecktes Messing). Konkrete Tokens inkl. Neutrals stehen im Abschnitt „Farb-Tokens" in `rules/design-system.md`; der tweakcn-Export nach `src/app/globals.css` folgt beim Theme-Bau.
2. **Chart-Darstellung wurde nicht gemessen.** Stripes Dashboard-Charts liegen hinter dem Login, Invoice Ninjas Chart war leer. Die Umsatz-Ansicht braucht eine eigene Runde — sinnvollerweise erst, wenn echte Daten existieren.
3. **Der helle Dokument-Layer braucht einen Prototyp**, bevor er als Regel festgeschrieben wird. Der Bruch zwischen dunkler App und hellem Blatt kann großartig oder billig wirken; das entscheidet die Ausführung, nicht die Beschreibung.
