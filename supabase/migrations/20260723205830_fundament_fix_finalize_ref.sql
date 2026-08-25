-- finalize_invoice referenziert is_member jetzt im private-Schema.
--
-- plpgsql-Bodies loesen Funktionsnamen zur Laufzeit ueber search_path auf (anders als
-- RLS-Policies, die per OID referenzieren). Nach dem Schema-Umzug in 20260723205637 zeigte
-- der Body noch auf public.is_member und lief in "function does not exist".

create or replace function public.finalize_invoice(p_invoice_id uuid)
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
     set status = 'finalized', number = v_number, finalized_at = now()
   where id = p_invoice_id;

  return v_number;
end;
$$;

revoke execute on function public.finalize_invoice(uuid) from public, anon;
grant  execute on function public.finalize_invoice(uuid) to authenticated;
