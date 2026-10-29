# Runbook — DSGVO-Löschung ausführen

**Gilt für:** Spec 14, guidelines 015/020 · **Stand:** 13.08.2026

Der Normalfall braucht dieses Runbook **nicht**: Der Löschlauf ist zeitgesteuert (`cron.job` → `dsgvo-loeschlauf`, täglich 03:15 **UTC**) und holt jeden überfälligen Antrag beim nächsten Lauf nach. Dieses Dokument ist für die beiden Fälle, in denen ein Mensch eingreifen muss:

1. **Der Storage-Schritt** — die physische Dateilöschung, die der Lauf bewusst nicht selbst macht.
2. **Der Scheduler ist ausgefallen** und der Lauf soll von Hand angestoßen werden.

## Voraussetzungen

| Was | Warum |
|---|---|
| Zugriff auf die Datenbank als `postgres` (Supabase MCP oder SQL-Editor) | `private.execute_due_deletions()` ist nur für den Eigentümer ausführbar |
| `SUPABASE_SERVICE_ROLE_KEY` in der Umgebung, aus der `tools/purge-storage.ts` läuft | Der Bucket kennt kein `delete` für Nutzersessions (Spec 07), und ein `delete` auf `storage.objects` entfernt nur die Zeile, nicht die Datei |
| Ein benannter Anlass und eine benannte Person | Beides geht ins Protokoll — ohne sie wird nicht angefangen |

Der Service-Role-Key steht **nie** im App-Code (`rules/security.md`). Er lebt in der Umgebung, aus der dieses Runbook ausgeführt wird, und nirgends sonst.

## Schritt 1 — Protokollzeile schreiben. Zuerst.

```sql
insert into public.admin_access_log (actor, organization_id, purpose, script)
values ('<Vorname Nachname>', '<org-uuid oder null>',
        '<Anlass, ein Satz>', 'references/runbooks/dsgvo-loeschung.md');
```

Das Protokoll ist append-only (Trigger, `42501` auf `update`/`delete`/`truncate`). Eine Zeile, die erst nach getaner Arbeit geschrieben wird, fehlt genau dann, wenn etwas schiefging — also im einzigen Fall, in dem sie gebraucht wird.

`tools/purge-storage.ts` schreibt seine Zeile selbst; für Schritt 2 und 3 ist sie von Hand zu setzen.

## Schritt 0 — Die monatliche Sichtprüfung (auch ohne Anlass)

Seit dem Review 05.09.2026 (S4) gibt es dafür **eine** Abfrage. Sie ist kein Teil eines Löschvorgangs, sondern der Termin, an dem auffällt, dass keiner stattgefunden hat:

```sql
select private.deletion_health();
```

```json
{"last_run_at": "2026-09-05T03:15:00+00:00", "requests_overdue": 0,
 "requests_blocked_shared": 0, "storage_open": 0, "storage_open_older_than_7d": 0}
```

**Schwellen — jede davon ist ein Auftrag, keine Kenntnisnahme:**

| Feld | Erwartung | Was zu tun ist |
|---|---|---|
| `last_run_at` | jünger als 48 Stunden | Der Scheduler steht → Schritt 2, dann Schritt 3 von Hand. |
| `requests_overdue` | `0` | Ein fälliger Antrag ist nicht ausgeführt worden → Schritt 3. |
| `requests_blocked_shared` | `0` | Der Mandant hat weitere Mitglieder; der Lauf rührt ihn nicht an und der Antrag bleibt offen. Von Hand entscheiden (siehe Schritt 3). |
| `storage_open` | `0` | Die Arbeitsliste ist nicht abgearbeitet → Schritt 4. |
| `storage_open_older_than_7d` | `0` | **Ein Löschantrag gilt als vollzogen, während die Datei noch im Speicher liegt.** Art. 17 sagt „unverzüglich" — Schritt 4 heute, nicht demnächst. |

Ohne diesen Schritt fiel beides nicht auf: Beim Review lag ein Pfad seit 23 Tagen offen, und der zugehörige Antrag stand auf `executed`.

## Schritt 2 — Lage feststellen

```sql
-- Was ist fällig, was ist offen?
select id, user_id, requested_at, scheduled_for, status
  from public.deletion_requests
 where status = 'pending'
 order by scheduled_for;

-- Läuft der Scheduler?
select jobid, jobname, schedule, active from cron.job where jobname = 'dsgvo-loeschlauf';
select status, return_message, start_time
  from cron.job_run_details
 where jobid = (select jobid from cron.job where jobname = 'dsgvo-loeschlauf')
 order by start_time desc limit 5;
```

**Abbruchbedingung:** Steht ein Antrag mit `scheduled_for` in der Zukunft, wird er nicht angefasst. Die Karenzfrist ist eine Zusage an den Nutzer, keine Empfehlung.

## Schritt 3 — Lauf anstoßen (nur bei ausgefallenem Scheduler)

```sql
select private.execute_due_deletions();
```

Die Funktion ist idempotent: Sie greift nur `status = 'pending' and scheduled_for <= now()` und sperrt die Zeilen mit `for update skip locked`. Ein zweiter Aufruf findet nichts mehr und meldet Nullen. Rückgabe sind ausschließlich Zählwerte — keine PII (`rules/security.md`).

