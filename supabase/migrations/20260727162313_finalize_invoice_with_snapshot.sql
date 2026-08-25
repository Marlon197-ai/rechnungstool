-- Spec 07: Der Finalisierungs-Schritt schreibt Snapshot, Formatversion und
-- Artefakt-Referenzen **atomar zusammen mit der Nummer**.
--
-- Warum nicht hinterher: `private.enforce_invoice_immutability` laesst den
-- Uebergang `draft -> finalized` zu, aber jeden weiteren Schreibzugriff auf
-- eine finalisierte Zeile nicht (`finalized -> finalized` faellt in den
-- "unzulaessiger Statusuebergang"-Zweig). Ein nachgelagertes UPDATE waere also
-- dauerhaft unmoeglich — die Felder muessen in derselben Anweisung gesetzt
-- werden, die den Status umlegt.
--
-- Die Artefaktpfade enthalten bewusst **nicht** die Rechnungsnummer, sondern
-- nur ids. Die Nummer entsteht erst in dieser Funktion; ein Pfad, der sie
-- braucht, waere vorher nicht bekannt. Der sprechende Dateiname beim Download
-- wird stattdessen beim Ausliefern gesetzt (Spec 09).

alter table public.invoices
  add column if not exists artifact_pdf_path text,
  add column if not exists artifact_xml_path text;

comment on column public.invoices.artifact_pdf_path is
  'Spec 07: Pfad des archivierten ZUGFeRD-PDF im Storage-Bucket "invoices".';
comment on column public.invoices.artifact_xml_path is
  'Spec 07: Pfad des archivierten XRechnung-XML im Storage-Bucket "invoices".';

-- Die alte 1-Parameter-Fassung wird ersetzt, nicht ueberladen: Mit
-- Default-Parametern waere ein Aufruf mit einem Argument mehrdeutig.
drop function if exists public.finalize_invoice(uuid);

create function public.finalize_invoice(
  p_invoice_id       uuid,
  p_seller_snapshot  jsonb default null,
  p_spec_version     text  default null,
  p_artifact_pdf_path text default null,
  p_artifact_xml_path text default null
)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid    uuid := (select auth.uid());
  v_org    uuid;
  v_year   int;
  v_prefix text;
  v_n      bigint;
  v_number text;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;

  select organization_id, extract(year from issue_date)::int
    into v_org, v_year
  from public.invoices
  where id = p_invoice_id and status = 'draft'
  for update;
  if not found then
    raise exception 'invoice not found or not draft' using errcode = '42501';
  end if;

  if not private.is_member(v_org) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select coalesce(invoice_prefix, 'RE') into v_prefix
  from public.profiles where organization_id = v_org;
  v_prefix := coalesce(v_prefix, 'RE');

  insert into public.invoice_counters (organization_id, prefix, year, last_value)
  values (v_org, v_prefix, v_year, 1)
  on conflict (organization_id, prefix, year)
  do update set last_value = public.invoice_counters.last_value + 1
  returning last_value into v_n;

  v_number := v_prefix || '-' || v_year::text || '-' || lpad(v_n::text, 4, '0');

  update public.invoices
     set status            = 'finalized',
         number            = v_number,
         finalized_at      = now(),
         -- coalesce: Ein Aufruf ohne die neuen Argumente (Spec 08 nutzt die
         -- Funktion ebenfalls) laesst die Felder unangetastet, statt sie zu leeren.
         seller_snapshot   = coalesce(p_seller_snapshot, seller_snapshot),
         spec_version      = coalesce(p_spec_version, spec_version),
         artifact_pdf_path = coalesce(p_artifact_pdf_path, artifact_pdf_path),
         artifact_xml_path = coalesce(p_artifact_xml_path, artifact_xml_path)
   where id = p_invoice_id;

  return v_number;
end;
$$;

revoke execute on function public.finalize_invoice(uuid, jsonb, text, text, text) from public, anon;
grant execute on function public.finalize_invoice(uuid, jsonb, text, text, text) to authenticated;
