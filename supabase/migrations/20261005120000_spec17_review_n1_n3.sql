-- Spec 17 — Review 04.10.2026, Befunde N1–N3 (references/review-spec17-2026-10-04.md)
--
--   N1  `received_at`, `created_at` und `file_sha256` am Beleg. Seit Review
--       Spec 18 (D1a/D2) hat `authenticated` kein INSERT und kein UPDATE auf
--       diese Spalten mehr, und `persist_incoming_invoice` bindet den Hash an
--       den Job. Was fehlte, ist die Zusicherung **an der Tabelle**: Ein
--       kuenftiger Definer-Pfad oder `service_role` konnte die Werte weiter
--       frei setzen. Jetzt: beim Anlegen `now()`, danach unveraenderbar.
--   N2  `tax_breakdown` und `document_allowance_charges` ohne Struktur- und
--       Groessengrenze. Jetzt: Liste, hoechstens 32 Eintraege
--       (`MAX_TAX_BREAKDOWN_ENTRIES`, `MAX_DOCUMENT_ALLOWANCE_CHARGES` in
--       `src/lib/incoming/schema.ts`), hoechstens 64 KiB als Text.
--   N3  TRUNCATE feuert keine Zeilen-Trigger und umgeht damit jeden
--       GoBD-Schutz. Jetzt: `before truncate`-Statement-Trigger nach dem
--       Muster von `admin_access_log` (Spec 14) — auf der Eingangs- und der
--       Ausgangsseite. Das Recht selbst bleibt bei `service_role`: Die
--       Rechte sollen mit der gehosteten Instanz deckungsgleich bleiben
--       (Spec 15, Grants-Baseline), und der Trigger haelt auch den
--       Tabelleneigentuemer auf.
--
-- Dazu (Review Spec 20, G2): Index auf die normalisierte Nummer fuer den
-- Duplikat-Verdacht ueber Lieferantengrenzen. Der vorhandene Unique-Index
-- beginnt mit `supplier_key` und traegt die Suche nur nach Nummer nicht.

-- ============================================================================
-- N1 — Eingangszeitpunkt, Anlagezeitpunkt und Hash
-- ============================================================================
create or replace function private.guard_incoming_invoice_provenance()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    -- Ein mitgegebener Wert wird nicht abgewiesen, sondern ersetzt: Der
    -- Eingangszeitpunkt ist der Zeitpunkt, zu dem der Beleg hier ankommt.
    new.received_at := now();
    new.created_at  := now();
    return new;
  end if;

  if new.received_at is distinct from old.received_at
     or new.created_at is distinct from old.created_at
     or new.file_sha256 is distinct from old.file_sha256 then
    raise exception 'Eingangszeitpunkt, Anlagezeitpunkt und Datei-Hash eines Belegs sind unveraenderbar'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

revoke execute on function private.guard_incoming_invoice_provenance()
  from public, anon, authenticated;

create trigger incoming_invoices_provenance_guard
  before insert or update on public.incoming_invoices
  for each row execute function private.guard_incoming_invoice_provenance();

-- ============================================================================
-- N2 — Grenzen fuer die jsonb-Spalten
-- ============================================================================
-- `case` statt `and`: Die Reihenfolge der Auswertung ist in Postgres nicht
-- zugesichert, und `jsonb_array_length` wirft auf einem Nicht-Array.
alter table public.incoming_invoices
  add constraint incoming_invoices_tax_breakdown_limits check (
    tax_breakdown is null or case
      when jsonb_typeof(tax_breakdown) = 'array'
        then jsonb_array_length(tax_breakdown) <= 32
         and octet_length(tax_breakdown::text) <= 65536
      else false
    end
  ),
  add constraint incoming_invoices_allowance_charges_limits check (
    document_allowance_charges is null or case
      when jsonb_typeof(document_allowance_charges) = 'array'
        then jsonb_array_length(document_allowance_charges) <= 32
         and octet_length(document_allowance_charges::text) <= 65536
      else false
    end
  );

-- ============================================================================
-- N3 — kein TRUNCATE auf GoBD-relevanten Tabellen
-- ============================================================================
create or replace function private.forbid_truncate()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'TRUNCATE ist auf %.% nicht zulaessig (GoBD-Aufbewahrung)', tg_table_schema, tg_table_name
    using errcode = '42501';
end;
$$;

revoke execute on function private.forbid_truncate()
  from public, anon, authenticated;

do $$
declare
  t text;
begin
  foreach t in array array[
    -- Eingangsseite (Spec 17, 20–22)
    'suppliers',
    'incoming_invoices',
    'incoming_invoice_lines',
    'incoming_invoice_findings',
    'incoming_invoice_manual_bookings',
    'datev_exports',
    'datev_export_items',
    'datev_accounting_log',
    -- Ausgangsseite: dieselbe Luecke (Bericht N3)
    'invoices',
    'invoice_items'
  ] loop
    execute format(
      'create trigger %I before truncate on public.%I for each statement execute function private.forbid_truncate()',
      t || '_no_truncate', t);
  end loop;
end;
$$;

-- ============================================================================
-- G2 (Review Spec 20) — Suche nach Nummer ueber alle Lieferanten
-- ============================================================================
create index incoming_invoices_org_number_idx
  on public.incoming_invoices (organization_id, external_number_normalized);
