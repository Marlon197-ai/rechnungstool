-- ============================================================================
-- 14 — Die neue Liste klassifiziert sich selbst
-- ============================================================================
-- Review 05.09.2026, S6. `private.pii_auth_tables` ist eine neue Tabelle im
-- Schema `private` und faellt damit in den Spalten-Geltungsbereich. Der
-- Drift-Test hat sie unmittelbar nach dem Anlegen gemeldet — der erste echte
-- Beleg dafuer, dass er ab jetzt greift, und zwar gegen den eigenen Commit.

insert into private.pii_inventory (table_schema, table_name, column_name, classification, basis) values
('private','pii_auth_tables','table_name','keine pii','Metadaten ueber das Schema.'),
('private','pii_auth_tables','handling','keine pii','Metadaten ueber das Schema.'),
('private','pii_auth_tables','basis','keine pii','Metadaten ueber das Schema.')
on conflict (table_schema, table_name, column_name) do nothing;
