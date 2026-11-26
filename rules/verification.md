# Verifikation

**Evidenz vor Behauptung.** „Fertig", „läuft", „gefixt" darf erst gesagt werden, nachdem der Befehl gelaufen ist und die Ausgabe geprüft wurde. Nicht bestandene Checks werden benannt, nicht weggerundet.

## Checkliste nach jedem Arbeitspaket

1. Alle Akzeptanzkriterien der Spec einzeln abgehakt
2. Die in der Spec definierte Validation ausgeführt — mit Ausgabe
3. `npm run typecheck` grün
4. `npm run lint` ohne neue Fehler
5. `npm test` grün (Vitest, reine Funktionen — Spec 15)
6. `npm run build` grün — **zuletzt**, und nach `rm -rf .next`
7. Spec-Status auf ✅, Debrief-Sektion ausgefüllt
8. Eintrag in `changelog.md`; falls etwas Überraschendes gelernt wurde, Eintrag in `learning.md`
9. Status in `implementierungsplan.md` aktualisiert
10. Branch `spec/NN-<slug>`, PR gegen `main`, Merge erst bei grüner CI (Spec 15)

Die Schritte 3–6 laufen zusätzlich in der Pipeline (`.github/workflows/ci.yml`, Job `verify`) — lokal geprüft wird trotzdem, weil ein roter PR die langsamere Rückmeldung ist.

## Verifikation nach Typ

**Schema + RLS** — Migration angewendet. RLS-Policies mit **zwei verschiedenen Test-Usern** geprüft: User A sieht die Daten von User B nicht, weder lesend noch schreibend. Negativfall ist Pflicht, nicht optional.

**Auth-Flow** — Sign-Up, Sign-In, Sign-Out, Session-Refresh nach Ablauf, geschützte Route ohne Session. Middleware- und Cookie-Handling explizit prüfen — das ist der häufigste Fehlerpunkt.

**UI-Komponente** — Visual Verification Loop via `browser-harness` (Automations-Chrome, siehe `rules/tech-stack.md`): **Light und Dark Mode**, Hover- und Focus-States, Empty State, Ladezustand, Fehlerzustand. Screenshot gegen `rules/design-system.md` prüfen.

**E-Rechnung-Erzeugung** — echter Testlauf mit echten Daten. Erzeugte Datei **gegen das KOSIT-Prüftool validieren** — Ausgabe zeigen, nicht zusammenfassen. Beträge gegen eine unabhängig gerechnete Referenz prüfen. Bei ZUGFeRD zusätzlich: PDF/A-3-Konformität und tatsächlich eingebettetes XML.

**Import-Pipeline** — Durchlauf mit einem echten PDF und einer echten Markdown-Datei. Jede Stufe einzeln prüfen, Job-Status in der DB kontrollieren, Idempotenz durch zweifachen Aufruf derselben Stufe belegen. Zusätzlich ein Dokument mit eingebetteter Anweisung testen — die Injection darf keine Wirkung haben.

**Deployment** — Build auf der Zielplattform grün, Env-Variablen gesetzt, geschützte Routes greifen in Produktion, keine Secrets im Client-Bundle.
