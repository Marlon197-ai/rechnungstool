# 08 — Storno

**Status:** ✅ (Reviews 06.08.2026 B1–B6 und 07.08.2026 R1 behoben; Nachlese 28.08.2026: Vitest-Abdeckung für den Builder, SQL-Test 08 in der CI, 401 statt 403 ohne Sitzung, Rate-Limit vor Grundprüfung; End-to-End-Lauf am 27.08.2026 gegen die laufende App grün — zwölf Abschnitte, `RE-2026-0004` finalisiert und mit `RE-2026-0005` storniert, Storno-Beleg normativ gültig in KoSIT-XRechnung, KoSIT-ZUGFeRD und veraPDF)

## Ziel
Nach diesem Paket kann eine finalisierte Rechnung storniert werden. Der Storno ist ein **eigener Beleg** (Guideline 010): eine neue Rechnung mit eigener Nummer aus demselben Kreis, `document_type = 384`, negativen Beträgen als exaktes Spiegelbild des Originals, `cancels_invoice_id` auf das Original und einer Referenz auf dessen Nummer (BT-25). Er entsteht in **einem bestätigten Schritt** — automatisch gespiegelt, ohne Bearbeitung — und läuft durch dieselbe gap-sichere Finalisierungs-Maschinerie wie eine reguläre Rechnung (Preflight-Validierung → Nummer → Artefakte → Archiv). Danach geht das Original auf `status = cancelled`, wobei ausschließlich die vom DB-Trigger erlaubten Storno-Felder gesetzt werden. Beide Belege bleiben unveränderbar.

## Abhängigkeiten
- **Spec 07** (Finalisierung + Validierungs-Container): Der Storno nutzt die Preflight→Nummer→Artefakte→Archiv-Maschinerie unverändert. Der Storno-Beleg ist selbst eine E-Rechnung und muss KoSIT/veraPDF-valide sein.
- **Spec 01** (Trigger + `finalize_invoice`): Der Übergang `finalized → cancelled` ist DB-seitig auf `status`, `cancelled_at`, `cancelled_by_invoice_id` beschränkt; `document_type`-Check (380/384) und die Storno-Spalten existieren.
- **Spec 05/06**: Datenmodell (`cancels_invoice_id`, negative Beträge, `tax_breakdown`) und Generator (der 384 mit negativen Beträgen serialisiert).

## Out of Scope
- **Teil-Gutschrift / Positions-genaue Korrektur** → nicht im MVP. Nur Voll-Storno der gesamten Originalrechnung.
- **Neuausstellung / korrigierte Ersatzrechnung** (`replaces_invoice_id`) → nicht in 08. Eine Korrektur ist: stornieren + normal neue Rechnung anlegen (05). Die Spalte bleibt vorerst ungenutzt.
- **Vollständige Rechnungsliste & Detailansicht** → 09. Hier nur eine **minimale** schreibgeschützte Ansicht der finalisierten Rechnung als Einstieg zum Stornieren.
- **Storno eines Storno-/Entwurfs-Belegs, Storno einer bereits stornierten Rechnung** → per Guard ausgeschlossen, kein Feature.
- **Kleinunternehmer-Sonderfälle im Storno** → folgen dem Original (dessen `Z`/0%-Snapshot wird gespiegelt); der PDF-only-Pfad bleibt 13.

