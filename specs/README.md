# Specs

Eine Spec pro Feature, benannt `NN-<feature>.md` mit zweistelliger Nummer. Die Nummerierung folgt den Abhängigkeiten: Eine Spec darf nur auf Specs mit kleinerer Nummer aufbauen.

Gearbeitet wird pro Spec in der Schleife **Plan → Build → Check**. Eine Spec gilt erst als ✅, wenn die Checkliste in `rules/verification.md` durchlaufen wurde.

---

## Template

```markdown
# NN — <Feature>

**Status:** ⏳ | 🚧 | ✅

## Ziel
Was nach diesem Arbeitspaket funktioniert — aus Nutzersicht, in zwei bis drei Sätzen.

## Abhängigkeiten
Welche Specs vorher fertig sein müssen und warum.

## Out of Scope
Was hier bewusst nicht passiert — inklusive der naheliegenden Erweiterungen, die in eine spätere Spec gehören.

## Akzeptanzkriterien
- [ ] Prüfbare Aussage, kein Vorhaben. Jede Zeile muss beobachtbar wahr oder falsch sein.
- [ ] Auch die Negativfälle: Fehlerzustand, leerer Zustand, fremder User.

## Tasks
1. Konkrete Schritte in Ausführungsreihenfolge.

## Validation
Die auszuführenden Commands und das erwartete Ergebnis. Bei UI: was im Visual Verification Loop geprüft wird (Light + Dark, Hover, Focus, Empty, Error). Bei Rechnungserzeugung: KOSIT-Lauf mit Ausgabe. Bei Pipeline: echter Durchlauf plus Idempotenz-Nachweis.

## Relevante Rules/Skills
Welche Dateien aus `rules/` hier verbindlich sind.

## Debrief
_Nach Abschluss ausfüllen._ Was hat länger gedauert als gedacht, welche Annahme war falsch, was gehört daraus in `learning.md` oder `guidelines.md`?
```

---

Bestehende Specs (Schnitt: `implementierungsplan.md`, Arbeitspaket-Tabelle):

- [`01-datenbank-fundament.md`](01-datenbank-fundament.md) — ✅ angewandt und verifiziert (23.07.2026).
- [`02-auth-mandanten-bootstrap.md`](02-auth-mandanten-bootstrap.md) — ✅ angewandt und verifiziert (24.07.2026).
- [`17-eingangsrechnungen-fundament.md`](17-eingangsrechnungen-fundament.md) bis [`22-eingang-datev-export.md`](22-eingang-datev-export.md) — ⏳ Eingangsrechnungen, ausgeschrieben am 16.09.2026, noch nicht gebaut.
- 03–16 sind in der Arbeitspaket-Tabelle definiert und werden **just-in-time** ausgeschrieben, kurz bevor sie dran sind. Ausgeschrieben, aber noch nicht gebaut: 03–16.
