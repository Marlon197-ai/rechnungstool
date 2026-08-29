# 09 — Rechnungsliste, Detail & Export

**Status:** ✅

## Ziel
Nach diesem Paket gibt es die zentrale Arbeitsfläche: **eine** dichte Tabelle über alle Rechnungen des aktiven Mandanten — Entwürfe, finalisierte, stornierte und Storno-Belege gemeinsam, mit Status-Chips, Suche und Zeitfilter als Inline-Toolbar (Guideline 017). Kennzahlen über der Liste zählen **keine Entwürfe** (Guideline 018). Ein Klick auf einen Entwurf öffnet den Editor (05), ein Klick auf eine finalisierte Rechnung die schreibgeschützte Detailansicht mit dem archivierten Beleg als hellem Blatt und den Downloads (ZUGFeRD-PDF, XRechnung-XML). Mehrere Rechnungen lassen sich als ZIP herunterladen; Entwürfe lassen sich (einzeln und als Bulk) löschen.

## Abhängigkeiten
- **Spec 07** (Finalisierung, archivierte Artefakte in Storage): die Detailansicht und die Downloads greifen auf die dort abgelegten Dateien zu.
- **Spec 05** (Entwurf/Editor): der Entwurf-Klick führt in den Editor; die `buyer_name`-Spalte (05) trägt Liste, Suche und Filter.
- **Spec 08** (Storno): die Detailansicht bietet „Stornieren" an und stellt die Storno-Verknüpfung dar (Original ↔ Storno-Beleg).
- **Spec 03** (Shell): die Liste ersetzt den `/rechnungen`-Platzhalter.

## Out of Scope
- **E-Mail-Versand an Empfänger** → Backlog. MVP ist Download-only; der Versand passiert außerhalb der App.
- **Dashboard & Umsatz-Ansicht (Chart, aggregierte Kennzahlen)** → 12. Hier nur die minimalen Listen-Kennzahlen (Anzahl + Bruttosumme der nicht-Entwürfe im Filter, 018). Der Filter-State wird so gebaut, dass 12 ihn teilen kann (design-system).
- **Import-Pipeline und import-spezifische Zustände/Quelldatei-Ansicht** → 10/11.
- **Soft-Delete/Anonymisierung, Löschung finalisierter Rechnungen** → 14. Finalisierte werden nie gelöscht; hier nur Hard-Delete von **Entwürfen** (frei löschbar, `rules/invoicing.md`).
- **Finalisieren, Storno-Erzeugung, Generator** → 07/08/06. 09 verlinkt die Einstiege, baut die Logik nicht neu.

