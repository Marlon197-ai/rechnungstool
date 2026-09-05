-- ============================================================================
-- 14 — PII-Inventar: drei Spalten, die die Plattform hinzugefuegt hat
-- ============================================================================
-- Review 05.09.2026, S1. storage.objects hat mit einem Supabase-Update die
-- Spalten archived_at, is_delete_marker und is_versioned bekommen. Kein Commit
-- dieses Projekts hat sie erzeugt — genau der Fall, fuer den der Drift-Test
-- gebaut ist. Gemerkt hat es niemand, weil der Test in keiner Pipeline lief;
-- das ist im selben Zug behoben (.github/workflows/ci.yml).
--
-- Klassifikation: Alle drei beschreiben den Zustand eines Objekts im
-- Versionierungsmodell des Speichers, nicht seinen Inhalt und nicht seinen
-- Eigentuemer. Der Personenbezug eines Objekts haengt an `name` (Pfad) und
-- `owner` — die sind seit dem 13.08.2026 klassifiziert und unveraendert.

insert into private.pii_inventory (table_schema, table_name, column_name, classification, basis) values
('storage','objects','archived_at','keine pii','Zeitpunkt der Archivierung im Versionierungsmodell des Speichers; kein Personenbezug.'),
('storage','objects','is_delete_marker','keine pii','Grabstein-Kennzeichen der Objektversionierung; kein Personenbezug.'),
('storage','objects','is_versioned','keine pii','Kennzeichen, ob das Objekt versioniert gefuehrt wird; kein Personenbezug.')
on conflict (table_schema, table_name, column_name) do nothing;
