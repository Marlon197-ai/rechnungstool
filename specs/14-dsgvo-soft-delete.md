# 14 — DSGVO Soft-Delete & Admin-Pfad

**Status:** 🚧

## Ziel
Nach diesem Paket kann ein Nutzer sein Konto selbst löschen lassen, ohne dass die App eine ihrer beiden gesetzlichen Pflichten bricht. Der Antrag läuft in der App, sperrt das Konto sofort und wird nach **30 Tagen Karenz** automatisch ausgeführt: personenbezogene Stammdaten werden anonymisiert, Daten ohne Aufbewahrungspflicht (Entwürfe, Import-Jobs, deren Quelldateien) werden **hart gelöscht**, finalisierte Rechnungen und ihre Artefakte bleiben **10 Jahre unverändert** liegen (Guideline 015). Der `auth.users`-Eintrag wird anonymisiert und gesperrt, **nicht gelöscht** — sonst greift keine RLS-Policy mehr und die aufbewahrungspflichtigen Daten wären für niemanden mehr erreichbar. Für den Prüfungsfall gibt es ein versioniertes Runbook, dessen Zugriffe zwingend in einem append-only Protokoll landen.

## Abhängigkeiten
- **Spec 01**: `organizations.deleted_at`, `on delete restrict` auf allen `auth.users`-FKs, das nicht-exponierte Schema `private` für `security definer`-Helfer (Lehre aus dem 01-Debrief).
- **Spec 02**: Auth-Session, `proxy.ts` mit Redirect-Matrix — dort wird die Sperre während der Karenz durchgesetzt.

**Reihenfolge-Hinweis:** 14 hängt nur an 01/02 und kann vor 04–13 gebaut werden. Eine Löschroutine, die gegen den heutigen Schemastand geschrieben ist, übersieht aber stillschweigend jede PII-Spalte, die 05 (Käuferdaten, `seller_snapshot`), 07 (Storage-Referenzen) oder 10 (Quelldateien) später hinzufügen. Deshalb ist das PII-Inventar samt Drift-Test unten **Teil der Akzeptanzkriterien**, nicht Beiwerk.

## Out of Scope
- **Datenexport / Portabilität (Art. 20)** → Backlog. Hier geht es um Löschung, nicht um Herausgabe.
- **Automatischer Ablauf der 10-Jahres-Frist** (Purge nach Fristende) → Backlog. Das Kriterium (`issue_date` + 10 Jahre) wird im Runbook dokumentiert, damit es später ein Job übernehmen kann; im MVP läuft es manuell.
- **Admin-UI in der App** → nein. Der Prüfungszugriff ist ein Runbook, keine zweite Anwendung (Angriffsfläche im selben Deployment).
- **E-Mail-Benachrichtigungen** zu Antrag, Karenz und Vollzug → Backlog (keine Mail-Infrastruktur im MVP). Antrag und Widerruf sind in der App sichtbar.
- **Löschung einzelner Rechnungen oder Ausnahmen von der Aufbewahrungspflicht** → gibt es nicht. Entwürfe löschen ist 09.
- **Verwaltung mehrerer Mitglieder** (Mitglied entfernen, Rollen) → Backlog/012. 14 behandelt nur den Fall „dieser Nutzer will weg".
- **Automatisierte Storage-Löschung durch die App** → hier bewusst als Runbook-Schritt (siehe unten). Ein Übergang auf den Worker aus 10 ist vorgesehen, aber nicht Teil dieses Pakets.

## Akzeptanzkriterien

### PII-Inventar & Drift-Schutz
- [x] `references/pii-inventar.md` listet **jede** Spalte der App-Tabellen (inkl. `auth.users` und Storage-Pfade) mit genau einer Klassifikation: `anonymisieren` · `hart löschen` · `aufbewahren (Pflicht)` · `keine PII`. Jede Pflicht-Klassifikation nennt die Rechtsgrundlage in einem Halbsatz.
- [x] Ein Test (`supabase/tests/14-pii-inventar.test.sql` o. Ä.) vergleicht `information_schema.columns` gegen das Inventar und **schlägt fehl, sobald eine unklassifizierte Spalte existiert**. Nachweis: eine Testspalte hinzufügen → Test rot; klassifizieren → grün.

