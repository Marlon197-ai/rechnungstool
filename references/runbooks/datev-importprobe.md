# Runbook — DATEV-Import-Probe und Freigabe des Exports

**Gilt für:** Spec 22, guidelines 030 · **Stand:** 29.10.2026

Der DATEV-Export ist gebaut, aber gesperrt. Freigegeben wird er erst, wenn **beides** erledigt ist:

1. Die Kanzlei hat die Steuerschlüssel abgestimmt → `TAX_KEY_TABLE.reconciled = true` (`src/lib/incoming/datev/tax-keys.ts`).
2. Eine Import-Probe ist in DATEV ohne Nacharbeit durchgelaufen → `EXTF_WRITER.importVerified = true` (`src/lib/incoming/datev/extf.ts`).

Beides ist eine Code-Änderung mit PR. Ein Schalter in der Oberfläche oder in der Datenbank ist das bewusst nicht. **Stand 29.10.2026:** Es gibt noch keine Kanzlei. Dieses Runbook liegt bereit, bis eine da ist.

## Schritt 1 — Probe-Paket erzeugen

Voraussetzungen im Mandanten: DATEV-Einstellungen sind hinterlegt, und mindestens ein freigegebener Eingangsbeleg hat Konten. Ideal sind je ein Beleg mit 19 %, mit 7 % und eine Gutschrift.

```bash
npx tsx tools/datev-probepaket.ts --org <org-uuid> --actor "Vorname Nachname" \
  --purpose "DATEV-Importprobe" --berater <nr> --mandant <nr-des-test-mandanten>
```

- Das Werkzeug baut das Paket mit **demselben Code** wie der Export (`assembleDatevPackage`). Was die Probe besteht, schreibt also auch der Export.
- Es legt **keinen** Lauf an, setzt keinen Beleg auf `exported` und legt nichts im Archiv ab. Einzige Schreibung ist die Zeile in `admin_access_log`.
- `--berater`/`--mandant` leiten die Probe in einen **Test-Mandanten** der Kanzlei um. Ohne Umleitung gelten die Nummern aus den Einstellungen, und eine Probe im echten Mandanten legt dort echte Buchungen an.
- Braucht `SUPABASE_SERVICE_ROLE_KEY` in der Umgebung, aus der es läuft, wie `tools/purge-storage.ts`.
- Das ZIP landet unter `out/datev-probe/`. Ein vorhandenes ZIP wird nicht überschrieben.

## Schritt 2 — An die Kanzlei: Fragen zur Abstimmung

Diese Fragen und die Schlüsseltabelle gehen mit dem Paket an die Kanzlei. Die Antworten gehören als Nachtrag in guidelines 030.

| # | Frage | Heutiger Stand im Code |
|---|---|---|
| 1 | Stimmen die Steuerschlüssel? | SKR03 und SKR04: **401** Vorsteuer 19 %, **402** Vorsteuer 7 % (DATEV Dok.-Nr. 0907048, Stand 29.12.2025). |
| 2 | Was gilt für 0 % ohne Vorsteuer (Kategorien Z, E, O)? Buchung ohne Schlüssel auf ein Konto ohne Automatik, oder ein eigener Schlüssel? | Kein Eintrag → Beleg ausgeschlossen („Kein abgestimmter Steuerschlüssel“). |
| 3 | Reverse Charge (§ 13b, AE) und innergemeinschaftlicher Erwerb (K): Welcher Schlüssel, und woher kommt der Satz, wenn die Rechnung 0 % ausweist? | Ausgeschlossen. |
| 4 | BU-Schlüssel dreistellig ohne Füllnull („401“, wie in den DATEV-Musterdaten) oder vierstellig? | Dreistellig. |
| 5 | Zeichenkodierung: CP1252 oder UTF-8? | CP1252. Die DATEV-Musterdatei selbst ist UTF-8 ohne BOM. |
| 6 | Reicht als Belegverknüpfung: Rechnungsnummer in Belegfeld 1, Pfad im Paket in Zusatzinformation 1, Originale unter `Belege/`? Oder braucht es die DATEV-XML-Schnittstelle online? | Belegfeld 1 + Zusatzinformation. |
| 7 | Belege, deren nachgerechnete Steuer um Rundungscent vom ausgewiesenen Betrag abweicht (BR-CO-17): mit der ausgewiesenen Steuer buchen oder weiter ausschließen? | Ausgeschlossen („bitte manuell buchen“). |
| 8 | Sollen Kreditoren als Personenkonten (Sachkontenlänge + 1 Stelle) gebucht werden? | Ja, Konto aus der Kontierung des Lieferanten. |
| 9 | Welche Aufwandskonten sind Automatikkonten? Auf diesen wirken Steuerschlüssel nicht. | Prüft heute niemand. Die Kontierung nimmt jede Nummer. |

## Schritt 3 — Import in DATEV durch die Kanzlei

- In einen **Test-Mandanten**, mit der Berater- und Mandantennummer aus Schritt 1.
- **Bestanden** heißt: Der Stapel lässt sich ohne Fehlermeldung und ohne Nacharbeit übernehmen. Beträge, Soll/Haben, Konten, Steuerschlüssel und Belegdatum stimmen je Beleg. Die Belege lassen sich zuordnen.
- Jede Nacharbeit, auch eine kleine, ist **nicht** bestanden. Sie geht als Befund zurück: Was musste geändert werden, an welchem Feld?

## Schritt 4 — Freigabe

Erst wenn Schritt 2 beantwortet und Schritt 3 bestanden ist:

1. Antworten einarbeiten (Schlüsseltabelle, ggf. Schreiber), mit Tests.
2. `reconciled: true` und `importVerified: true` setzen. Im Kopfkommentar jeweils festhalten: Kanzlei, Datum, Version der Probe (SHA-256 aus Schritt 1).
3. Erster echter Lauf über die Oberfläche. Dabei die befüllte Laufliste im Visual Loop nachholen (Spec 22, Offen 5).
4. Spec 22 auf ✅, Changelog-Eintrag.
