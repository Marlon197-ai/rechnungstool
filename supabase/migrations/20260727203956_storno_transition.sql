-- ============================================================================
-- Spec 08 — Storno: der Übergang finalized -> cancelled
-- ============================================================================
-- ANGEWANDT am 27.07.2026 über den Supabase MCP (Version 20260727203956).
--
-- Guidelines 010: Der Storno ist ein eigener Beleg. Diese Migration fügt kein
-- neues Datenmodell hinzu — die Spalten stehen seit Spec 01. Sie schließt zwei
-- Lücken, die erst beim Bauen des Ablaufs sichtbar wurden.

-- ----------------------------------------------------------------------------
-- 1 — Der Original-Flip braucht eine eigene Funktion
-- ----------------------------------------------------------------------------
-- Der Immutability-Trigger *erlaubt* finalized -> cancelled und beschränkt ihn
-- auf status/cancelled_at/cancelled_by_invoice_id. Die RLS-Policy
-- `invoice_update` kommt aber gar nicht so weit: sie verlangt schon in USING
-- `status = 'draft'`. Ein Client kann eine finalisierte Zeile also überhaupt
-- nicht anfassen.
--
-- Das ist richtig so und wird nicht aufgeweicht: Eine Policy, die UPDATE auf
-- finalisierte Zeilen zuließe, wäre für jeden anderen Zweck offen und stünde
-- allein auf dem Trigger. Stattdessen läuft der Übergang wie die
-- Nummernvergabe über eine eng geschnittene SECURITY-DEFINER-Funktion, die
-- genau einen Zustandswechsel kann und ihn vollständig prüft.

create function public.cancel_invoice(p_invoice_id uuid, p_storno_invoice_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid          uuid := (select auth.uid());
  v_org          uuid;
  v_status       public.invoice_status;
  v_doc          smallint;
  v_cancelled_by uuid;
  s_org          uuid;
  s_status       public.invoice_status;
  s_doc          smallint;
  s_cancels      uuid;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;

  -- Original sperren: zwei gleichzeitige Storni sollen sich nicht überholen.
  select organization_id, status, document_type, cancelled_by_invoice_id
    into v_org, v_status, v_doc, v_cancelled_by
  from public.invoices
  where id = p_invoice_id
  for update;
  if not found then
    raise exception 'invoice not found' using errcode = '42501';
  end if;

  if not private.is_member(v_org) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  -- Idempotenz: Derselbe Storno ein zweites Mal ist ein No-op, kein Fehler.
  -- Ein *anderer* Storno auf derselben Rechnung dagegen sehr wohl.
  if v_status = 'cancelled' then
    if v_cancelled_by is not distinct from p_storno_invoice_id then
      return;
    end if;
    raise exception 'invoice already cancelled by another document'
      using errcode = '42501';
  end if;

  if v_status <> 'finalized' then
    raise exception 'only a finalized invoice can be cancelled (status %)', v_status
      using errcode = '42501';
  end if;

  -- Ein Storno-Beleg wird nicht seinerseits storniert (Spec 08, Out of Scope).
  if v_doc <> 380 then
    raise exception 'document type % cannot be cancelled', v_doc
      using errcode = '42501';
  end if;

  -- Der Gegenbeleg muss existieren, demselben Mandanten gehören, selbst
  -- festgeschrieben sein und auf genau diese Rechnung zeigen. Ohne diese
  -- Prüfung könnte ein Aufrufer eine Rechnung auf einen beliebigen Beleg
  -- "stornieren" lassen.
  select organization_id, status, document_type, cancels_invoice_id
    into s_org, s_status, s_doc, s_cancels
  from public.invoices
  where id = p_storno_invoice_id;
  if not found then
    raise exception 'cancellation document not found' using errcode = '42501';
  end if;

  if s_org is distinct from v_org
     or s_status <> 'finalized'
     or s_doc <> 384
     or s_cancels is distinct from p_invoice_id then
    raise exception 'cancellation document does not belong to this invoice'
      using errcode = '42501';
  end if;

  update public.invoices
     set status                  = 'cancelled',
         cancelled_at            = now(),
         cancelled_by_invoice_id = p_storno_invoice_id
   where id = p_invoice_id;
end;
$$;

comment on function public.cancel_invoice(uuid, uuid) is
  'Spec 08: setzt die Originalrechnung auf cancelled und verweist auf ihren Storno-Beleg. Einziger Weg dorthin — die RLS lässt UPDATE auf finalisierten Zeilen nicht zu.';

revoke execute on function public.cancel_invoice(uuid, uuid) from public;
grant  execute on function public.cancel_invoice(uuid, uuid) to authenticated;

-- ----------------------------------------------------------------------------
-- 2 — Die Storno-Beziehung im Schema festhalten
-- ----------------------------------------------------------------------------
-- Bisher waren cancels_invoice_id und document_type unabhängig voneinander:
-- eine 380er Rechnung konnte cancels_invoice_id tragen, und ein Original konnte
-- beliebig viele Storni bekommen. Beides widerspricht 010.

alter table public.invoices
  add constraint invoices_cancels_only_on_storno
  check (cancels_invoice_id is null or document_type = 384);

-- Höchstens ein *festgeschriebener* Storno je Original. Entwürfe sind bewusst
-- ausgenommen: Scheitert die Preflight-Validierung, räumt die Orchestrierung
-- ihren Entwurf weg, und ein zurückgebliebener dürfte den zweiten Versuch nicht
-- dauerhaft blockieren.
create unique index invoices_cancels_invoice_uq
  on public.invoices (cancels_invoice_id)
  where cancels_invoice_id is not null and status <> 'draft';
