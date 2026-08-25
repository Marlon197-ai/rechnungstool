# Runbook — Prüfungszugriff auf archivierte Belege

**Gilt für:** Spec 14, guidelines 015/020 · **Stand:** 13.08.2026

Nach einer ausgeführten Kontolöschung sind die aufbewahrungspflichtigen Belege weiterhin da — aber niemand kann sie mehr über die App sehen: Das Konto ist gesperrt, die Organisation trägt `deleted_at`, und die Stammdaten sind anonymisiert. Genau dieser Zustand ist gewollt (guidelines 015). Für den Prüfungsfall — Betriebsprüfung, Auskunftsersuchen, Streit über einen Beleg — gibt es diesen Weg, und nur diesen.

**Es gibt bewusst keine Admin-UI.** Eine zweite Anwendung im selben Deployment wäre eine zweite Angriffsfläche, und sie wäre täglich erreichbar statt einmal im Jahr benutzt.

## Voraussetzungen

| Was | Warum |
|---|---|
| Datenbankzugriff als `postgres` (Supabase MCP oder SQL-Editor) | Die Belege liegen hinter RLS, die ohne gültige Session niemanden durchlässt |
| `SUPABASE_SERVICE_ROLE_KEY` — **nur** wenn Artefaktdateien herausgegeben werden sollen | Der Bucket ist nicht öffentlich; ohne Session gibt es keine signierte URL |
| Ein benannter Anlass und eine benannte Person | Beides geht ins Protokoll — ohne sie wird nicht angefangen |
| Ein dokumentierter Auslöser (Prüfungsanordnung, Auskunftsersuchen, Ticket) | Der Anlass steht im Protokoll, der Beleg dafür in der Akte |

## Schritt 1 — Protokollzeile schreiben. Zuerst.

```sql
insert into public.admin_access_log (actor, organization_id, purpose, script)
values ('<Vorname Nachname>', '<org-uuid>',
        '<Anlass, ein Satz — z. B. Betriebspruefung FA <X>, Az. <Y>>',
        'references/runbooks/pruefungszugriff.md')
returning id, occurred_at;
```

Append-only, per Trigger erzwungen: `update`, `delete` und `truncate` scheitern mit `42501`. Wer diesen Schritt überspringt, hinterlässt einen Zugriff ohne Spur — und das ist der einzige Fehler in diesem Runbook, der sich nachträglich nicht mehr heilen lässt.

## Schritt 2 — Die Organisation identifizieren

Der Weg führt über den Löschantrag, nicht über einen Namen — Namen sind nach der Anonymisierung weg.

```sql
select d.id as antrag, d.user_id, d.requested_at, d.executed_at,
       m.organization_id, o.name, o.deleted_at
  from public.deletion_requests d
  join public.memberships m on m.user_id = d.user_id
  join public.organizations o on o.id = m.organization_id
 where d.status = 'executed'
 order by d.executed_at desc;
```

Ist die betroffene Person nur über ihre frühere E-Mail bekannt, hilft die Datenbank nicht weiter — die Adresse ist ersetzt. Die Zuordnung läuft dann über die **Rechnungsnummer** oder die Käuferdaten aus dem Vorgang:

```sql
select id, organization_id, number, issue_date, total_gross
  from public.invoices
 where number = '<RE-JJJJ-NNNN>';
```

## Schritt 3 — Belege lesen

```sql
-- Der Bestand der Organisation, unverändert seit dem Vollzug.
select id, number, status, document_type, issue_date, service_date,
       buyer_name, buyer_postal_code, buyer_city, buyer_vat_id,
       total_net, total_tax, total_gross, tax_breakdown,
       seller_snapshot, artifact_pdf_path, artifact_xml_path
  from public.invoices
 where organization_id = '<org-uuid>' and status <> 'draft'
 order by number;

-- Positionen dazu.
select i.number, p.position, p.description, p.quantity, p.unit_price,
       p.tax_rate, p.tax_category, p.line_net
  from public.invoice_items p
  join public.invoices i on i.id = p.invoice_id
 where i.organization_id = '<org-uuid>'
 order by i.number, p.position;
```

Der **Verkäufer** steht in `seller_snapshot`, nicht in `profiles`: Die Stammdaten sind anonymisiert, der Beleg trägt seinen eigenen, beim Finalisieren eingefrorenen Stand (Spec 07). Das ist der Grund, warum die Anonymisierung die Belege nicht beschädigt.

## Schritt 4 — Artefaktdateien herausgeben (nur wenn verlangt)

Die archivierten Dateien liegen im Bucket `invoices` unter den Pfaden aus Schritt 3. Ohne Nutzersession greift keine Storage-Policy — der Zugriff läuft über den Service-Role-Key oder über das Supabase-Dashboard (Storage → `invoices` → Pfad).

```bash
# Signierte URL, eine Stunde gültig. Der Key kommt aus der Umgebung, nie aus einer Datei im Repo.
curl -s -X POST \
  "$SUPABASE_URL/storage/v1/object/sign/invoices/<org-uuid>/<invoice-uuid>/zugferd.pdf" \
  -H "Authorization: Bearer $SUPABASE_SERVICE_ROLE_KEY" \
  -H "Content-Type: application/json" \
  -d '{"expiresIn": 3600}'
```

**Abbruchbedingung:** Herausgegeben wird genau, wonach gefragt wurde — ein Beleg, ein Zeitraum, ein Mandant. Ein vollständiger Bucket-Export ist kein Prüfungszugriff.

## Schritt 5 — Nachweis, dass nichts verändert wurde

Vor **und** nach dem Zugriff denselben Fingerabdruck ziehen und vergleichen:

```sql
select md5(string_agg(private.invoice_fingerprint(id), '|' order by id)) as fingerabdruck
  from public.invoices
 where organization_id = '<org-uuid>' and status <> 'draft';
```

`private.invoice_fingerprint`, nicht die öffentliche Variante: Letztere prüft `private.is_member()` und wirft ohne gültige Session `42501 invoice not found` — sie ist für den Finalisierungs-Pfad gebaut, nicht für diesen. Der Prüfungszugriff hat definitionsgemäß keine Session.

Gleicher Wert = die Belege sind unangetastet. Verändert wären sie ohnehin nur mit erheblicher Mühe: Der Immutability-Trigger aus Spec 01 weist jedes `update` auf einen festgeschriebenen Beleg mit `42501` ab, unabhängig von der Rolle. Der Fingerabdruck ist der Beleg dafür gegenüber Dritten, nicht die Sperre selbst.

## Geübter Fall

Am 13.08.2026 einmal vollständig durchgespielt — Aufbau, Anonymisierung, Zugriff und Nachweis stehen im `changelog.md` zu Spec 14. Der geübte Mandant liegt weiterhin in der Entwicklungsdatenbank: Seine finalisierte Rechnung lässt sich nicht mehr entfernen, und genau das ist die Zusage, die hier geprüft wurde.