## Akzeptanzkriterien
- [x] `/rechnungen` zeigt eine dichte Tabelle aller Rechnungen des aktiven Mandanten (RLS-gescopt), Default-Zeitraum **laufendes Jahr**, sortiert neueste zuerst (`issue_date` desc). Spalten u. a.: Status (**farbiger Punkt + Label**, nie gefüllter Pill), Nummer (bzw. „Entwurf", Monospace), Käufer, Datum, Bruttobetrag mit `tabular-nums`. Storno/Storniert sind am Label/Punkt erkennbar (Betrag durchgestrichen bzw. negativ, design-system).
- [x] **Inline-Toolbar:** Suche (über Nummer **und** `buyer_name`), Status-Chips als Filter, Zeitfilter als Presets (Heute/Woche/Monat/Jahr) + freier Zeitraum (Datepicker). Der aktive Filter ist immer sichtbar; kein verstecktes Panel.
- [x] **Kennzahlen** über der Liste zählen alle Rechnungen im aktiven Filter mit `status <> 'draft'` (Anzahl + Bruttosumme), explizit als „ausgestellt" beschriftet. Entwürfe fließen nicht ein (017); stornierte Originale bleiben drin und der negative Storno-Beleg verrechnet sich — die Definition ist verbindlich in **Guideline 018** und stammt aus derselben Quelle wie die Umsatz-Ansicht (12).
- [x] Klick auf **Entwurf** → Editor `/rechnungen/[id]` (05); Klick auf **finalisiert/storniert/Storno** → schreibgeschützte Detailansicht.
- [x] **Detailansicht (finalisiert):** rendert das archivierte ZUGFeRD-PDF als helles Blatt, zeigt Metadaten (Nummer, Datum, Käufer, Verkäufer-Snapshot, Summen, `tax_breakdown` pro Gruppe, Status) und die Storno-Verknüpfung (Original ↔ Storno). Downloads **ZUGFeRD-PDF** und **XRechnung-XML** liefern die korrekten archivierten Dateien. „Stornieren" ist vorhanden, wenn `finalized` und nicht bereits storniert (delegiert an 08).
- [x] **Sammel-Download:** Zeilen auswählen → „Ausgewählte herunterladen" liefert ein **ZIP** mit je **beiden** Formaten pro ausgewählter finalisierter Rechnung. Entwürfe (ohne Artefakte) sind nicht auswählbar/ausgeschlossen.
- [x] **Löschen:** Entwürfe einzeln und per Bulk löschbar (Bestätigung). Ein Löschversuch auf einer finalisierten Rechnung ist nicht möglich (Trigger/RLS aus 01, Nachweis).
- [x] **Downloads** laufen über kurzlebige, server-seitig erzeugte Signed URLs (RLS-gescopt); kein Service-Role-Key im Client, keine PII/Beträge in Logs.
- [x] **RLS:** Ein Nutzer sieht ausschließlich Rechnungen/Artefakte seines Mandanten (Nachweis mit zweitem Kontext).
- [x] **Empty States** je eigener Zustand mit nächster Aktion: frischer Account ohne Rechnungen („Erste Rechnung erstellen") und leeres Filterergebnis. Nie eine leere Tabelle ohne Erklärung.
- [x] Visual Verification (Light **und** Dark): gefüllte Liste, gefiltert, leer, Detailansicht, Download-Menü, Bulk-Auswahl, Lösch-Bestätigung, Kennzahlen-Zeile, Ladezustand.
- [x] `npm run typecheck`, `npm run build`, `npm run lint` grün.

## Tasks
1. **Context7 (Pflicht):** Supabase Storage `createSignedUrl` server-seitig + Storage-RLS; Next.js-16-Route-Handler zum Streamen eines ZIP; ZIP-Bibliothek (z. B. `archiver`/`jszip`) auswählen. Keyset-/Server-Pagination-Muster.
2. **Liste** (`(app)/rechnungen/page.tsx`, Server Component): RLS-gescopte, gefilterte (Zeitraum/Status/Suche), paginierte Abfrage, neueste zuerst. Client-Toolbar (Chips, Suche, Zeitfilter, Default laufendes Jahr) als tief angesetzte Client-Komponente. Kennzahlen (finalisiert, im Filter) server-seitig berechnet.
3. **Detailansicht:** Status-Branch auf `/rechnungen/[id]` (Entwurf → 05-Editor, sonst → Detail). Archiviertes PDF als helles Blatt, Metadaten, `tax_breakdown`, Storno-Verknüpfung, Download-Buttons, „Stornieren"-Einstieg (08).
4. **Export/Löschen:** Einzel-Download (Signed URL via Server Action/Route), Sammel-ZIP (Route Handler, streamt beide Formate je Rechnung), Bulk-/Einzel-Löschen von Entwürfen (Server Action, Bestätigung).
5. **Empty States** für frischen Account und leeres Filterergebnis.
6. **Verifikation** nach `rules/verification.md`, Typ „UI-Komponente" + „Schema/RLS".

## Validation
- **Liste/Filter:** gemischte Status anlegen → Tabelle zeigt alle, Default laufendes Jahr; Status-Chips/Suche/Zeitpresets filtern korrekt; Kennzahlen zählen alle nicht-Entwürfe im Filter (018) — Storno-Paar hebt sich auf.
- **Routing:** Entwurf-Klick → Editor; finalisiert-Klick → Detail.
- **Detail/Download:** Detailansicht rendert das archivierte PDF; ZUGFeRD-PDF- und XRechnung-XML-Download liefern byte-identisch die archivierten Dateien (gegen Storage gegengeprüft).
- **Sammel-ZIP:** mehrere finalisierte auswählen → ZIP enthält je beide Formate; Inhalt stichprobenartig geöffnet.
- **Löschen:** Entwurf löschen (einzeln + Bulk) → weg; finalisierte Rechnung löschen → nicht möglich (`42501`/RLS).
- **RLS:** zweiter Mandant/Kontext → sieht/downloadet nichts.
- **Empty States:** frischer Account und leeres Filterergebnis zeigen ihren jeweiligen Zustand.
- **Visual Verification Loop** (`browser-use --headed`, Light + Dark) über alle Zustände.
- **Build-Gate:** `npm run typecheck`, `npm run build`, `npm run lint` grün — Ausgabe zeigen.
- Danach die Checkliste aus `rules/verification.md` durchlaufen.

## Relevante Rules/Skills
- `rules/design-system.md` — eine Tabelle + Inline-Toolbar, Status als Punkt+Label (nie gefüllter Pill), Zeitfilter (Presets + Datepicker), `tabular-nums`, Empty States, deutsche Notation.
- `rules/invoicing.md` — Entwürfe frei löschbar, finalisierte unveränderbar/nicht löschbar, Kennzahlen ohne Entwürfe (017/018), Umsatz auf `issue_date` (013).
- `rules/security.md` — RLS pro Mandant inkl. Storage-Objekte, Signed URLs server-seitig, kein Service-Role-Key im Client, keine PII/Beträge in Logs.
- `rules/verification.md` — Typ „UI-Komponente" (Light+Dark, Zustände) + „Schema/RLS".
- `guidelines.md` 017 (eine Liste, Chips-Filter, eine Bulk-Aktion), **018** (Kennzahl-Definition: `status <> 'draft'`, netto, Storno verrechnet), 013 (`issue_date`), 006 (Format pro Rechnung — hier die Wahl beim Download).
- Context7 MCP — Pflicht bei Supabase Storage Signed URLs, ZIP-Streaming, Pagination.

## Debrief

**Was länger gedauert hat.** Nicht die Liste, sondern der Beweis, dass sie stimmt. Der Verifikationslauf brauchte drei Anläufe: einmal fehlte den Test-Entwürfen die E-Mail des Empfängers (BT-49), sodass jede Finalisierung an `Buyer electronic address MUST be provided` scheiterte; einmal war der Bestand nach dem ersten Durchlauf nicht mehr frisch (Rechnung 2 war storniert und ließ sich nicht erneut finalisieren). Ein Durchlauf kostet dabei rund zwölf Minuten, weil KoSIT und veraPDF je Finalisierung eine JVM starten. Konsequenz für kommende Specs: Testdaten werden vor jedem Lauf zurückgesetzt, nicht wiederverwendet.

**Welche Annahme falsch war — und zwei echte Funde.**

1. **`loading.tsx` ist keine lokale Datei.** Es umschließt die eigene `page.tsx` *und alle darunterliegenden Segmente* mit einer Suspense-Boundary. Das neue `rechnungen/loading.tsx` erfasste damit auch `rechnungen/[id]` — mit zwei Folgen: die Detailseite zeigte das Listen-Skelett, und schwerer wiegend, sie wurde gestreamt. Der HTTP-Kopf war raus, bevor `notFound()` griff, und eine **fremde Rechnung antwortete mit 200 statt 404**. Kein Datenleck (der Inhalt blieb leer, die RLS hielt), aber ein falsches Signal. Gefunden hat es der e2e-Lauf, nicht das Lesen des Codes. Behoben über die Route-Gruppe `(liste)`, die die Boundary auf die Liste zusammenzieht.

2. **`minmax(0,1fr)` ist die falsche Untergrenze für eine Textspalte.** Die Empfänger-Spalte schrumpfte auf 30 px, sobald die festen Spalten die Breite aufbrauchten; die Namen standen als „M…" da und die Kopfzeilen „Empfänger"/„Datum" überlappten. Sichtbar wurde das erst im Screenshot — `typecheck`, `lint` und `build` sehen davon nichts. Jetzt `minmax(7rem,1fr)` plus horizontaler Scroll in der Tabelle.

**Was in `learning.md` gehört** (dort eingetragen): die `loading.tsx`-Reichweite samt Status-Code-Folge; dass ein Chrome-Fenster im Hintergrund (`visibilityState: hidden`) das Layout auslässt und deshalb jede DOM-Messung still falsch wird, während der Screenshot korrekt aussieht; dass Radix-Trigger am `pointerdown` hängen und ein `el.click()` wirkungslos verpufft; dass GoTrue an per SQL angelegten Nutzern mit `NULL` in den Token-Spalten mit HTTP 500 scheitert.

**Was nicht nach `guidelines.md` musste.** 017 und 018 haben getragen, ohne nachgeschärft zu werden. Die eine Stelle, an der 017 mehrdeutig war — „genau eine Bulk-Aktion", während Bulk-Löschen ausdrücklich existiert —, ist in der Oberfläche gelöst statt in der Entscheidung: „Ausgewählte herunterladen" ist die primäre Aktion, „Entwürfe löschen" erscheint nur, wenn ein Entwurf in der Auswahl liegt, und die Leiste benennt beide Mengen getrennt („4 ausgewählt · 3 mit Beleg · 1 Entwurf").

**Offen (Handoff).** Im Bucket liegen jetzt **24** verwaiste Artefakte aus den Verifikationsläufen von 07/08/09 — `storage.objects` hat bewusst keine `delete`-Policy, das Aufräumen ist der Admin-Pfad aus Spec 14. Steht in `backlog.md`.

### Review 28.08.2026 — S1 bis S3

**Der Befund lag nicht in der Trennung, sondern in dem, was sie nicht begrenzt.** RLS, Storage-Policies, Signed URLs, Dateinamen-Sanitisierung und das Loeschen von Entwuerfen haben durchweg gehalten — inklusive der Stelle, an der es am ehesten schiefgeht: Der Suchbegriff wird sowohl fuer ILIKE (`%`, `_`, `\`) als auch fuer die PostgREST-`or`-Syntax (Komma, Klammern, Anfuehrungszeichen) maskiert, und `revenue_totals` maskiert in SQL identisch. Ohne das Zweite waere ein Komma im Suchfeld ein Weg gewesen, zusaetzliche Filterausdruecke einzuschleusen; ohne die Gleichheit beider Maskierungen wuerden Kopfzeile und Tabelle bei einer Suche nach `%` verschiedene Mengen meinen.

**Was fehlte, war eine Grenze am teuersten Pfad.** `/api/invoices/export` war die einzige schwere Route ohne Zaehler, und sie ist die aufwendigste im Bestand: 200 Rechnungen mal zwei Storage-Objekte, jedes vollstaendig gepuffert, plus das fertige Archiv. Dass gerade dieser Pfad ausgelassen wurde, hat System — er ist der einzige, der keine JVM startet und deshalb beim Setzen der uebrigen Grenzen (Befunde S6 und N1) nicht ins Auge fiel. Teuer ist er trotzdem, nur in Speicher statt in Prozessen.

**Zwei kleinere Grenzen an derselben Stelle:** Der Suchbegriff ging ungekuerzt in zwei nicht-indizierte ILIKE-Muster, die Seitenzahl ungedeckelt in ein OFFSET, das zusammen mit `count: exact` laeuft.

**Und die Lehre aus Spec 08 gleich mitgenommen:** `parseInvoiceFilter` ist die Grenze, an der fremde Eingabe zu Abfragewerten wird — und hatte keinen Test. `tests/filters.test.ts` schliesst das, samt der Allowlists, die vorher nur im Kommentar zugesichert waren.

**Nicht behoben, bewusst:** das Puffern des Archivs. Der Zaehler begrenzt den Schaden; die Antwort waere ein Stream ohne `content-length` und damit ein eigener Schnitt an der Ausgabe (`backlog.md`).