### Antrag, Karenz, Widerruf
- [x] Tabelle `deletion_requests` (`user_id`, `requested_at`, `scheduled_for`, `status` ∈ `pending|cancelled|executed`, `executed_at`), RLS: ein Nutzer sieht und erzeugt ausschließlich **eigene** Zeilen; kein Fremdzugriff (Nachweis mit zweitem Kontext).
- [x] „Konto löschen" in der App: Bestätigungs-Modal, das ausdrücklich benennt, **was gelöscht wird und was aus gesetzlicher Pflicht bleibt** (finalisierte Rechnungen, 10 Jahre) — keine Andeutung, ein klarer Satz. Auslösen setzt `scheduled_for = now() + 30 Tage`.
- [x] **Sofortige Sperre:** Ab dem Antrag lässt `proxy.ts` nur noch die Statusseite `/konto/loeschung`, den Widerruf und Logout zu; jede andere App-Route leitet dorthin. Kein Datenzugriff, keine neue Rechnung, kein Finalisieren während der Karenz.
- [x] **Widerruf** ist bis zur Ausführung möglich (`status = cancelled`) und stellt den normalen Zugang vollständig wieder her.
- [x] Ein zweiter Antrag desselben Nutzers erzeugt keine zweite offene Zeile (idempotent).

### Ausführung nach Karenz
- [x] `private.execute_due_deletions()` (`security definer`, `set search_path = ''`, im Schema `private`) verarbeitet alle fälligen Anträge und ist **idempotent** — zweifacher Lauf ändert nichts am Ergebnis und erzeugt keine Fehler.
- [x] Der Lauf ist **zeitgesteuert** (pg_cron oder gleichwertig; Verfügbarkeit vorab per MCP `list_extensions` geprüft). Fällt der Job aus, holt der nächste Lauf alle überfälligen Anträge nach.
- [x] **`auth.users`:** E-Mail auf einen nicht zustellbaren, nicht rückführbaren Platzhalter, Passwort invalidiert, Metadaten geleert, Konto gesperrt — Zeile bleibt bestehen. Die dafür unterstützte Vorgehensweise ist per Context7 belegt (kein Raten am Auth-Schema).
- [x] **`profiles` / `organizations`:** Firmierung, Adresse, USt-IdNr., Steuernummer, Hinweistexte neutralisiert; `organizations.deleted_at` gesetzt. Der Mandant erscheint nirgends mehr als aktive Organisation.
- [x] **Hart gelöscht:** alle Entwürfe (`status = 'draft'`) samt Positionen, alle `import_jobs` und alle Quelldateien, die zu **keiner** finalisierten Rechnung gehören.
- [x] **Unberührt:** jede finalisierte oder stornierte Rechnung, ihre Positionen, ihr `seller_snapshot`, ihre Käuferdaten und ihre archivierten Artefakte — inklusive der Quelldateien finalisierter Rechnungen (014). Nachweis per `execute_sql` vorher/nachher: identische Zeilen, identische Beträge, identische Storage-Pfade.
- [x] **Storage-Naht, explizit:** Die zu entfernenden Objektpfade schreibt der Lauf in `pending_storage_deletions`; die physische Löschung erfolgt als **protokollierter Runbook-Schritt** (kein Service-Role-Key im App-Code, `rules/security.md`). Die Tabelle ist damit die belastbare Arbeitsliste, nicht ein vergessener Rest. *(DB-Seite belegt; der `--apply`-Lauf von `tools/purge-storage.ts` steht aus — siehe Debrief.)*
- [x] Der Lauf schreibt **keine** PII in Logs oder Fehlermeldungen — protokolliert werden IDs und Zählwerte.

