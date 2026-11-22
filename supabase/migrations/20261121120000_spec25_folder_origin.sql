-- Spec 25 — Ordner-Import fuer Eingangsrechnungen
--
--   1  `import_jobs.origin` ('upload' | 'folder'): Woher der Job kommt.
--      'folder' setzt nur der Worker (Service-Rolle, kein angemeldeter
--      Nutzer); die Spalte ist danach unveraenderbar. Ein Nutzer kann so
--      keinen Ordner-Job vortaeuschen — die Kennzeichnung entscheidet, wer
--      den Job bis zum Ende treibt (Worker statt Frontend).
--   2  `route_incoming_job_to_worker` darf ohne Nutzer aufgerufen werden,
--      aber nur fuer `origin = 'folder'`. Gate-Token bleibt Pflicht.

-- ============================================================================
-- 1 — Herkunft
-- ============================================================================
alter table public.import_jobs
  add column origin text not null default 'upload' check (origin in ('upload', 'folder'));

comment on column public.import_jobs.origin is
  'Spec 25: upload = Web-Upload, folder = ueberwachter Ordner des Workers. folder nur ohne angemeldeten Nutzer; unveraenderbar.';

create or replace function private.guard_import_job_origin()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' then
    if new.origin = 'folder'
       and (auth.uid() is not null or new.kind <> 'incoming_invoice') then
      raise exception 'Import-Job: die Herkunft folder setzt nur der Worker, nur fuer Eingangsbelege'
        using errcode = '42501';
    end if;
    return new;
  end if;

  if new.origin is distinct from old.origin then
    raise exception 'Import-Job: die Herkunft ist unveraenderbar' using errcode = '42501';
  end if;
  return new;
end;
$$;

revoke execute on function private.guard_import_job_origin() from public, anon, authenticated;

create trigger import_jobs_origin_guard
  before insert or update of origin on public.import_jobs
  for each row execute function private.guard_import_job_origin();

-- ============================================================================
-- 2 — Route ohne Nutzer, nur fuer Ordner-Jobs
-- ============================================================================
create or replace function public.route_incoming_job_to_worker(
  p_job_id     uuid,
  p_gate_token text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.import_jobs;
begin
  perform private.assert_gate_token('incoming_checks', p_gate_token);

  select * into v_job
    from public.import_jobs
   where id = p_job_id
   for update;

  if v_job.id is null
     or not (
       (auth.uid() is not null
        and private.is_member(v_job.organization_id)
        and not private.account_locked())
       or (auth.uid() is null and v_job.origin = 'folder')
     ) then
    raise exception 'route_incoming_job_to_worker: Job nicht gefunden' using errcode = '42501';
  end if;
  if v_job.kind <> 'incoming_invoice' or v_job.file_type <> 'pdf' then
    raise exception 'route_incoming_job_to_worker: nur PDF-Eingangsbelege' using errcode = '42501';
  end if;

  if v_job.worker_route = 'full' then
    return;
  end if;

  if v_job.status <> 'uploaded' or v_job.incoming_invoice_id is not null then
    raise exception 'route_incoming_job_to_worker: Job steht auf %, erwartet uploaded', v_job.status
      using errcode = '42501';
  end if;

  perform set_config('incoming.routing_job', p_job_id::text, true);
  update public.import_jobs
     set worker_route = 'full',
         error_code   = null,
         error_text   = null
   where id = p_job_id;
  perform set_config('incoming.routing_job', '', true);
end;
$$;

comment on function public.route_incoming_job_to_worker(uuid, text) is
  'Spec 19/25: PDF-Eingangsbeleg ohne eingebettete XML an den Worker geben. Gate incoming_checks; Mitglieder, oder ohne Nutzer (Service-Rolle) nur fuer origin = folder.';

revoke execute on function public.route_incoming_job_to_worker(uuid, text) from public, anon;
grant execute on function public.route_incoming_job_to_worker(uuid, text) to authenticated, service_role;

-- ============================================================================
-- 3 — PII-Inventar
-- ============================================================================
insert into private.pii_inventory (table_schema, table_name, column_name, classification, basis) values
('public','import_jobs','origin','keine pii','Technische Herkunft des Jobs (fester Wert).');
