-- Spec 22 — Review 04.10.2026, Befund K4 (references/review-spec22-2026-10-04.md)
--
-- DATEV-Einstellungen und Kontierung fuehrten nur den letzten Stand
-- (`updated_at/by`). Wer Beraternummer oder Kreditorenkonto wann geaendert
-- hat, war nicht nachvollziehbar. Muster: `purchase_order_tolerance_log`
-- (Spec 21) — ein Trigger schreibt, das Protokoll ist nur fortschreibbar.
--
-- Eine gemeinsame Tabelle fuer alle drei Quellen. `subject_id` ist bewusst
-- **ohne** Fremdschluessel: Wird ein Lieferant geloescht (Kontierung per
-- cascade weg), bleibt sein Protokoll stehen — samt dem Loeschen selbst.

create table public.datev_accounting_log (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete restrict,
  changed_at      timestamptz not null default now(),
  changed_by      uuid,
  subject    text not null check (subject in ('datev_settings', 'supplier_accounts', 'incoming_invoice_accounts')),
  subject_id uuid not null,
  action     text not null check (action in ('insert', 'update', 'delete')),
  old_values jsonb,
  new_values jsonb,
  check ((action = 'insert') = (old_values is null)),
  check ((action = 'delete') = (new_values is null))
);

create index datev_accounting_log_subject_idx
  on public.datev_accounting_log (organization_id, subject, subject_id, changed_at);

comment on table public.datev_accounting_log is
  'Spec 22 (Review K4): Aenderungsprotokoll fuer DATEV-Einstellungen und Kontierung. Nur fortschreibbar; geschrieben ausschliesslich vom Trigger.';

-- Nur fachliche Werte; `updated_at/by` stehen schon in `changed_at/by`.
create or replace function private.datev_accounting_values(p_subject text, p_row jsonb)
returns jsonb
language sql
immutable
set search_path = ''
as $$
  select case p_subject
    when 'datev_settings' then jsonb_build_object(
      'consultant_number', p_row -> 'consultant_number',
      'client_number',     p_row -> 'client_number',
      'fiscal_year_start', p_row -> 'fiscal_year_start',
      'gl_account_length', p_row -> 'gl_account_length',
      'chart_of_accounts', p_row -> 'chart_of_accounts')
    else jsonb_build_object(
      'creditor_account', p_row -> 'creditor_account',
      'expense_account',  p_row -> 'expense_account')
  end;
$$;

create or replace function private.log_datev_accounting()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_old jsonb;
  v_new jsonb;
  v_row jsonb;
begin
  if tg_op <> 'INSERT' then v_old := private.datev_accounting_values(tg_table_name, to_jsonb(old)); end if;
  if tg_op <> 'DELETE' then v_new := private.datev_accounting_values(tg_table_name, to_jsonb(new)); end if;

  -- Ein Update ohne geaenderten Wert (erneutes Speichern) ist keine Aenderung.
  if tg_op = 'UPDATE' and v_old = v_new then
    return null;
  end if;

  v_row := to_jsonb(coalesce(new, old));

  insert into public.datev_accounting_log
    (organization_id, changed_by, subject, subject_id, action, old_values, new_values)
  values (
    (v_row ->> 'organization_id')::uuid,
    auth.uid(),
    tg_table_name,
    case tg_table_name
      when 'datev_settings'    then (v_row ->> 'organization_id')::uuid
      when 'supplier_accounts' then (v_row ->> 'supplier_id')::uuid
      else                          (v_row ->> 'incoming_invoice_id')::uuid
    end,
    lower(tg_op),
    v_old,
    v_new);
  return null;
end;
$$;

create trigger datev_settings_log
  after insert or update or delete on public.datev_settings
  for each row execute function private.log_datev_accounting();
create trigger supplier_accounts_log
  after insert or update or delete on public.supplier_accounts
  for each row execute function private.log_datev_accounting();
create trigger incoming_invoice_accounts_log
  after insert or update or delete on public.incoming_invoice_accounts
  for each row execute function private.log_datev_accounting();

create or replace function private.enforce_datev_accounting_log_append_only()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  raise exception 'Das DATEV-Aenderungsprotokoll ist nur fortschreibbar' using errcode = '42501';
end;
$$;

create trigger datev_accounting_log_append_only
  before update or delete on public.datev_accounting_log
  for each row execute function private.enforce_datev_accounting_log_append_only();

-- RLS und Grants: lesen fuer Mitglieder; geschrieben wird nur ueber den Trigger.
alter table public.datev_accounting_log enable row level security;

create policy datev_accounting_log_select on public.datev_accounting_log
  for select using (private.is_member(organization_id));

grant select on public.datev_accounting_log to authenticated;
revoke all on public.datev_accounting_log from anon;
revoke insert, update, delete, references, trigger, truncate on public.datev_accounting_log from authenticated;
grant select, insert, update, delete, truncate on public.datev_accounting_log to service_role;

-- PII-Inventar
insert into private.pii_inventory (table_schema, table_name, column_name, classification, basis) values
('public','datev_accounting_log','id','keine pii','Technischer Schluessel.'),
('public','datev_accounting_log','organization_id','keine pii','Technischer Schluessel.'),
('public','datev_accounting_log','changed_at','keine pii','Zeitpunkt der Aenderung.'),
('public','datev_accounting_log','changed_by','aufbewahren','Nutzerkennung der aendernden Person; pseudonym. Nachvollziehbarkeit von Exporteinstellungen und Kontierung (GoBD).'),
('public','datev_accounting_log','subject','keine pii','Geaenderte Tabelle aus fester Liste.'),
('public','datev_accounting_log','subject_id','keine pii','Technischer Schluessel (Mandant, Lieferant oder Beleg).'),
('public','datev_accounting_log','action','keine pii','Art der Aenderung aus fester Liste.'),
('public','datev_accounting_log','old_values','keine pii','Vorherige Konfigurationswerte und Kontonummern.'),
('public','datev_accounting_log','new_values','keine pii','Neue Konfigurationswerte und Kontonummern.');
