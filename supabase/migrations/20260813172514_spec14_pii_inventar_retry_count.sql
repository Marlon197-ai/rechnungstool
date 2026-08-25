-- Nachtrag zum PII-Inventar: import_jobs.retry_count fehlte.
--
-- Genau der Fall, gegen den der Drift-Test gebaut ist — beim ersten Lauf gegen
-- information_schema aufgefallen, nicht beim Durchlesen. Die Zeile steht hier
-- statt in der vorigen Migration, weil die bereits angewendet war.
insert into private.pii_inventory (table_schema, table_name, column_name, classification, basis)
values ('public','import_jobs','retry_count','keine pii','Zaehler der Extraktionsversuche.');