```json
{"requests": 1, "organizations": 1, "blocked_shared": 0,
 "drafts_deleted": 2, "import_jobs_deleted": 1, "storage_paths_queued": 1,
 "storage_open": 1, "requests_overdue": 0}
```

Dieselben Zahlen stehen danach als Zeile in `public.deletion_run_log` — der Rückgabewert allein wäre für den Cron-Lauf verloren (Review 05.09.2026, S4).

**`blocked_shared` > 0** heißt: Der Nutzer ist Mitglied eines Mandanten mit weiteren Mitgliedern. Dann wird **der ganze Antrag nicht ausgeführt** und bleibt auf `pending` — das Konto bleibt gesperrt, der Fall taucht in Schritt 0 als überfällig auf. Bis zum Review 05.09.2026 (S5) wurde stattdessen nur der Mandant übersprungen und der Antrag als `executed` gebucht: Das Konto war anonymisiert, die Kontaktdaten des Antragstellers standen weiter im geteilten Profil, und der Status behauptete eine Löschung, die es nicht gab. Der Fall gehört an den Betreiber gemeldet und von Hand entschieden — Mitglieder-Verwaltung ist nicht Teil von Spec 14 (Backlog/012).

## Schritt 4 — Storage-Schritt

Der Lauf schreibt die zu entfernenden Objektpfade in `public.pending_storage_deletions`. Diese Tabelle ist die verbindliche Arbeitsliste.

```bash
# Erst der Probelauf — er löscht nichts und zeigt, was passieren würde.
npx tsx tools/purge-storage.ts --actor "Vorname Nachname" --purpose "DSGVO-Löschung <org-uuid>"

# Dann, nach Sichtprüfung der Liste:
npx tsx tools/purge-storage.ts --actor "Vorname Nachname" --purpose "DSGVO-Löschung <org-uuid>" --apply
```

Das Werkzeug arbeitet in dieser Reihenfolge: Protokollzeile → Arbeitsliste lesen → **Gegenprobe** → löschen → Arbeitsliste abhaken → Nachweis.

**Abbruchbedingungen des Werkzeugs** (alle brechen ab, bevor irgendetwas gelöscht wird):

- Ein vorgemerkter Pfad gehört zum Artefakt einer finalisierten oder stornierten Rechnung → **Abbruch**. Der Löschlauf merkt solche Pfade nicht vor; die Gegenprobe misst das nach, statt es zu glauben. Ein GoBD-Verstoß lässt sich nicht zurückrollen.
- Ein vorgemerkter Pfad ist die Quelldatei eines aufbewahrten Belegs → **Abbruch**. Gemeint sind die Quelldatei einer festgeschriebenen Ausgangsrechnung und das Original eines Eingangsbelegs (§ 147 Abs. 1 Nr. 4 AO). Bis zum 29.10.2026 merkte der Löschlauf genau diese Originale vor (Migration `20261029120000`).
- Ein Eingangsbeleg im betroffenen Mandanten hat keinen Import-Job mehr → **Abbruch**. Das ist die Spur eines Laufs mit der alten Fassung: Sein Original ist über `import_jobs` nicht mehr zuzuordnen und könnte auf der Liste stehen. Von Hand prüfen.
- Kein `--actor` oder kein `--purpose` → Abbruch. Ohne Anlass kein Zugriff.
- Kein Service-Role-Key → Abbruch.

Bleibt das Abhaken der Arbeitsliste nach erfolgreicher Löschung hängen, meldet das Werkzeug das ausdrücklich: Die Objekte sind dann weg, die Liste aber nicht nachgeführt. Vor einem erneuten Lauf prüfen, sonst laufen die Zählwerte auseinander.

## Schritt 5 — Nachweis

```sql
-- Der Antrag ist vollzogen.
select status, executed_at from public.deletion_requests where id = '<antrag-uuid>';

-- Das Konto ist anonymisiert und gesperrt, die Zeile existiert weiter.
select id, email, banned_until is not null as gesperrt, deleted_at is not null as markiert
  from auth.users where id = '<user-uuid>';

-- Die aufbewahrungspflichtigen Belege sind unberührt.
select count(*) filter (where status <> 'draft') as belege,
       count(*) filter (where status = 'draft')  as entwuerfe,
       sum(total_gross) filter (where status <> 'draft') as summe
  from public.invoices where organization_id = '<org-uuid>';

-- Die Arbeitsliste ist abgehakt.
select object_path, deleted_at, deleted_by
  from public.pending_storage_deletions where organization_id = '<org-uuid>';
```

Erwartet: `entwuerfe = 0`, `belege` und `summe` unverändert gegenüber dem Stand vor dem Lauf, jede Zeile der Arbeitsliste mit `deleted_at` und `deleted_by`.

## Was dieses Runbook ausdrücklich nicht tut

- **Einzelne Rechnungen löschen.** Gibt es nicht. Korrektur läuft über Storno (Spec 08).
- **Die 10-Jahres-Frist abräumen.** Der Purge nach Fristende ist Backlog. Kriterium, damit ein späterer Job es übernehmen kann: `issue_date + interval '10 years' < current_date`, gerechnet auf den **Beleg**, nicht auf den Mandanten — die jüngste Rechnung bestimmt, wann der Bestand insgesamt frei wird.
- **Ein Mitglied aus einem geteilten Mandanten entfernen.** Backlog/012.
