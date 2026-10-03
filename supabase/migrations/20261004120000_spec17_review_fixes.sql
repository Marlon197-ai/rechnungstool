-- Spec 17 — Review 04.10.2026, Befunde S2–S5 (references/review-spec17-2026-10-04.md)
--
--   S2  incoming_invoices.supplier_id an den Mandanten binden
--   S5  import_jobs.incoming_invoice_id an den Mandanten binden
--   S4  Schreibsperre waehrend der Loesch-Karenz (private.account_locked)
--   S3  Loeschen eines Belegs nur vor der ersten Pruefung
--
-- S1 (Aussteller-Snapshot am Beleg) und N1–N3 folgen gesondert.

-- ============================================================================
-- S2 — Lieferant nur aus dem eigenen Mandanten
-- ============================================================================
-- Bisher ein einfacher Fremdschluessel auf suppliers (id). Fremdschluessel
-- pruefen an der RLS vorbei: Ein Mitglied konnte seinen Beleg auf den
-- Lieferanten eines fremden Mandanten zeigen lassen (Probe P1). Derselbe
-- Fehler, den Positionen und Befunde seit Spec 17 strukturell ausschliessen —
-- jetzt auch hier. `suppliers (id, organization_id)` ist seit Spec 22 eindeutig.
--
-- MATCH SIMPLE (Standard): Ein Beleg ohne Lieferant (supplier_id null) bleibt
-- zulaessig. Der Name des Constraints bleibt, damit PostgREST-Embeds, die ihn
-- als Hinweis nennen, weiter aufloesen.
alter table public.incoming_invoices
  drop constraint incoming_invoices_supplier_id_fkey;

alter table public.incoming_invoices
  add constraint incoming_invoices_supplier_id_fkey
  foreign key (supplier_id, organization_id)
  references public.suppliers (id, organization_id) on delete restrict;

-- ============================================================================
-- S5 — Import-Job nur auf Belege des eigenen Mandanten
-- ============================================================================
-- `on delete set null (incoming_invoice_id)`: Nur die Verweisspalte wird
-- geleert, nicht `organization_id` (not null). Name bleibt — `datev/queries.ts`
-- embeddet ueber `import_jobs!import_jobs_incoming_invoice_id_fkey`.
alter table public.import_jobs
  drop constraint import_jobs_incoming_invoice_id_fkey;

alter table public.import_jobs
  add constraint import_jobs_incoming_invoice_id_fkey
  foreign key (incoming_invoice_id, organization_id)
  references public.incoming_invoices (id, organization_id)
  on delete set null (incoming_invoice_id);

-- ============================================================================
-- S4 — Schreibsperre waehrend der Loesch-Karenz
-- ============================================================================
-- Spec 14 (Review 05.09.2026, S3) sperrt schreibende Policies, solange ein
-- Loeschantrag offen ist. Die Policies aus Spec 17 pruefen nur die
-- Mitgliedschaft (Probe P5). `with check` deckt INSERT und UPDATE; fuer
-- DELETE gilt nur `using` — dafuer je eine RESTRICTIVE-Policy, die mit der
-- bestehenden UND-verknuepft wird, ohne das Lesen zu beruehren.
alter policy suppliers_all on public.suppliers
  with check (private.is_member(organization_id) and not private.account_locked());
alter policy incoming_invoices_all on public.incoming_invoices
  with check (private.is_member(organization_id) and not private.account_locked());
alter policy incoming_invoice_lines_all on public.incoming_invoice_lines
  with check (private.is_member(organization_id) and not private.account_locked());
alter policy incoming_invoice_findings_all on public.incoming_invoice_findings
  with check (private.is_member(organization_id) and not private.account_locked());

create policy suppliers_delete_not_locked on public.suppliers
  as restrictive for delete to authenticated
  using (not private.account_locked());
create policy incoming_invoices_delete_not_locked on public.incoming_invoices
  as restrictive for delete to authenticated
  using (not private.account_locked());
create policy incoming_invoice_lines_delete_not_locked on public.incoming_invoice_lines
  as restrictive for delete to authenticated
  using (not private.account_locked());
-- Befunde: `delete` ist fuer authenticated seit Spec 20 entzogen.

-- ============================================================================
-- S3 — Loeschen nur vor der ersten Pruefung
-- ============================================================================
-- Empfangene Rechnungen sind ab Eingang aufbewahrungspflichtig (§ 147 Abs. 1
-- Nr. 4 AO, § 14b UStG). Verwerfen darf man einen Fehlimport — also einen
-- Beleg, der noch nicht geprueft wurde (`received`, `extracted`). Ab
-- `checked` fuehrt der Weg ueber `rejected`: Der Endzustand bleibt mit Grund,
-- Befunden und Quittungen erhalten (Probe P4: freigegebene und abgelehnte
-- Belege liessen sich loeschen).
--
-- Ein eigener Trigger statt einer Kopie des grossen Guards aus Spec 20/22.
-- Er feuert auch fuer service_role; der Loeschlauf aus Spec 14 fasst
-- Eingangsbelege ohnehin nicht an.
create or replace function private.guard_incoming_invoice_delete()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.status not in ('received', 'extracted') then
    raise exception 'Eingangsrechnung % (Status %) ist aufbewahrungspflichtig und wird nicht geloescht — bitte ablehnen', old.id, old.status
      using errcode = '42501';
  end if;
  return old;
end;
$$;

create trigger incoming_invoices_delete_guard
  before delete on public.incoming_invoices
  for each row execute function private.guard_incoming_invoice_delete();