### Admin-Pfad & Protokoll
- [x] `admin_access_log` ist **append-only**: kein `update`, kein `delete` (per Trigger erzwungen, Nachweis mit `42501`), keine Policy für normale Nutzer (Muster `invoice_counters` aus 01). Felder: Zeitpunkt, ausführende Person, betroffene Organisation, Anlass, ausgeführtes Skript.
- [x] `references/runbooks/dsgvo-loeschung.md` und `references/runbooks/pruefungszugriff.md` existieren: Voraussetzungen, exakte Schritte, Protokollpflicht als **erster** Schritt, Abbruchbedingungen, Nachweis am Ende. `rules/tech-stack.md` führt den neuen Ordner in der Ordnerstruktur.
- [x] Ein Prüfungszugriff wurde **einmal geübt**: archivierte Rechnungen einer anonymisierten Organisation über das Runbook gelesen, Protokollzeile vorhanden, Rechnungsdaten unverändert.

### Übergreifend
- [x] `get_advisors` (security) meldet keine neuen Findings — insbesondere keine Tabelle ohne RLS und keine DEFINER-Funktion mit veränderbarem `search_path`. *(Drei neue INFO `rls_enabled_no_policy` für `admin_access_log`, `pending_storage_deletions` und `private.pii_inventory` — dieselbe Klasse wie das vorbestehende `invoice_counters` und genau die beabsichtigte Bauweise: RLS an, keine Policy, kein Grant.)*
- [x] Visual Verification (Light **und** Dark): Lösch-Einstieg in den Kontoeinstellungen, Bestätigungs-Modal, Statusseite während der Karenz (mit Restzeit und Widerruf), Zustand nach Widerruf.
- [x] `npm run typecheck`, `npm run build`, `npm run lint` grün.

## Tasks
1. **Context7 (Pflicht):** unterstützte Anonymisierung/Sperrung eines Supabase-Auth-Nutzers **ohne** Service-Role-Key im App-Pfad (DB-seitig, `security definer`) inklusive der Felder, die dabei angefasst werden dürfen; `pg_cron` in Supabase (Verfügbarkeit, Einrichtung, Zeitzone); Supabase-Storage-Löschung serverseitig. Nichts davon aus dem Gedächtnis.
2. **Bestand prüfen:** `list_tables`, `list_extensions` per MCP — Schemastand und ob `pg_cron` verfügbar ist, bevor der Scheduler-Weg festgelegt wird.
3. **PII-Inventar** schreiben (`references/pii-inventar.md`) und den Drift-Test dazu bauen. Zuerst, nicht zuletzt — er definiert, was die Löschroutine überhaupt anfassen muss.
4. **Migration `deletion_requests`:** Tabelle + RLS + Index auf `scheduled_for`; `pending_storage_deletions`; `admin_access_log` mit Append-only-Trigger.
5. **Migration `execute_due_deletions`:** `private.execute_due_deletions()` (DEFINER, `search_path = ''`) mit den vier Blöcken Anonymisieren · Hart löschen · Aufbewahren (no-op, aber explizit dokumentiert) · Storage-Pfade sammeln. Idempotent. Danach Scheduler einrichten.
6. **App-Seite:** Server Action „Konto löschen"/„Widerruf" (zod-validiert), Statusseite `/konto/loeschung`, Sperre in `proxy.ts` (Redirect-Matrix aus 02 erweitern), Bestätigungs-Modal mit dem Aufbewahrungs-Satz.
7. **Runbooks** schreiben, Storage-Löschschritt und Prüfungszugriff einmal real durchspielen, `rules/tech-stack.md` um den Ordner ergänzen.
8. **Guideline 020** eintragen, 015 als „präzisiert durch 020" markieren (inkl. der Korrektur `accounts` → `organizations`).
9. **Verifikation** nach `rules/verification.md`, Typ „Schema/RLS" + „Auth-Flow" + „UI-Komponente".

