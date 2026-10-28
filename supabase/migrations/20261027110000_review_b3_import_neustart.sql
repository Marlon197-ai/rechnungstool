-- Review 02.10.2026, Befund B3b: Import-Schleife direkt per PostgREST
--
-- `failed → uploaded` und `extracting → uploaded` waren fuer `authenticated`
-- erlaubt, und jedes `uploaded` stellt der Worker erneut in die Warteschlange.
-- Mit eigener Sitzung liess sich die Pipeline damit an `ADVANCE_LIMIT` vorbei
-- beliebig oft anstossen (Beleg: uploaded → extracting → failed → uploaded →
-- extracting → uploaded, retry_count = 0). Mit `IMPORT_CLOUD_FALLBACK` kostet
-- jeder Lauf Modellbudget.
--
--   1  `restart_count`: Neustarts durch den Nutzer, getrennt von `retry_count`
--      (abgebrochene Worker-Laeufe, Review B2b). Obergrenze 3 je Job — danach
--      gilt die Datei als nicht verarbeitbar und wird neu hochgeladen.
--   2  `restart_import_job`: der einzige Weg zurueck nach `uploaded` fuer
--      Nutzer. Nur Mitglieder, nicht gesperrt, nur `failed`, nur Worker-Jobs.
--   3  Trigger: Fuer die Rolle `authenticated` sind die Worker-Zustaende und
--      -Spalten tabu — kein Wechsel nach `uploaded`/`extracting` oder aus
--      `extracting` heraus, kein Schreiben von `retry_count`, `restart_count`,
--      `claimed_by`, `claimed_at`, und ein neuer Job beginnt bei null.
--      Erkannt wird die Rolle an `current_setting('role')`: PostgREST setzt sie
--      per `set local role`, und anders als `current_user` bleibt sie auch in
--      SECURITY-DEFINER-Funktionen stehen. Worker (`service_role`) und
--      Migrationen (`postgres`) sind nicht betroffen.
--
-- Die Markdown-Stufe (uploaded → parsing → extracted/failed) und die
-- Bestaetigung (extracted → confirmed) laufen weiter ueber die Sitzung.

-- ============================================================================
-- 1 — Zaehler
-- ============================================================================
alter table public.import_jobs
  add column restart_count integer not null default 0 check (restart_count >= 0);

comment on column public.import_jobs.restart_count is
  'Review B3: Neustarts durch den Nutzer (restart_import_job), hoechstens 3. Getrennt von retry_count (abgebrochene Worker-Laeufe).';

insert into private.pii_inventory (table_schema, table_name, column_name, classification, basis)
values ('public','import_jobs','restart_count','keine pii','Zaehler der Neustarts durch den Nutzer.');

-- ============================================================================
-- 2 — Neustart
-- ============================================================================
create function public.restart_import_job(p_job_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.import_jobs;
  v_max_restarts constant integer := 3;
begin
  select * into v_job
    from public.import_jobs
   where id = p_job_id
   for update;

  if v_job.id is null
     or auth.uid() is null
     or not private.is_member(v_job.organization_id)
     or private.account_locked() then
    raise exception 'restart_import_job: Job nicht gefunden' using errcode = '42501';
  end if;

  -- Idempotent: Ein zweiter Klick auf einen schon neu gestarteten Job ist
  -- kein Fehler und kostet keinen Neustart.
  if v_job.status <> 'failed' then
    return 'not_failed';
  end if;

  -- Neu gestartet wird nur, was der Worker verarbeitet. Ein Eingangsbeleg,
  -- der schon angelegt ist, wird ueber das Review korrigiert, nicht neu gelesen.
  if v_job.file_type is distinct from 'pdf'
     or v_job.incoming_invoice_id is not null
     or (v_job.kind = 'incoming_invoice' and v_job.worker_route is distinct from 'full') then
    return 'not_restartable';
  end if;

  if v_job.restart_count >= v_max_restarts then
    return 'limit';
  end if;

  perform set_config('import.restart_job', p_job_id::text, true);
  update public.import_jobs
     set status        = 'uploaded',
         error_text    = null,
         error_code    = null,
         claimed_by    = null,
         claimed_at    = null,
         retry_count   = 0,
         restart_count = v_job.restart_count + 1
   where id = p_job_id;
  perform set_config('import.restart_job', '', true);

  return 'restarted';
end;
$$;
comment on function public.restart_import_job(uuid) is
  'Review B3: gescheiterten Worker-Job neu starten. Einziger Weg nach uploaded fuer Nutzer; hoechstens 3 Neustarts je Job. Ergebnis: restarted | not_failed | not_restartable | limit.';

revoke execute on function public.restart_import_job(uuid) from public, anon;
grant  execute on function public.restart_import_job(uuid) to authenticated;

-- ============================================================================
-- 3 — Worker-Zustaende und -Spalten fuer Nutzer sperren
-- ============================================================================
create function private.guard_import_job_worker_fields()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_restart boolean;
begin
  if current_setting('role', true) is distinct from 'authenticated' then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.status <> 'uploaded'
       or new.retry_count <> 0
       or new.restart_count <> 0
       or new.claimed_by is not null
       or new.claimed_at is not null then
      raise exception 'Import-Job: ein neuer Job beginnt bei uploaded und ohne Zaehler'
        using errcode = '42501';
    end if;
    return new;
  end if;

  v_restart := current_setting('import.restart_job', true) is not distinct from old.id::text
               and old.status = 'failed' and new.status = 'uploaded';
  if v_restart then
    return new;
  end if;

  if new.retry_count   is distinct from old.retry_count
     or new.restart_count is distinct from old.restart_count
     or new.claimed_by    is distinct from old.claimed_by
     or new.claimed_at    is distinct from old.claimed_at then
    raise exception 'Import-Job: Lease und Zaehler setzt nur der Worker'
      using errcode = '42501';
  end if;

  if new.status is distinct from old.status
     and (new.status in ('uploaded', 'extracting') or old.status = 'extracting') then
    raise exception 'Import-Job: % -> % nur ueber Worker oder restart_import_job', old.status, new.status
      using errcode = '42501';
  end if;

  return new;
end;
$$;

revoke execute on function private.guard_import_job_worker_fields() from public, anon, authenticated;

create trigger import_jobs_worker_fields_guard
  before insert or update on public.import_jobs
  for each row execute function private.guard_import_job_worker_fields();
