-- Spec 21 — Review 04.10.2026, Befunde H1–H3 und H5 (references/review-spec21-2026-10-04.md)
--
--   H1  Ueberfakturierung ueber Teilrechnungen auch dann erkennen, wenn die
--       Teilrechnungen geprueft wurden, bevor eine davon freigegeben war:
--       (a) eine Freigabe entwertet die Pruefung der Geschwister-Belege,
--       (b) der Freigabe-Guard rechnet die Mengen selbst nach (serialisiert).
--   H2  Bestellungen schreibt nur der Sync (`upsert_purchase_order`); direkte
--       Aenderungen ueber PostgREST sind entzogen. Erledigt H5 mit.
--   H3  Eine Toleranzaenderung entwertet offene Pruefungen.

-- ============================================================================
-- H1a — Freigabe entwertet die Pruefung der Geschwister
-- ============================================================================
-- Die Pruefung (`checks/po.ts`) zaehlt die bereits **freigegebenen** Mengen
-- anderer Belege derselben Bestellung. Aendert sich diese Menge — durch eine
-- Freigabe, einen Export oder das Ablehnen eines freigegebenen Belegs —, ist
-- jedes gespeicherte Ergebnis eines noch offenen Belegs derselben Bestellung
-- ueberholt. `checks_stale = true` laesst den Freigabe-Guard (Spec 20) eine
-- neue Pruefung verlangen, die die neue Menge sieht.
create or replace function private.invalidate_po_siblings()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.purchase_order_id is null then
    return null;
  end if;

  update public.incoming_invoices i
     set checks_stale = true
   where i.purchase_order_id = new.purchase_order_id
     and i.organization_id   = new.organization_id
     and i.id <> new.id
     and i.status in ('extracted', 'checked', 'needs_review')
     and not i.checks_stale;

  return null;
end;
$$;

create trigger incoming_invoices_invalidate_po_siblings
  after update of status on public.incoming_invoices
  for each row
  when (
    (new.status in ('approved', 'exported')) is distinct from (old.status in ('approved', 'exported'))
  )
  execute function private.invalidate_po_siblings();

-- ============================================================================
-- H1b — Der Freigabe-Guard rechnet die Mengen nach
-- ============================================================================
-- Gegen echte Gleichzeitigkeit: Zwei Freigaben derselben Bestellung laufen
-- ueber `FOR UPDATE` auf der Bestellung nacheinander, und jede sieht die
-- Mengen der anderen. Je Bestellposition gilt — wie in `match.ts`, Kante
-- inklusiv —: freigegeben anderswo + dieser Beleg ≤ bestellt × (1 + Mengen-
-- toleranz). Gutschriften (381) zaehlen nicht, weder hier noch anderswo.
create or replace function private.guard_incoming_approval_po_quantity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_tolerance numeric;
begin
  if new.status <> 'approved' or old.status = 'approved'
     or new.purchase_order_id is null or new.document_type = 381 then
    return new;
  end if;

  perform 1 from public.purchase_orders o where o.id = new.purchase_order_id for update;

  select coalesce(t.quantity_relative, 0) into v_tolerance
    from public.purchase_order_tolerances t
   where t.organization_id = new.organization_id;
  v_tolerance := coalesce(v_tolerance, 0);

  if exists (
    select 1
      from public.incoming_invoice_po_matches m
      join public.incoming_invoice_lines il on il.id = m.incoming_invoice_line_id
      join public.purchase_order_lines pl   on pl.id = m.purchase_order_line_id
     where m.incoming_invoice_id = new.id
       and coalesce(il.quantity, 0)
           + coalesce((
               select sum(coalesce(ol.quantity, 0))
                 from public.incoming_invoice_po_matches om
                 join public.incoming_invoices oi      on oi.id = om.incoming_invoice_id
                 join public.incoming_invoice_lines ol on ol.id = om.incoming_invoice_line_id
                where om.purchase_order_line_id = m.purchase_order_line_id
                  and om.incoming_invoice_id <> new.id
                  and oi.status in ('approved', 'exported')
                  and oi.document_type <> 381
             ), 0)
         > pl.quantity * (1 + v_tolerance / 100)
  ) then
    raise exception 'Freigabe abgewiesen: die Bestellung waere ueberfakturiert'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

create trigger incoming_invoices_approval_po_quantity
  before update on public.incoming_invoices
  for each row execute function private.guard_incoming_approval_po_quantity();

-- ============================================================================
-- H2/H5 — Bestellungen schreibt nur der Sync
-- ============================================================================
-- Die Spec: „Bestellungen in der App anlegen oder aendern → out of scope.
-- Bestellungen sind fuehrend im ERP, die App spiegelt sie nur." Bisher liess
-- die Datenbank direkte Aenderungen zu (Menge, Preis, Lieferant, neue
-- Positionen) — auch nach der Berechnung und ohne Protokoll. Der Sync laeuft
-- als SECURITY DEFINER und braucht diese Rechte nicht; jeder Lauf steht in
-- `purchase_order_sync_runs`. Ein Loeschweg fuer Nutzer existiert in der App
-- nicht und wird hier nicht geschaffen.
revoke insert, update, delete on public.purchase_orders      from authenticated;
revoke insert, update, delete on public.purchase_order_lines from authenticated;

-- ============================================================================
-- H3 — Toleranzaenderung entwertet offene Pruefungen
-- ============================================================================
-- Die Toleranz entscheidet ueber Preisabweichung, Ueberfakturierung und die
-- Zuordnung ueber die Summe. Nach einer Aenderung ist jedes gespeicherte
-- Ergebnis eines offenen Belegs des Mandanten ueberholt.
create or replace function private.invalidate_checks_on_tolerance_change()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE'
     and (new.price_relative, new.price_absolute, new.quantity_relative)
         is not distinct from (old.price_relative, old.price_absolute, old.quantity_relative) then
    return null;
  end if;

  update public.incoming_invoices i
     set checks_stale = true
   where i.organization_id = new.organization_id
     and i.status in ('checked', 'needs_review')
     and not i.checks_stale;

  return null;
end;
$$;

create trigger purchase_order_tolerances_invalidate_checks
  after insert or update on public.purchase_order_tolerances
  for each row execute function private.invalidate_checks_on_tolerance_change();