## Validation
- **Testaufbau:** zwei Organisationen mit je einem Nutzer; in Org A eine finalisierte Rechnung (mit Artefakten), eine stornierte samt Storno-Beleg, zwei Entwürfe, ein Import-Job mit Quelldatei; Org B als Kontrollgruppe.
- **Antrag/Karenz:** Löschung auslösen → `deletion_requests` mit `scheduled_for` +30 Tage; jede App-Route außer Statusseite/Logout leitet um (curl-Matrix wie in 02); zweiter Antrag erzeugt keine zweite Zeile.
- **Widerruf:** widerrufen → Status `cancelled`, voller Zugang wieder da, keine Daten verändert.
- **Ausführung:** `scheduled_for` in die Vergangenheit setzen, Lauf anstoßen → `execute_sql` zeigt: `auth.users`-E-Mail anonymisiert und gesperrt, `profiles`/`organizations` neutralisiert + `deleted_at`, Entwürfe und Import-Jobs **weg**, finalisierte/stornierte Rechnungen **byte-gleich** (Beträge, `seller_snapshot`, Käuferdaten, Storage-Pfade vorher/nachher gegenübergestellt).
- **Idempotenz:** Lauf ein zweites Mal → keine Änderung, kein Fehler.
- **Isolation:** Org B ist nach dem Lauf vollständig unverändert (Zeilenzahlen und Summen vorher/nachher).
- **Storage:** `pending_storage_deletions` enthält genau die Pfade der gelöschten Entwürfe/Import-Quelldateien und **keinen** Pfad einer finalisierten Rechnung; Runbook-Schritt ausführen → Objekte weg, Protokollzeile geschrieben.
- **Append-only:** `update`/`delete` auf `admin_access_log` → `42501`.
- **Prüfungszugriff:** Runbook durchspielen → archivierte Rechnung der anonymisierten Org gelesen, Protokollzeile vorhanden, Daten unverändert.
- **Drift-Test:** Spalte testweise ergänzen → Test rot; klassifizieren → grün. Ausgabe zeigen.
- **Advisors:** `get_advisors` ohne neue Findings.
- **Visual Verification Loop** (`browser-use --headed`, Light + Dark): Lösch-Einstieg, Modal, Karenz-Statusseite mit Restzeit, Zustand nach Widerruf.
- **Build-Gate:** `npm run typecheck`, `npm run build`, `npm run lint` grün — Ausgabe zeigen.
- Danach die Checkliste aus `rules/verification.md` durchlaufen. Testdaten anschließend entfernen.

