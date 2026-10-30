# 14 — DSGVO Soft-Delete & Admin-Pfad

**Status:** ✅ — **29.10.2026:** `--apply`-Lauf gegen den lokalen Stack gefahren. Dabei wurde ein GoBD-Befund gefunden und behoben: Der Löschlauf merkte die Originale von Eingangsbelegen vor. Siehe Nachtrag am Ende. Die Migration steht für die Entwicklungsinstanz noch aus. — **Review 05.09.2026:** sieben Befunde (S1–S7), alle am selben Tag behoben und gegen die laufende Datenbank belegt. Offen bleibt unverändert allein der `--apply`-Lauf von `tools/purge-storage.ts` (fehlender Service-Role-Key in dieser Umgebung) — seit dem Review immerhin nicht mehr unbemerkt, siehe S4. Nachlese am Ende.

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
- [x] **Der Drift-Test läuft in der CI** (`db`-Job, Schritt „SQL-Test 14a"). Bis zum Review 05.09.2026 lief er nur von Hand — und war deshalb rot, ohne dass es jemand wusste (S1). Ein Schutz, den niemand startet, ist keiner.
- [x] **Das Schema `auth` ist auf Tabellenebene abgedeckt** (`private.pii_auth_tables`, Review 05.09.2026, S6): Jede Tabelle dort trägt eine von vier Handhabungen, der Test verlangt Vollständigkeit, und für „nicht verwendet" zusätzlich null Zeilen. Der Spalten-Geltungsbereich bleibt bei `users`/`identities`, wo der Lauf Feld für Feld anonymisiert.

### Antrag, Karenz, Widerruf
- [x] Tabelle `deletion_requests` (`user_id`, `requested_at`, `scheduled_for`, `status` ∈ `pending|cancelled|executed`, `executed_at`), RLS: ein Nutzer sieht und erzeugt ausschließlich **eigene** Zeilen; kein Fremdzugriff (Nachweis mit zweitem Kontext).
- [x] „Konto löschen" in der App: Bestätigungs-Modal, das ausdrücklich benennt, **was gelöscht wird und was aus gesetzlicher Pflicht bleibt** (finalisierte Rechnungen, 10 Jahre) — keine Andeutung, ein klarer Satz. Auslösen setzt `scheduled_for = now() + 30 Tage`.
- [x] **Sofortige Sperre:** Ab dem Antrag lässt `proxy.ts` nur noch die Statusseite `/konto/loeschung`, den Widerruf und Logout zu; jede andere App-Route leitet dorthin, API-Routen antworten mit `423`. Keine neue Rechnung, kein Finalisieren während der Karenz.
  *Präzisiert im Review 05.09.2026:* Die Sperre gilt **datenbankseitig für schreibende Zugriffe** (`private.account_locked()` in den Policies von `invoices`, `invoice_items`, `import_jobs`, `profiles`, `organizations`) — vorher hing sie allein am Proxy und war mit dem öffentlichen Publishable Key über PostgREST zu umgehen (S3). **Lesen bleibt erlaubt**, und zwar bewusst: Die Statusseite läuft im `(app)`-Layout, das den aktiven Mandanten auflöst; eine Sperre auf `select` würde genau die eine Seite unbrauchbar machen, die während der Karenz erreichbar sein soll.
- [x] **Die Sperre fällt geschlossen aus** (Review 05.09.2026, S2): Eine gescheiterte Abfrage nach dem offenen Antrag gilt als gesperrt, nicht als „kein Antrag". Vorher verwarf `proxy.ts` den Fehler, und jeder Timeout entsperrte das Konto lautlos. Die Entscheidung liegt in `graceGateFor` (rein, getestet); API-Routen unterscheiden `423` (gesperrt) von `503` (Status nicht prüfbar).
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
- [x] **Jeder Lauf hinterlässt eine Zeile** in `public.deletion_run_log` — auch ein Lauf ohne Arbeit (Review 05.09.2026, S4). Vorher gingen die Zählwerte im Rückgabewert an pg_cron und damit ins Nichts; ein ausgefallener Job sah aus wie ein Job ohne Arbeit. Dazu `private.deletion_health()` als Fälligkeitsüberwachung (überfällige Anträge, offene Storage-Pfade, letzter Lauf) mit festem Termin im Runbook.
- [x] **Ein Antrag, der nicht vollständig ausgeführt werden kann, bleibt offen** (Review 05.09.2026, S5): Gehört der Nutzer einem Mandanten mit weiteren Mitgliedern an, rührt der Lauf ihn nicht an und markiert den Antrag **nicht** als vollzogen. Vorher wurde nur der Mandant übersprungen, das Konto aber anonymisiert und der Antrag auf `executed` gesetzt — die Kontaktdaten des Antragstellers (BT-41/42/43) blieben stehen, und der Status behauptete eine Löschung, die nicht stattgefunden hatte.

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

## Nachlese — Review 05.09.2026 (S1–S7)

Gelesen: alle sechs Migrationen, `private.execute_due_deletions()`, `proxy.ts` samt `lib/supabase/proxy.ts`, `lib/account/*`, `tools/purge-storage.ts`, beide SQL-Tests, die Runbooks. Dazu Messungen gegen die laufende Datenbank.

**Was getragen hat.** Die Karenzfrist gehört der Datenbank: Der Client darf `insert (user_id)` und `update (status)`, mehr lassen die Spaltenrechte nicht zu, und der Trigger setzt Termine und Status selbst. Der Vollzug ist aus einer Nutzersitzung heraus nicht setzbar (`auth.uid() is not null` → `42501`), der Antrag nicht löschbar. Der Aufbewahren-Block ist ausdrücklich leer und kommentiert. Und der zeitgesteuerte Lauf läuft wirklich: 23 Läufe seit dem 14.08.2026, **alle `succeeded`**, zuletzt am Reviewtag um 03:15 UTC. `get_advisors` meldet nichts Neues.

**S1 — der Drift-Test lief in keiner Pipeline und war deshalb rot.** *(hoch)* Er ist der Kern dieser Spec, und gefunden hat der Review drei unklassifizierte Spalten in `storage.objects` (`archived_at`, `is_delete_marker`, `is_versioned`), die ein Supabase-Update mitgebracht hatte — kein Commit dieses Projekts, keine Gelegenheit, es zu bemerken. Behoben: Spalten klassifiziert (Migration `spec14_pii_inventar_storage_versioning`), und **beide** 14er-Skripte laufen jetzt im `db`-Job der CI. Die Gegenrichtung des Tests (Inventarzeile ohne Spalte) gilt dabei nur noch für `public`/`private`: In `auth` und `storage` unterscheidet sich der Spaltenbestand zwischen verwalteter Instanz und lokalem CI-Stack, und ein Test, der daran scheitert, wird wieder aus der Pipeline genommen. Die schützende Richtung — jede unklassifizierte Spalte — bleibt für alle Schemata scharf.

**S2 — die Karenzsperre war fail-open.** *(hoch)* `proxy.ts` verwarf den Fehler der Abfrage nach dem offenen Antrag; jeder Timeout, jeder Netzhänger machte aus dem gesperrten Konto ein offenes, ohne Spur. Dieselbe Glättung wie S3 in Spec 12, hier aber an einem Sicherheitsgate, wo der Ausfall wie Normalbetrieb aussieht. Jetzt zählt „unbekannt" wie „gesperrt": `graceGateFor` (rein, sechs Tests) entscheidet, API-Routen trennen `423` von `503`, und `getPendingDeletion` wirft, statt still `null` zu liefern — die Statusseite darf nicht „kein Antrag offen" behaupten, wenn sie es nicht weiß.

**S3 — „keine neue Rechnung während der Karenz" war eine Zusage der Oberfläche.** *(mittel)* Mit gültigem JWT und dem öffentlichen Publishable Key ging es an PostgREST vorbei am Proxy. Jetzt entscheidet `private.account_locked()` in den schreibenden Policies von `invoices`, `invoice_items`, `import_jobs`, `profiles` und `organizations`; die drei `for all`-Policies sind dafür in Lese- und Schreibhälfte getrennt worden. **Lesen bleibt bewusst erlaubt** (siehe Kriterium oben). `insert`/`update` scheitern laut (`42501` aus dem `with check`), `delete` trifft 0 Zeilen — eine `using`-Bedingung hat keinen Gegenpart, der werfen könnte.

**S4 — der Vollzug endete an der Storage-Naht, und niemand merkte es.** *(mittel)* Im Dev-Projekt stand ein Antrag auf `executed`, während der Pfad der zugehörigen Import-Quelldatei **seit 23 Tagen** offen in `pending_storage_deletions` lag. Art. 17 sagt „unverzüglich". Neu: `public.deletion_run_log` (eine Zeile je Lauf, auch ohne Arbeit — genau das unterscheidet „nichts zu tun" von „der Job läuft nicht mehr") und `private.deletion_health()` mit Schwellen und festem Termin als Schritt 0 des Runbooks.

**S5 — der geteilte Mandant wurde still übersprungen und trotzdem als vollzogen gebucht.** *(mittel)* Heute nicht erreichbar (kein Einladungsflow), aber der Pfad existierte und behauptete eine Löschung, die nicht stattfand. Jetzt bleibt der ganze Antrag offen; das Konto bleibt gesperrt, der Fall erscheint in `deletion_health()` und wird von Hand aufgelöst.

**S6 — der Geltungsbereich endete vor den Tabellen, die der Lauf selbst leert.** *(niedrig–mittel)* Neu `private.pii_auth_tables`: jede Tabelle im Schema `auth` mit einer von vier Handhabungen, Vollständigkeit im Drift-Test erzwungen. Die Liste hat sofort vier ungelistete Tabellen gefunden, darunter **`webauthn_credentials` und `webauthn_challenges`** — Passkeys hängen an `user_id`, und die Löschroutine räumt sie nicht. Beide sind heute leer (gemessen), weil die App nur E-Mail und Passwort anbietet; sie stehen deshalb als `nicht verwendet` mit der Auflage **null Zeilen**. Entsteht dort je eine Zeile, wird der Test rot, bevor der erste Antrag darüber läuft. Zur zweiten Hälfte von S6: `auth.identities.provider_id` ist als „anonymisieren" klassifiziert, wird aber nicht angefasst — beim E-Mail-Anbieter ist der Wert die `user_id` (gemessen: alle drei Identitäten) und damit unkritisch. Statt die Klassifikation zu verbiegen, verlangt der Test jetzt, dass es **keine** Identität außerhalb des E-Mail-Anbieters gibt.

**S7 — die letzte Prüfung vor der unumkehrbaren Löschung baute einen Filter aus rohen Objektpfaden.** *(niedrig)* Ein Fehler darin hätte abgebrochen (fail-closed), eine still nicht greifende Filterform hätte die Gegenprobe aber „bestehen" lassen. `tools/purge-storage.ts` holt jetzt die aufbewahrten Belege der betroffenen Mandanten und vergleicht die Mengen **im Code**; eine abgeschnittene Liste (> 10.000 Belege) bricht ab, statt eine unvollständige Gegenprobe als bestanden auszugeben.

**Belegt** (Supabase MCP, jede Prüfung in einer Transaktion mit `rollback`): Drift-Test vollständig grün; S3-Gegenprobe mit echtem Nutzer (schreiben gesperrt in fünf Tabellen, lesen möglich, Widerruf gibt das Schreiben zurück); S5-Gegenprobe mit geteiltem Mandanten (`blocked_shared = 1`, Antrag bleibt `pending`, Konto unangetastet, Fall in `deletion_health()` sichtbar); Leerlauf des Laufs schreibt seine Protokollzeile; auth-Tabellenliste vollständig, „nicht verwendet" leer, nur E-Mail-Identitäten. Dazu `npm test` (147), `typecheck`, `lint`, `build`.

**Nicht belegt:** der `--apply`-Lauf des Storage-Schritts (unverändert, kein Service-Role-Key hier) und die Integration der neuen Prüfabschnitte in `14-dsgvo-soft-delete.test.sql` — die läuft erstmals in der CI, weil der lokale Supabase-Stack auf diesem Rechner nicht startet (Port 54322).

## Debrief

**Was länger gedauert hat als gedacht:** nichts Fachliches — die drei Migrationen und die Löschroutine standen zügig. Zeit gekostet haben zwei Postgres-Details, die beide erst im Testlauf auftauchten (siehe unten), und die Umgebung: Der Publishable Key in `.env` wird von Supabase abgewiesen, weshalb Dev-Server **und** E2E-Skript ihn als Prozessvariable mitbekommen mussten. Das betrifft nicht nur dieses Paket — `scripts/e2e-mandant.ts` scheitert genauso.

**Welche Annahme falsch war — zwei, beide in `learning.md`:**

1. **„`authenticated` kann `private.deletion_grace()` nicht aufrufen, also taugt die Funktion nicht als Spalten-Default."** Falsch herum gedacht. Das Schema-`USAGE` wird bei der **Namensauflösung** geprüft, nicht bei der Ausführung: In einem gespeicherten Ausdruck (Default, Policy) steht die Funktion längst als OID, und nur noch `EXECUTE` zählt. Deshalb funktioniert `private.is_member()` seit Spec 01 in jeder Policy, während derselbe Aufruf im Testskript mit `42501 permission denied for schema private` stirbt. Die 30 Tage stehen jetzt an genau einer Stelle.

2. **„Ein `redirect()` in einer Server Action rendert die Shell neu."** Tut es nicht — der App Router navigiert client-seitig und behält das gemeinsame Layout. Die Karenz-Statusseite erschien im Klickpfad deshalb mit voller Hauptnavigation, obwohl das Layout sie ausblendet; beim harten Neuladen war alles richtig, und genau deswegen war der E2E-Lauf grün. **Gefunden hat es nur der Screenshot.** Behoben mit `refresh()` vor `redirect()`.

**Was am Trigger nachgezogen wurde:** Die erste Fassung ließ `pending -> cancelled` und `pending -> executed` für *jeden* Aufrufer zu und verstellte damit auch dem Backend jede andere Änderung (`update ... set scheduled_for` scheiterte als „unzulässiger Statuswechsel pending -> pending"). Die Zusage, die zählt, ist enger: **eine Nutzersitzung** darf die Frist nicht verkürzen, den Vollzug nicht setzen, den Antrag nicht löschen. Für postgres wäre dieselbe Sperre Theater — wer die Tabelle besitzt, schaltet den Trigger ab. Der Trigger unterscheidet jetzt über `auth.uid()` und lässt das Backend durch, sichtbar und begründet.

**Der Drift-Test hat beim ersten Lauf sofort etwas gefunden:** `import_jobs.retry_count` fehlte im Inventar. Genau der Fall, für den er gebaut ist — beim Durchlesen wäre die Spalte nicht aufgefallen.

**Offen (Spec bleibt 🚧):** Der `--apply`-Lauf von `tools/purge-storage.ts` ist nicht gefahren, weil in dieser Umgebung kein `SUPABASE_SERVICE_ROLE_KEY` vorliegt. Belegt ist alles davor: `pending_storage_deletions` enthält nach dem Lauf genau den Pfad der gelöschten Import-Quelldatei und **keinen** Artefaktpfad eines aufbewahrten Belegs (Test 9a–9c, dazu der geübte Fall). Was fehlt, ist der Nachweis, dass die Objekte danach wirklich aus dem Bucket verschwinden. Ein Lauf mit gesetztem Key schließt das.

**Nachträge, die dieses Paket nicht mehr braucht:** guidelines **020** stand bereits geschrieben, 015 trug den Verweis „präzisiert durch 020" samt der Korrektur `accounts` → `organizations` — Task 8 war beim Beginn schon erledigt.

## Nachtrag — `--apply`-Lauf am 29.10.2026, Befund Eingangsbelege

**Gegen den lokalen Stack.** Den Service-Role-Key reicht das lokale Startskript als Prozessvariable an das Werkzeug, er lief nicht durch Shell oder Transkript. Antragsteller war Konto A mit 11 festgeschriebenen Belegen und 7 Eingangsbelegen aus dem Visual Loop von Spec 18–21. Dazu kam ein Ausgangs-Import ohne Beleg, damit die Arbeitsliste etwas Löschbares enthält.

**Befund (GoBD, hoch), vor dem Lauf gefunden.** `private.execute_due_deletions()` kannte nur `import_jobs.invoice_id`. Eingangsbelege hängen seit Spec 17/18 über `incoming_invoice_id` an ihrem Job, `invoice_id` ist dort null. Der Lauf hielt deshalb jeden Eingangs-Job für „ohne aufbewahrten Beleg“. B1 merkte das Original (`{org}/imports/{job}/quelle.*`) zur physischen Löschung vor, B2 löschte den Job. Die Zeile in `incoming_invoices` blieb ohne ihr Original stehen. `source_snapshot` ist nur die geparste Fassung. Gemessen in einer zurückgerollten Transaktion: `storage_paths_queued: 7`, `import_jobs_deleted: 7`, darunter drei freigegebene Belege. Die Gegenprobe in `tools/purge-storage.ts` sah nur Artefakte von Ausgangsrechnungen, `--apply` hätte die sieben Originale gelöscht. Der Kommentar der Spec-17-Migration („der Löschlauf fasst diese Tabellen folgerichtig nicht an“) stimmte für die Tabellen, aber nicht für die Dateien.

**Behoben:**
- **Migration `20261029120000_spec14_eingangsbelege_aufbewahren.sql`:** B1 und B2 lassen Jobs mit `incoming_invoice_id` stehen. Der Diff zur Vorfassung besteht aus genau diesen zwei Bedingungen und Kommentaren.
- **`tools/purge-storage.ts`:** Die Gegenprobe gleicht zusätzlich alle aufbewahrten Quelldateien ab, also von Ausgangs- und Eingangsbelegen. Sie bricht außerdem ab, wenn ein Eingangsbeleg ohne Job dasteht. Das ist die Spur eines Laufs mit der alten Fassung, dessen Original sich nicht mehr zuordnen lässt.
- **`14-dsgvo-soft-delete.test.sql`:** neue Fixture „Eingangsbeleg mit Original“, Prüfungen 7e und 7f. **Rot gegen die alte Fassung** („FAIL 6c: der Lauf loeschte 2 Import-Jobs statt einem“), grün gegen die neue. Alle 34 SQL-Skripte sind lokal grün.

**Der Lauf:**
- `execute_due_deletions()` → `import_jobs_deleted: 1`, `storage_paths_queued: 1`. Vorgemerkt ist nur der Testimport.
- Der Probelauf zeigt genau diesen Pfad. Die Gegenprobe meldet „1 Pfad gegen 11 aufbewahrte Belege und 7 aufbewahrte Quelldateien“.
- Gegenprobe der Sperre: Ein untergeschobenes Eingangsoriginal bricht auch mit `--apply` ab, nichts wird gelöscht.
- `--apply` → „1 Objekt entfernt und abgehakt“, „Nachweis: kein vorgemerktes Objekt ist mehr auffindbar“.
- Bestand im Bucket vorher und nachher: Es fehlt genau die eine Datei. Alle 11 Beleg-PDFs und alle 7 Eingangsoriginale samt Job sind noch da.
- `deletion_health()` zeigt `storage_open: 0`. In `admin_access_log` stehen alle drei Aufrufe (Probelauf, Gegenprobe, `--apply`).

**Nicht eigens provoziert:** der Abbruch „Eingangsbeleg ohne Job“. Dafür müsste ein Eingangs-Job gelöscht werden, und das ließe sich lokal nur durch Umgehen des Link-Wächters nachstellen. Die Bedingung ist eine reine Mengendifferenz im Code.

**Entwicklungsinstanz:** Nicht betroffen, lesend geprüft. Es gibt einen vollzogenen Antrag, und dessen einziger vorgemerkter Quellpfad liegt in einem Mandanten ohne Eingangsbelege. Kein Eingangsbeleg steht ohne Job da. Die Migration ist dort **noch nicht eingespielt**. Bis dahin vollzieht der nächtliche Lauf einen künftigen Antrag mit der alten Fassung. Die Dateien selbst schützt dann die neue Gegenprobe im Werkzeug.