## Akzeptanzkriterien
- [x] „Stornieren" auf einer **finalisierten** Rechnung erzeugt einen neuen Beleg: `document_type = 384`, eigene **gapless** Nummer aus demselben Kreis, `status = finalized`, `cancels_invoice_id = <Original>`, Beträge als **exakte Negation** des Originals (Positionen, `tax_breakdown` pro Gruppe, Summen — auf den Cent), Verkäufer-Snapshot **vom Original übernommen**, Käufer gespiegelt, Referenz auf die Originalnummer (BT-25), optionaler Grund als Belegnotiz (BT-22).
- [x] Der Storno-Beleg wird über die 07-Maschinerie erzeugt, **validiert** (KoSIT + veraPDF, Ausgabe gezeigt) und in beiden Formaten mandantengetrennt archiviert.
- [x] Das Original geht auf `status = cancelled` mit `cancelled_at` und `cancelled_by_invoice_id = <Storno>`; **kein** anderes Feld ändert sich (Trigger aus 01 — ein abweichender Update wirft `42501`, Nachweis).
- [x] **Guards:** Storno auf einem Entwurf, auf einer bereits `cancelled`-Rechnung oder auf einem Storno-Beleg (384) wird abgelehnt (klare Meldung, keine neue Zeile).
- [x] **Idempotenz:** Erneuter Storno-Aufruf auf einer bereits stornierten Rechnung liefert den bestehenden Storno — keine zweite Zeile, keine zweite Nummer.
- [x] **Gap-Sicherheit:** Scheitert die Preflight-Validierung des Storno, wird **keine Nummer verbrannt** (`invoice_counters` unverändert).
- [x] **Unveränderbarkeit:** Sowohl Storno als auch Original sind nach dem Vorgang unveränderbar (Trigger); nur der erlaubte Übergang am Original war zugelassen.
- [x] **RLS:** Ein Nutzer kann nur Rechnungen seines Mandanten stornieren; Storno-Zeile und Artefakte sind mandantengetrennt (Nachweis mit zweitem Kontext).
- [x] **UI:** Minimale schreibgeschützte Ansicht der finalisierten Rechnung (archiviertes ZUGFeRD-PDF als helles Blatt, Status, „Stornieren"). Ein Bestätigungs-Modal benennt ausdrücklich, dass der Storno selbst eine unveränderbare Rechnung ist und das Original storniert wird; optionales Grund-Feld; die Storno-Vorschau (negiertes PDF) wird vor der Bestätigung gezeigt (WYSIWYG wie 07).
- [x] Visual Verification (Light **und** Dark): finalisierte Ansicht, Storno-Bestätigungs-Modal, Storno-Vorschau, Fehlerzustand (Guard/Validierung), Ladezustand.
- [x] `npm run typecheck`, `npm run build`, `npm run lint` grün.

## Tasks
1. **Context7 (Pflicht):** EN-16931-Semantik von `document_type = 384` und die korrekte Abbildung einer Stornorechnung (negative Beträge, Vorgänger-Referenz BT-25, Belegnotiz BT-22); KoSIT-Regeln für korrigierte Rechnung / negative Summen. **Falls** Context7 klar `381` (Gutschrift) statt `384` nahelegt, als Finding melden — eine Änderung berührt den Check-Constraint aus 01 (dann Mini-Migration, sonst bei der Projekt-Entscheidung 384 bleiben).
2. **Storno-Builder** (`src/lib/invoice/storno.ts`): Original → negierter Storno-Entwurf (Positionen, `tax_breakdown`, Summen, Käufer, **Snapshot-Kopie**, `cancels_invoice_id`, `document_type = 384`, BT-25-Referenz, optionaler Grund). Reine Transformation, keine Berechnung neuer Werte außer Vorzeichen.
3. **Storno-Orchestrierung** (Route Handler): Guards (Original ist `finalized`, kein 384, nicht bereits `cancelled`) → 07-Maschinerie (Preflight-Validierung → `finalize_invoice` → Artefakte → Archiv) → Original-Update auf `cancelled` + Pointer (trigger-erlaubt). Idempotent; klare Fehlerpfade; Original-Flip erst nach erfolgreicher Storno-Finalisierung (FK auf `cancelled_by_invoice_id`).
4. **UI:** minimale finalisierte Ansicht unter `/rechnungen/[id]` (Status-Branch: `finalized` → schreibgeschützt + „Stornieren"), Bestätigungs-Modal mit Unveränderbarkeits-Hinweis + optionalem Grund, Storno-Vorschau via Preflight.
5. **Verifikation** nach `rules/verification.md`, Typ „E-Rechnung-Erzeugung" + „Schema/RLS".

## Validation
- **Happy Path:** finalisierte Rechnung stornieren → `execute_sql`: Storno-Zeile (`document_type=384`, eigene Nummer, negierte Summen, `cancels_invoice_id`), Original `status=cancelled` + `cancelled_at` + `cancelled_by_invoice_id`. KoSIT/veraPDF-Report des Storno gezeigt.
- **Betragsspiegel:** Storno-Beträge sind exakte Negationen des Originals (Positionen, Gruppen, Summen) — auf den Cent.
- **Guards:** Storno auf Entwurf / auf 384 / auf bereits storniert → abgelehnt, keine neue Zeile. Trigger-Gegenprobe: unerlaubter Update am Original → `42501`.
- **Gap-Sicherheit:** erzwungene Preflight-Fehlprüfung → `invoice_counters` unverändert.
- **Idempotenz:** zweiter Storno-Aufruf → bestehender Storno, keine Dublette.
- **RLS:** zweiter Mandant/Kontext → kein Storno, kein Artefakt-Zugriff.
- **Visual Verification Loop** (`browser-use --headed`, Light + Dark) über alle Zustände.
- **Build-Gate:** `npm run typecheck`, `npm run build`, `npm run lint` grün — Ausgabe zeigen.
- Danach die Checkliste aus `rules/verification.md` durchlaufen.

## Relevante Rules/Skills
- `rules/invoicing.md` — Storno als eigener Beleg mit eigener Nummer (010), Übergang `finalized → cancelled` nur über die Storno-Felder, Unveränderbarkeit, gapless Nummern.
- `rules/security.md` — RLS pro Mandant inkl. Storage-Artefakte, keine PII/Beträge in Logs, idempotente Stufen.
- `rules/design-system.md` — Storno-Status (`● Storniert` entsättigt, Betrag durchgestrichen · `● Stornorechnung` Messing mit Ring, Betrag negativ), Bestätigungs-Modal, helles Blatt als Vorschau.
- `rules/verification.md` — Typ „E-Rechnung-Erzeugung" (KoSIT/veraPDF-Ausgabe, Beträge gegen Referenz) + „Schema/RLS".
- `guidelines.md` 010 (Storno-Modell), 007 (Nummernkreis, gemeinsamer Kreis), 009 (Validierungs-Gate).
- Context7 MCP — Pflicht bei `document_type`/BT-25/BT-22 und KoSIT-Regeln für negative Beträge.

## Debrief

**Context7 zu 384 (Task 1).** Die Frage war beim Bauen des Generators schon entschieden und ist in `draft/schema.ts` bei `documentTypeSchema` dokumentiert: `384` steht in der Zulassungsliste von **BR-DE-17**, abgelesen aus `XRechnung-CII-validation.xsl` der KoSIT-Konfiguration — also aus dem Prüfmaßstab selbst, nicht aus einer Übersichtsdoku. `381` wäre fachlich eine Gutschrift (eigener Anspruch des Käufers), nicht das Zurückziehen eines Belegs. **Kein Finding, kein Constraint-Wechsel.** Der Storno-Beleg ist in allen Läufen mit `384` und negativen Beträgen KoSIT-valide durchgegangen — die stärkste verfügbare Bestätigung.

**Was gut lief.** Die Entscheidung, im Builder ausschließlich die **Menge** zu negieren und alle Beträge anschließend durch dieselbe Steuer-Engine laufen zu lassen, hat sich ausgezahlt: Der Cent-genaue Spiegel ist damit keine Zusicherung, die getestet werden muss, sondern eine Folge von `ROUND_HALF_UP` (vorzeichensymmetrisch). Der Nachweis war entsprechend billig. Ebenso richtig war `preflightDraft` als eigener Einstieg — die Storno-Vorschau prüft ein Dokument, zu dem es noch keine Zeile gibt, ohne einen zweiten Prüfpfad zu erzeugen.

**Was länger gedauert hat.** Der Visual Verification Loop, und zwar fast ausschließlich an der Werkzeugseite: (1) Der browser-harness-Daemon ignorierte `BU_CDP_URL`, weil er aus einer früheren Sitzung noch lief — erst `--reload` half, und Chrome 150 filtert zusätzlich die HTTP-Discovery unter `/json/list`, was die Diagnose verfälschte. (2) `click_at_xy` traf den Storno-Knopf nicht mehr, obwohl Koordinaten, Sichtbarkeit und Hydration stimmten; `el.click()` über `js()` war der verlässliche Weg. (3) Der Dev-Overlay hält von jedem Button eine unsichtbare Kopie mit Box `(0,0,0,0)` vor — ein `find()` ohne `width > 0`-Filter klickt lautlos ins Leere. (4) Der Ladezustand ließ sich nicht fotografieren: `Page.captureScreenshot` liefert während einer Navigation den zuletzt gemalten Frame, und auf dieser Maschine liegen Shell und Endzustand zu dicht beieinander. Gelöst mit gedrosseltem Download (`Network.emulateNetworkConditions`), was den Stream real auseinanderzieht.

**Falsche Annahme, die Zeit gekostet hat.** Drei „Fehlschläge" im ersten E2E-Lauf waren Fehler meiner Prüfungen, nicht der Implementierung: der Modaltext steht nicht im ausgelieferten HTML (der Dialog wird erst beim Öffnen gemountet), der Guard-Redirect kommt wegen `loading.tsx` als gestreamte Anweisung statt als 307, und der `307` auf die signierte Storage-URL ist das gewollte Verhalten der Preview-Route. Gehört nach `learning.md`.

**Gefunden und behoben.** `cancel_invoice` war für die Rolle `anon` ausführbar — die Migration `storno_transition` hat nur `from public` entzogen und damit die Supabase-Default-Grants übersehen. Genau der Fall, der seit dem 23.07. in `learning.md` steht. Nicht ausnutzbar (die Funktion wirft ohne `auth.uid()`), aber eine Regelverletzung. Migration `cancel_invoice_revoke_anon` nachgezogen, `get_advisors` danach ohne diesen Befund.

### Review 06.08.2026 — B1 bis B6

**Der schwerste Befund lag nicht im Ablauf, sondern in dem, worauf er sich verlässt.** Der Storno-Pfad selbst — Guards, Spiegel, Gap-Sicherheit, Flip — hat gehalten. Was nicht hielt, war die Annahme, `cancels_invoice_id` zeige immer auf eine eigene Rechnung: Ein fremder Mandant konnte den globalen Unique-Index für eine Rechnung belegen, die er nicht einmal lesen kann, und sie damit **dauerhaft** unstornierbar machen (B1). Geschlossen über zusammengesetzte Fremdschlüssel auf allen drei Selbstreferenzen (`spec08_cancels_ref_same_tenant`).

**Zwei Befunde waren zugesicherte Eigenschaften, die niemand nachgeprüft hat.** `finishFlip` versprach im Kommentar, ein zweiter Aufruf hole einen abgebrochenen Flip nach — der Idempotenz-Zweig kehrte vorher zurück (B2). Und der Aufräumpfad deckte nur `blocked` ab, nicht den Fall, in dem der Ablauf wirft (B4) — also ausgerechnet den wahrscheinlichsten, den nicht erreichbaren Validierungs-Container.

**Dass beides so lange stand, hat einen Grund:** `supabase/tests/08-storno.test.sql` war seit dem 03.08.2026 rot und scheiterte schon im Setup (B6). Drei Tage lang war keine der sieben DB-Zusicherungen belegt — und Abschnitt 4b hätte B1 finden können, wenn er gelaufen wäre. Der Test ist repariert und um Abschnitt 8 erweitert.

Dazu die beiden Symmetriefehler gegenüber Spec 07: kein Rate-Limit im Storno-Pfad, obwohl er dieselben JVM-Prozesse startet (B3), und eine Grund-Längenprüfung, die nur im POST-Handler galt (B5).

**Offen:** der End-to-End-Durchlauf durch die laufende App für B2/B3/B4. Bis dahin steht Spec 08 auf 🚧.

### Review 07.08.2026 — R1

**Der Spiegel stand als Zusicherung in der Spec und nirgends im System.** Das erste Akzeptanzkriterium verlangt Beträge „als **exakte Negation** des Originals … auf den Cent". Belegt war das gegen Fixtures (`check-storno.ts`) und begründet mit der Vorzeichensymmetrie von `ROUND_HALF_UP` — beides Aussagen über den Storno-*Ablauf*. Nur war der Ablauf nicht der einzige Weg, einen Gegenbeleg in die Welt zu setzen.

`cancel_invoice` prüfte Zugehörigkeit und hielt sie für Spiegelbild: gleicher Mandant, `finalized`, `document_type = 384`, `cancels_invoice_id` zeigt hierher. Alle vier Eigenschaften kann ein angemeldeter Nutzer selbst herstellen — `invoice_insert` lässt jede Entwurfszeile zu, und festgeschrieben wird sie über die reguläre Route, die das Gate-Token liefert und die Belegart nicht ansah. Ergebnis: ein „Storno" über +5.950 € auf eine Rechnung über 119 €, das Original unveränderbar auf `cancelled`, kein Spiegelbeleg, kein Rückweg.

**Dass der Angriff im Pfad `erechnung` scheiterte, war kein Verdienst dieser Anwendung.** Dort hält BR-DE-26 dagegen — eine *Warnung* der XRechnung-CIUS, die KoSIT zu `valid="false"` führt. Im Pfad `pdf_only` (Spec 13, kein KoSIT) war das Gate offen. Eine Zusicherung, die an der Strenge eines fremden Prüfmaßstabs hängt, ist keine.

**Gegenmittel ist derselbe Gedanke wie bei B1: die Regel dorthin, wo sie an jedem Weg gilt.** `private.assert_storno_mirror` ist eine Definition mit zwei Aufrufern — `finalize_invoice` prüft mit den Werten, die es gleich schreibt, `cancel_invoice` mit denen, die schon in der Zeile stehen. Geprüft wird je Steuergruppe und in den Summen; `assert_invoice_totals` sieht die Aufschlüsselung nur als Summe und ließ eine Umschichtung durch. Dazu `invoices_storno_needs_reference`, damit die Beziehung beidseitig ist.

**Beim Fixen aufgefallen, und der eigentlich unangenehme Teil:** Abschnitt 4b des Prüfskripts hätte ab dieser Migration den Unique-Index **nicht mehr** belegt — sein zweiter Storno lief an einer inzwischen stornierten Rechnung und wäre am neuen Guard abgebrochen, mit derselben grünen Ausgabe. Ein Test, der weiter besteht, während seine Aussage verschwindet. Er läuft jetzt an einer eigenen, noch nicht stornierten Rechnung mit zwei einwandfreien Spiegeln.

**Offen bleibt:** der End-to-End-Lauf, jetzt für B2/B3/B4 **und** R1.

**Offen (Handoff, nicht Spec 08).** 12 Storage-Artefakte aus den Verifikationsläufen liegen noch im Bucket: `storage.protect_delete()` blockt direkte SQL-Löschungen, und auf `storage.objects` gibt es bewusst keine `delete`-Policy. Zum Aufräumen braucht es die Storage-API mit Service-Role-Key oder das Dashboard. Außerdem: vier Spec-07-Migrationen existieren remote, aber ohne lokale Datei (`tax_category_comment_019a`, `invoice_artifacts_storage`, `is_member_path_grants`, `finalize_invoice_with_snapshot`) — Stolperfalle für die CI-Reconciliation in Spec 15, in `backlog.md` vermerkt.

### Nachlese 28.08.2026 — was den Nachweis trug und was ihn nur behauptete

**Der grüne End-to-End-Lauf vom 27.08.2026 hat eine Lücke zugedeckt, statt sie zu schließen.** Spec 08 war nach ihm ✅ — und `npm test` berührte das Paket mit keiner Zeile. Der Cent-genaue Spiegel, das erste Akzeptanzkriterium, hing an drei Dingen, von denen keines automatisch läuft: einem Argument im Kommentar (`ROUND_HALF_UP` ist vorzeichensymmetrisch), `scripts/check-storno.ts` (kein Teil irgendeiner Pipeline) und einem E2E-Lauf, der **seine eigenen Fixtures verbraucht** und deshalb nicht wiederholbar ist. Ein Nachweis, den man nicht zweimal führen kann, ist kein Regressionsschutz.

`tests/storno.test.ts` schließt genau das und nicht mehr: die reinen Funktionen (`buildStornoDraft`, `stornoGuard`, `parseStornoReason`) über **alle** Fixtures, inklusive `gemischt-19-7` (zwei Steuergruppen) und `kleinunternehmer-e` (befreite Gruppe) — die Gruppenebene ist die, auf der R1 am 07.08.2026 eine Umschichtung gefunden hat, die die reine Summenprüfung durchgelassen hätte. Die Testzeile entsteht über `invoiceRow`/`itemRows`, dieselbe Projektion, mit der die Anwendung schreibt; eine von Hand gepflegte zweite Abbildung wäre die Sorte Aufbau, die noch besteht, wenn die Aussage längst weg ist.

**Dasselbe Muster eine Ebene tiefer:** `supabase/tests/08-storno.test.sql` deckt sieben DB-Zusicherungen ab und lief seit dem 06.08.2026 ausschließlich von Hand — und genau daran hing schon einmal ein Befund (B6: drei Tage rot im Setup, ohne dass es jemand merkte). Es steht jetzt als zweiter SQL-Schritt in `ci.yml`, neben 01. Voraussetzungen sind dieselben (leere DB, alle Migrationen, Gate-Secret), der Lauf ist eine Transaktion mit `ROLLBACK`.

**Zwei Befunde am Rand, beide mit derselben Ursache: eine Aussage, die niemanden erreicht.** (1) `POST /storno` und die Preview-Route antworteten ohne Sitzung mit **403**; `storno-panel.tsx` hängt seine einzige Meldung „Sitzung abgelaufen — es wurde nichts storniert" aber an **401**, wie `export`, `download` und die Import-Routen sie liefern. Der Zweig war tot, der Nutzer las die generische Problemliste. Jetzt 401; 403 bleibt dem `FinalizeContextError` — angemeldet, aber fremder Mandant. Nach dem Re-Review am 28.08.2026 gilt das auch für `finalize` und `preflight`, die dieselbe Verwechslung trugen: Ein Fix, der nur den einen Pfad angleicht, macht aus einheitlich falsch uneinheitlich. (2) Auf der Vorschauseite stand die Grundprüfung des Storno-Grunds **vor** der Begrenzung, obwohl `checkRateLimit` sein Token in jedem Fall schon gezogen hat: Der Zähler lief und sagte es niemandem. Genau daran ist Abschnitt 12 des E2E-Laufs am 27.08.2026 blind vorbeigelaufen. Reihenfolge getauscht.

**Ehrlich benannt, weil nachgemessen:** Der `-0`-Zweig in `negate()` ist mit der heutigen Geldschicht **unerreichbar**. decimal.js führt das Vorzeichen der Null intern weiter (`isNegative()` bleibt `true`), gibt es über `toString()` aber nie aus. Der Zweig bleibt als Absicherung für einen Bibliothekswechsel stehen, der Kommentar sagt jetzt, dass er nicht das ist, was die Zusage trägt, und der Test prüft die **Zusage** („im Dokument steht nie `-0`"), nicht den Zweig.

**Verifiziert am 28.08.2026:** `npm run typecheck`, `npm run lint`, `npm test` (3 Dateien, 31 Tests) und `npm run build` nach `rm -rf .next` — alle grün. **Nicht lokal belegt:** `supabase/tests/08-storno.test.sql` gegen den neuen CI-Schritt — auf dieser Maschine läuft kein Docker und kein `psql`; der erste echte Lauf ist der der Pipeline im PR.

**Offen (unverändert im Backlog):** R2 (KoSIT blockt ohne Begründung) und R4 (rohe DB-Fehlertexte in Nutzermeldungen) — beide gehören in eine gemeinsame Runde „Fehlermeldungen, die etwas sagen" und betreffen Spec 07/08/13 zusammen, nicht Spec 08 allein.
