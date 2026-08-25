-- 14 — PII-Inventar: Drift-Test
--
-- Reines, ausfuehrbares SQL ohne psql-Metakommandos — laeuft ueber den Supabase
-- MCP `execute_sql`. Jede Pruefung wirft bei Fehlschlag; ein Durchlauf ohne
-- Fehler heisst, alle geprueften Kriterien sind erfuellt.
--
-- Laeuft komplett in EINER Transaktion mit ROLLBACK — persistiert NICHTS.
--
-- Der Test prueft das Inventar in BEIDE Richtungen und beweist sich selbst:
-- Abschnitt 2 fuegt eine echte Spalte hinzu und verlangt, dass der Test darauf
-- rot wird. Ohne diese Gegenprobe waere "keine Fehlermeldung" nur der Beleg
-- dafuer, dass ueberhaupt etwas gelaufen ist.
--
-- guidelines 020: Der Drift-Test ist der Kern von Spec 14. 14 wird vor
-- weiteren Schema-Aenderungen gebaut — eine Loeschroutine, die neue PII-Spalten
-- stillschweigend uebersieht, ist schlimmer als keine.

begin;
do $$
declare
  offen int;
  verwaist int;
begin
  -- ==========================================================================
  -- 1 — Grundzustand: jede Spalte im Geltungsbereich ist klassifiziert
  -- ==========================================================================
  select count(*) into offen
    from private.pii_scope_columns s
    left join private.pii_inventory i using (table_schema, table_name, column_name)
   where i.column_name is null;

  if offen <> 0 then
    -- Die Fehlermeldung nennt Schema/Tabelle/Spalte, damit der Befund ohne
    -- zweite Abfrage handhabbar ist. Spaltennamen sind keine PII.
    raise exception 'FAIL 1a: % Spalte(n) ohne Klassifikation, u. a. %',
      offen,
      (select string_agg(s.table_schema || '.' || s.table_name || '.' || s.column_name, ', ')
         from (select s.* from private.pii_scope_columns s
                left join private.pii_inventory i using (table_schema, table_name, column_name)
               where i.column_name is null limit 10) s);
  end if;

  select count(*) into verwaist
    from private.pii_inventory i
    left join private.pii_scope_columns s using (table_schema, table_name, column_name)
   where s.column_name is null;

  if verwaist <> 0 then
    raise exception 'FAIL 1b: % Inventarzeile(n) ohne Spalte im Schema, u. a. %',
      verwaist,
      (select string_agg(i.table_schema || '.' || i.table_name || '.' || i.column_name, ', ')
         from (select i.* from private.pii_inventory i
                left join private.pii_scope_columns s using (table_schema, table_name, column_name)
               where s.column_name is null limit 10) i);
  end if;

  -- Der Geltungsbereich selbst muss die Tabellen enthalten, um die es geht.
  -- Ohne diese Pruefung waere ein leerer Geltungsbereich der bequemste Weg,
  -- den Test gruen zu bekommen.
  if not exists (select 1 from private.pii_scope_columns
                  where table_schema = 'auth' and table_name = 'users') then
    raise exception 'FAIL 1c: auth.users liegt nicht im Geltungsbereich';
  end if;
  if not exists (select 1 from private.pii_scope_columns
                  where table_schema = 'storage' and table_name = 'objects') then
    raise exception 'FAIL 1d: storage.objects liegt nicht im Geltungsbereich';
  end if;
  if not exists (select 1 from private.pii_scope_columns
                  where table_schema = 'public' and table_name = 'invoices') then
    raise exception 'FAIL 1e: public.invoices liegt nicht im Geltungsbereich';
  end if;

  -- ==========================================================================
  -- 2 — Gegenprobe: eine neue Spalte macht den Test rot
  -- ==========================================================================
  alter table public.organizations add column drift_probe text;

  select count(*) into offen
    from private.pii_scope_columns s
    left join private.pii_inventory i using (table_schema, table_name, column_name)
   where i.column_name is null;

  if offen <> 1 then
    raise exception 'FAIL 2a: neue Spalte blieb unbemerkt (% offen statt 1)', offen;
  end if;

  -- ==========================================================================
  -- 3 — Klassifiziert wird der Test wieder gruen
  -- ==========================================================================
  insert into private.pii_inventory
    (table_schema, table_name, column_name, classification, basis)
  values ('public', 'organizations', 'drift_probe', 'keine pii', 'Testspalte des Drift-Tests.');

  select count(*) into offen
    from private.pii_scope_columns s
    left join private.pii_inventory i using (table_schema, table_name, column_name)
   where i.column_name is null;

  if offen <> 0 then
    raise exception 'FAIL 3a: klassifizierte Spalte gilt weiter als offen (%)', offen;
  end if;

  -- ==========================================================================
  -- 4 — Und die Gegenrichtung: Inventarzeile ohne Spalte
  -- ==========================================================================
  -- Wichtig, weil eine entfernte Spalte sonst als klassifiziert weitergefuehrt
  -- wuerde und das Inventar unbemerkt von der Wirklichkeit abdriftet.
  alter table public.organizations drop column drift_probe;

  select count(*) into verwaist
    from private.pii_inventory i
    left join private.pii_scope_columns s using (table_schema, table_name, column_name)
   where s.column_name is null;

  if verwaist <> 1 then
    raise exception 'FAIL 4a: entfernte Spalte hinterliess keine erkennbare Verwaisung (%)', verwaist;
  end if;

  delete from private.pii_inventory
   where table_schema = 'public' and table_name = 'organizations'
     and column_name = 'drift_probe';

  -- ==========================================================================
  -- 5 — Nur die vier vereinbarten Klassen
  -- ==========================================================================
  -- Die Check-Constraint erzwingt das bereits; hier steht die Zusage noch
  -- einmal als Pruefung, damit ein spaeteres Lockern der Constraint auffaellt.
  if exists (select 1 from private.pii_inventory
              where classification not in
                    ('anonymisieren', 'hart loeschen', 'aufbewahren', 'keine pii')) then
    raise exception 'FAIL 5a: unbekannte Klassifikation im Inventar';
  end if;

  if exists (select 1 from private.pii_inventory where btrim(basis) = '') then
    raise exception 'FAIL 5b: Klassifikation ohne Begruendung';
  end if;

  -- ==========================================================================
  -- 6 — Die aufbewahrungspflichtigen Tabellen sind vollstaendig aufbewahren
  -- ==========================================================================
  -- Eine Spalte auf einem Beleg, die versehentlich als "anonymisieren" oder
  -- "hart loeschen" markiert waere, wuerde die GoBD-Zusage aushebeln, ohne dass
  -- der Loeschlauf sie je anfassen muesste — es genuegt, dass jemand dem
  -- Inventar folgt.
  if exists (select 1 from private.pii_inventory
              where (table_schema, table_name) in
                    (('public','invoices'), ('public','invoice_items'), ('public','invoice_counters'))
                and classification <> 'aufbewahren') then
    raise exception 'FAIL 6a: Belegspalte ist nicht als aufbewahren klassifiziert';
  end if;
end $$;

-- `execute_sql` gibt `raise notice` nicht zurueck — ohne diese Zeile waere
-- "keine Fehlermeldung" der einzige Beleg fuer einen bestandenen Lauf.
select '14-pii-inventar: alle Pruefungen bestanden' as ergebnis;

rollback;
