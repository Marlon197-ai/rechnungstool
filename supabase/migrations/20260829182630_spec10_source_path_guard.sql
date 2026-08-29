-- Spec 10, Review 29.08.2026 — Befund S1: `source_path` ist eine Ableitung,
-- keine Eingabe.
--
-- Ausgangslage: `grant ... update on public.import_jobs to authenticated` gilt
-- fuer alle Spalten, die Policy `import_jobs_all` erlaubt jedes Update im
-- eigenen Mandanten, und PostgREST ist direkt erreichbar. `source_path` war
-- damit frei setzbar. Der Worker faehrt mit dem Service-Role-Key und kennt
-- keine Storage-Policy — er haette jeden Pfad geladen, der in der Zeile steht,
-- auch den eines fremden Mandanten. Zweite Folge derselben Luecke: Spec 14
-- sammelt `import_jobs.source_path` in `pending_storage_deletions`, ein
-- umgebogener Pfad haette die eigene DSGVO-Loeschung auf ein fremdes Artefakt
-- gelenkt.
--
-- Der Code prueft dasselbe (`isExpectedSourcePath`), aber eine Regel, die nur
-- im Route Handler oder im Worker steht, ist keine Regel (learning.md,
-- 26.07.2026) — PostgREST geht an beiden vorbei.
--
-- Geprueft wird das **Praefix** und nicht der vollstaendige Pfad: Der Dateiname
-- haengt am `file_type` und gehoert in den Code, die Mandanten- und
-- Job-Zugehoerigkeit gehoert hierher. Beides zusammen ergibt den exakten Wert.

create or replace function private.guard_import_job_source_path()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.source_path is null then
    return new;
  end if;

  if new.source_path not like (new.organization_id::text || '/imports/' || new.id::text || '/%') then
    raise exception 'Import-Job: source_path muss unter %/imports/%/ liegen',
      new.organization_id, new.id
      using errcode = '42501';
  end if;

  -- Einmal gesetzt, bleibt der Pfad stehen. Der Upload schreibt ihn genau
  -- einmal (null -> Pfad); jede weitere Aenderung waere ein Umbiegen.
  if tg_op = 'UPDATE'
     and old.source_path is not null
     and old.source_path is distinct from new.source_path then
    raise exception 'Import-Job: source_path ist unveraenderbar'
      using errcode = '42501';
  end if;

  return new;
end;
$$;

create trigger import_jobs_guard_source_path
  before insert or update on public.import_jobs
  for each row execute function private.guard_import_job_source_path();

-- ---------------------------------------------------------------------------
-- Befund S5: Die Unveraenderbarkeit der `organization_id` galt nur bei einem
-- Statuswechsel.
-- ---------------------------------------------------------------------------
-- `guard_import_job_transition` kehrte bei `old.status = new.status` in der
-- ersten Zeile zurueck — die Pruefung darunter lief in genau dem Fall nie. Die
-- RLS verhindert zwar den Sprung in einen fremden Mandanten (`with check`),
-- aber ein Nutzer mit zwei Mitgliedschaften konnte den Job zwischen ihnen
-- umhaengen, obwohl der Code das ausschliesst. Die Pruefung steht jetzt vor
-- dem Kurzschluss.

create or replace function private.guard_import_job_transition()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- `organization_id` ist die Identitaet des Jobs, nicht ein Attribut. Ein
  -- Umhaengen waere ein Mandantenwechsel und ist auch fuer den Besitzer
  -- ausgeschlossen — unabhaengig davon, ob sich der Status mitbewegt.
  if old.organization_id <> new.organization_id then
    raise exception 'Import-Job: organization_id ist unveraenderbar'
      using errcode = '42501';
  end if;

  if old.status = new.status then
    return new;
  end if;

  if (old.status, new.status) in (
    ('uploaded',   'parsing'),
    ('uploaded',   'extracting'),
    ('parsing',    'extracted'),
    ('parsing',    'failed'),
    ('extracting', 'extracted'),
    ('extracting', 'failed'),
    -- Reclaim: eine abgelaufene Lease faellt zurueck, damit ein anderer
    -- Worker den Job holen kann (008).
    ('extracting', 'uploaded'),
    -- Ein gescheiterter Job darf erneut angestossen werden — die Pipeline ist
    -- idempotent, ein Retry ueberschreibt sauber statt zu duplizieren.
    ('failed',     'uploaded'),
    ('extracted',  'confirmed')
  ) then
    return new;
  end if;

  raise exception 'Import-Job: unzulaessiger Statusuebergang % -> %', old.status, new.status
    using errcode = '42501';
end;
$$;

comment on function private.guard_import_job_source_path() is
  'Spec 10 (Review 29.08.2026, S1): source_path muss unter {organization_id}/imports/{id}/ liegen und ist nach dem Setzen unveraenderbar. Der Worker faehrt mit service_role und wird von keiner Storage-Policy gebremst.';
