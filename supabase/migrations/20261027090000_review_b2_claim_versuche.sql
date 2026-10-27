-- Review 02.10.2026, Befund B2b: Poison Job
--
-- Ein Job, an dem der Worker abstuerzt (Speicher, Skia, unerwarteter Fehler),
-- bleibt auf `extracting`. Nach Ablauf der Lease holt `sweep()` ihn erneut,
-- `claim_import_job` zaehlte dabei nichts mit — der Job kam nie zur Ruhe und
-- wiederholte bei jedem Claim den Absturz (Beleg: `retry_count` nach zwei
-- Claims = 0).
--
-- Jetzt zaehlt der Claim jede Uebernahme einer abgelaufenen Lease in
-- `retry_count`. Ist die Grenze erreicht, setzt er den Job statt eines
-- weiteren Laufs auf `failed` und liefert keinen Job zurueck.
--
-- Gezaehlt wird bewusst nur die abgelaufene Lease, nicht jeder Claim: Ein
-- Worker, der den Job selbst zurueckgibt (`release`, z. B. Ollama nicht
-- erreichbar), setzt ihn auf `uploaded`. Das ist ein Betriebszustand, kein
-- Mangel des Dokuments, und darf den Job nicht verbrauchen. Eine abgelaufene
-- Lease heisst dagegen: Der letzte Lauf endete ohne Rueckmeldung.
--
-- Grenze 2: Erstlauf plus zwei Uebernahmen, also drei Laeufe; am dritten
-- abgelaufenen Lease endet der Job. Ein Neustart durch den Nutzer setzt
-- `retry_count` auf 0 (`src/lib/import/stage.ts`) — das begrenzt B3, nicht B2.

create or replace function public.claim_import_job(
  p_job_id uuid,
  p_worker text,
  p_lease_seconds integer default 600
)
returns public.import_jobs
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.import_jobs;
  v_max_reclaims constant integer := 2;
begin
  if p_worker is null or length(trim(p_worker)) = 0 then
    raise exception 'claim_import_job: p_worker fehlt' using errcode = '22023';
  end if;

  -- Abgelaufene Lease mit verbrauchten Versuchen: beenden statt neu vergeben.
  update public.import_jobs j
     set status     = 'failed',
         error_text = 'Die Verarbeitung brach wiederholt ab. Bitte die Datei prüfen und neu hochladen.',
         error_code = 'worker_attempts_exhausted'
   where j.id = p_job_id
     and j.file_type = 'pdf'
     and (j.kind = 'outgoing_draft'
          or (j.kind = 'incoming_invoice' and j.worker_route = 'full'))
     and j.status = 'extracting'
     and j.claimed_at < now() - make_interval(secs => p_lease_seconds)
     and j.retry_count >= v_max_reclaims;

  if found then
    return null;
  end if;

  update public.import_jobs j
     set status      = 'extracting',
         claimed_by  = p_worker,
         claimed_at  = now(),
         retry_count = j.retry_count + case when j.status = 'extracting' then 1 else 0 end
   where j.id = p_job_id
     and j.file_type = 'pdf'
     and (j.kind = 'outgoing_draft'
          or (j.kind = 'incoming_invoice' and j.worker_route = 'full'))
     and (
       j.status = 'uploaded'
       or (j.status = 'extracting'
           and j.claimed_at < now() - make_interval(secs => p_lease_seconds))
     )
  returning j.* into v_job;

  -- Kein Treffer heisst: schon vergeben, falsche Art, keine Route, falscher
  -- Typ oder falscher Zustand. Das ist die normale Antwort im Wettlauf.
  return v_job;
end;
$$;
comment on function public.claim_import_job(uuid, text, integer) is
  'guidelines 008: atomarer Claim eines PDF-Jobs mit Lease. Nur fuer den Worker (service_role). Ausgangsseite immer, Eingangsseite seit Spec 19 nur mit worker_route = full. Seit Review B2b: Uebernahmen abgelaufener Leases zaehlen in retry_count, ab 2 endet der Job als failed.';

revoke execute on function public.claim_import_job(uuid, text, integer) from public, anon, authenticated;
grant  execute on function public.claim_import_job(uuid, text, integer) to service_role;