## Relevante Rules/Skills
- `rules/security.md` — Löschung vs. Aufbewahrung als Teil des Datenmodells, kein Service-Role-Key im App-Code, keine PII in Logs, DEFINER-Helfer im Schema `private`.
- `rules/invoicing.md` — finalisierte Rechnungen sind unveränderbar und aufbewahrungspflichtig; die Löschroutine darf sie nicht anfassen.
- `rules/code-conventions.md` — zod-validierte Server Actions, keine Rechenlogik hier, klare Fehlerpfade.
- `rules/design-system.md` — Bestätigungs-Modal mit ausdrücklicher Konsequenz (Muster „Finalisieren"), eigener Zustand für die Karenzseite.
- `rules/verification.md` — Typ „Schema/RLS" (zwei Kontexte, Negativfall Pflicht) + „Auth-Flow" (Sperre, Session, Redirect-Matrix) + „UI-Komponente".
- `guidelines.md` 015 (Soft-Delete + Archiv, `on delete restrict`, Admin-Pfad als Teil des Pakets), **020** (hier zu schreiben), 014 (Quelldateien 10 Jahre), 012 (Mandanten-Scope), 004 (Unveränderbarkeit).
- `learning.md` (23.07.2026) — DEFINER-Funktionen gehören ins Schema `private`, sonst granten Supabase-Defaults sie an `anon`/`authenticated`.
- Context7 MCP — Pflicht bei Auth-Anonymisierung, pg_cron, Storage-Löschung.

## Debrief

**Was länger gedauert hat als gedacht:** nichts Fachliches — die drei Migrationen und die Löschroutine standen zügig. Zeit gekostet haben zwei Postgres-Details, die beide erst im Testlauf auftauchten (siehe unten), und die Umgebung: Der Publishable Key in `.env` wird von Supabase abgewiesen, weshalb Dev-Server **und** E2E-Skript ihn als Prozessvariable mitbekommen mussten. Das betrifft nicht nur dieses Paket — `scripts/e2e-mandant.ts` scheitert genauso.

**Welche Annahme falsch war — zwei, beide in `learning.md`:**

1. **„`authenticated` kann `private.deletion_grace()` nicht aufrufen, also taugt die Funktion nicht als Spalten-Default."** Falsch herum gedacht. Das Schema-`USAGE` wird bei der **Namensauflösung** geprüft, nicht bei der Ausführung: In einem gespeicherten Ausdruck (Default, Policy) steht die Funktion längst als OID, und nur noch `EXECUTE` zählt. Deshalb funktioniert `private.is_member()` seit Spec 01 in jeder Policy, während derselbe Aufruf im Testskript mit `42501 permission denied for schema private` stirbt. Die 30 Tage stehen jetzt an genau einer Stelle.

2. **„Ein `redirect()` in einer Server Action rendert die Shell neu."** Tut es nicht — der App Router navigiert client-seitig und behält das gemeinsame Layout. Die Karenz-Statusseite erschien im Klickpfad deshalb mit voller Hauptnavigation, obwohl das Layout sie ausblendet; beim harten Neuladen war alles richtig, und genau deswegen war der E2E-Lauf grün. **Gefunden hat es nur der Screenshot.** Behoben mit `refresh()` vor `redirect()`.

**Was am Trigger nachgezogen wurde:** Die erste Fassung ließ `pending -> cancelled` und `pending -> executed` für *jeden* Aufrufer zu und verstellte damit auch dem Backend jede andere Änderung (`update ... set scheduled_for` scheiterte als „unzulässiger Statuswechsel pending -> pending"). Die Zusage, die zählt, ist enger: **eine Nutzersitzung** darf die Frist nicht verkürzen, den Vollzug nicht setzen, den Antrag nicht löschen. Für postgres wäre dieselbe Sperre Theater — wer die Tabelle besitzt, schaltet den Trigger ab. Der Trigger unterscheidet jetzt über `auth.uid()` und lässt das Backend durch, sichtbar und begründet.

**Der Drift-Test hat beim ersten Lauf sofort etwas gefunden:** `import_jobs.retry_count` fehlte im Inventar. Genau der Fall, für den er gebaut ist — beim Durchlesen wäre die Spalte nicht aufgefallen.

**Offen (Spec bleibt 🚧):** Der `--apply`-Lauf von `tools/purge-storage.ts` ist nicht gefahren, weil in dieser Umgebung kein `SUPABASE_SERVICE_ROLE_KEY` vorliegt. Belegt ist alles davor: `pending_storage_deletions` enthält nach dem Lauf genau den Pfad der gelöschten Import-Quelldatei und **keinen** Artefaktpfad eines aufbewahrten Belegs (Test 9a–9c, dazu der geübte Fall). Was fehlt, ist der Nachweis, dass die Objekte danach wirklich aus dem Bucket verschwinden. Ein Lauf mit gesetztem Key schließt das.

**Nachträge, die dieses Paket nicht mehr braucht:** guidelines **020** stand bereits geschrieben, 015 trug den Verweis „präzisiert durch 020" samt der Korrektur `accounts` → `organizations` — Task 8 war beim Beginn schon erledigt.
