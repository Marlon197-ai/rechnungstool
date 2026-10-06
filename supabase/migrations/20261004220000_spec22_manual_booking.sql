-- Spec 22 — Review 04.10.2026, Befund L4 (references/review-spec22-2026-10-04.md)
--
-- „Ausserhalb des Exports gebucht": Ein freigegebener Beleg, den der Export
-- ausschliesst (z. B. `amount_mismatch` — „bitte manuell buchen"), blieb bisher
-- fuer immer `approved`. Bucht ihn jemand von Hand und wird er spaeter
-- exportierbar (neue Steuerschluessel, entschiedene Rundungsfrage), haette ein
-- normaler Lauf ihn ein zweites Mal uebergeben. Die DB verhinderte nur den
-- doppelten *Export*, nicht Export plus Handbuchung.
--
-- Umsetzung als eigene, append-only Aufzeichnung statt als neuer Statuswert:
-- Der Beleg bleibt fachlich „freigegeben" (die Bestellmengen aus Spec 21 zaehlen
-- ihn weiter), ist aber ab der Aufzeichnung **endgueltig**: kein Export, keine
-- Ablehnung, kein anderer Statuswechsel. Wer, wann und warum, haelt die
-- Datenbank fest.

create table public.incoming_invoice_manual_bookings (
  incoming_invoice_id uuid primary key,
  organization_id     uuid not null references public.organizations (id) on delete restrict,
  reason text not null check (reason in ('booked_manually', 'booked_in_other_system')),
  note   text not null check (char_length(btrim(note)) between 1 and 1000),
  booked_by uuid,
  booked_at timestamptz not null default now(),
  foreign key (incoming_invoice_id, organization_id)
    references public.incoming_invoices (id, organization_id) on delete restrict
);

comment on table public.incoming_invoice_manual_bookings is
  'Spec 22 (Review L4): Beleg wurde ausserhalb des DATEV-Exports gebucht. Append-only; schliesst den Beleg dauerhaft vom Export aus und friert seinen Status ein.';

-- Nur ein freigegebener, nicht exportierter Beleg; wer und wann setzt die DB.
create or replace function private.guard_manual_booking()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status public.incoming_invoice_status;
begin
  if tg_op <> 'INSERT' then
    raise exception 'GoBD: eine Buchung ausserhalb des Exports ist unveraenderbar' using errcode = '42501';
  end if;

  select i.status into v_status
    from public.incoming_invoices i
   where i.id = new.incoming_invoice_id
     for update;

  if v_status is distinct from 'approved' then
    raise exception 'Ausserhalb des Exports buchen laesst sich nur ein freigegebener, nicht exportierter Beleg'
      using errcode = '42501';
  end if;

  new.booked_by := auth.uid();
  new.booked_at := now();
  return new;
end;
$$;

create trigger incoming_invoice_manual_bookings_guard
  before insert or update or delete on public.incoming_invoice_manual_bookings
  for each row execute function private.guard_manual_booking();

-- Ab der Aufzeichnung ist der Status des Belegs endgueltig.
create or replace function private.guard_incoming_invoice_manual_booking()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status is distinct from old.status and exists (
    select 1 from public.incoming_invoice_manual_bookings b where b.incoming_invoice_id = new.id
  ) then
    raise exception 'Eingangsrechnung % wurde ausserhalb des Exports gebucht; ihr Status ist endgueltig', new.id
      using errcode = '42501';
  end if;
  return new;
end;
$$;

create trigger incoming_invoices_manual_booking_guard
  before update on public.incoming_invoices
  for each row execute function private.guard_incoming_invoice_manual_booking();

-- RLS und Grants
alter table public.incoming_invoice_manual_bookings enable row level security;

create policy incoming_invoice_manual_bookings_select on public.incoming_invoice_manual_bookings
  for select using (private.is_member(organization_id));
create policy incoming_invoice_manual_bookings_insert on public.incoming_invoice_manual_bookings
  for insert with check (private.is_member(organization_id) and not private.account_locked());

grant select, insert on public.incoming_invoice_manual_bookings to authenticated;
revoke all on public.incoming_invoice_manual_bookings from anon;
grant select, insert, update, delete, truncate on public.incoming_invoice_manual_bookings to service_role;

-- PII-Inventar
insert into private.pii_inventory (table_schema, table_name, column_name, classification, basis) values
('public','incoming_invoice_manual_bookings','incoming_invoice_id','aufbewahren','Zuordnung zum aufbewahrten Beleg, GoBD-Nachvollziehbarkeit der Buchung.'),
('public','incoming_invoice_manual_bookings','organization_id','keine pii','Technischer Schluessel.'),
('public','incoming_invoice_manual_bookings','reason','keine pii','Grund aus fester Liste.'),
('public','incoming_invoice_manual_bookings','note','aufbewahren','Erlaeuterung zur Buchung ausserhalb des Exports; kann Namen enthalten. § 147 Abs. 1 Nr. 1 AO.'),
('public','incoming_invoice_manual_bookings','booked_by','aufbewahren','Nutzerkennung der buchenden Person; pseudonym. GoBD-Nachvollziehbarkeit.'),
('public','incoming_invoice_manual_bookings','booked_at','aufbewahren','Zeitpunkt der Aufzeichnung, GoBD.');
