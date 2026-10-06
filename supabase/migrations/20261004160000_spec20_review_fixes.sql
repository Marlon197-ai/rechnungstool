-- Spec 20 — Review 04.10.2026, Befund G1 (references/review-spec20-2026-10-04.md)
--
-- Freigabe nur nach gelungener Formatpruefung. Bisher pruefte der Guard
-- Befunde, Duplikat und `checks_stale`, aber nicht, ob KoSIT ueberhaupt
-- gelaufen ist. Zwei Wege fuehrten zu einem freigegebenen, nie validierten
-- Beleg (Probe P1/P1b): die quittierte Warnung `validator_unavailable` und
-- die Neupruefung nach manueller Bestellzuordnung, die die Validierung nicht
-- mitlaufen liess.
--
-- Ein eigener Trigger statt einer Kopie des grossen Guards (Muster Spec 22).
--
-- Ausgenommen ist `pdf_llm` (Spec 19): Ein PDF ohne eingebettete XML hat
-- nichts, was KoSIT pruefen koennte. Welcher Nachweis dort an die Stelle
-- tritt (Review gegen den Schnappschuss), entscheidet Spec 19 Teil 2.

create or replace function private.guard_incoming_approval_validated()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.status = 'approved' and old.status is distinct from 'approved' and new.source <> 'pdf_llm' then
    if new.validated_at is null then
      raise exception 'Freigabe abgewiesen: die Formatpruefung (KoSIT) ist nicht gelaufen'
        using errcode = '42501';
    end if;

    -- Die Warnung bleibt beim Einlesen eine Warnung (Spec 18: nicht
    -- blockierend). Fuer die Freigabe zaehlt sie wie ein Fehler, quittiert
    -- oder nicht: Ohne Pruefdienst ist nichts geprueft.
    if exists (
      select 1 from public.incoming_invoice_findings f
       where f.incoming_invoice_id = new.id
         and f.finding_type = 'validation'
         and f.code = 'validator_unavailable'
    ) then
      raise exception 'Freigabe abgewiesen: die Formatpruefung (KoSIT) ist nicht gelaufen'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

create trigger incoming_invoices_approval_validated
  before update on public.incoming_invoices
  for each row execute function private.guard_incoming_approval_validated();
