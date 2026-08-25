-- Spec 10: Verfeinerung von `import_jobs` zur Status-Maschine der Import-Pipeline.
--
-- Umbenannt am 25.08.2026 (Spec 15): Die Datei hiess `20260730071500_…`,
-- angewandt ist sie remote aber als Version `20260730051550`. Ein `db push`
-- haette sie deshalb ein zweites Mal angewandt. Inhalt unveraendert, nur der
-- Dateiname folgt jetzt der Migrationshistorie. Die Reihenfolge aendert sich
-- nicht: Beide Zeitstempel liegen zwischen 20260729054918 und 20260801170707.
--
-- Die Tabelle steht seit Spec 01 mit `status text` und den Lease-Spalten aus
-- guidelines 008. Hier kommen das Vokabular, die Ergebnisspalten und die
-- Uebergangsregeln dazu.
--
-- Die Maschine (guidelines 003 — eine Stufe pro Request):
--
--   uploaded ──┬─► parsing    ──► extracted ──► confirmed   (Markdown, Vercel)
--              └─► extracting ──► extracted ──► confirmed   (PDF, lokaler Worker)
--                       │              │
--                       └──► failed ◄──┘
--
-- `confirmed` gehoert Spec 11 und wird hier nur im Vokabular reserviert; der
-- Uebergang dorthin ist bereits erlaubt, damit 11 keine Migration braucht, um
-- ihn zu benutzen.

-- ============================================================================
-- 1 — Vokabular
-- ============================================================================
-- Echte Enums statt `text` + Check, wie bei `public.invoice_status` (Spec 01):
-- ein Tippfehler ist damit ein Fehler beim Schreiben und nicht eine Zeile, die
-- niemand mehr findet.

create type public.import_job_status as enum (
  'uploaded',    -- Datei liegt im Storage, nichts ist passiert
  'parsing',     -- Markdown-Stage laeuft (Vercel)
  'extracting',  -- Worker haelt die Lease und fragt das Modell (008)
  'extracted',   -- Ergebnis liegt am Job und wartet auf das Review (11)
  'failed',      -- Endzustand mit `error_text`
  'confirmed'    -- Spec 11 hat daraus einen Entwurf gemacht
);

create type public.import_file_type as enum ('pdf', 'markdown');

-- Die Tabelle ist leer (gepruefte Voraussetzung), der Cast ist deshalb
-- risikofrei und braucht keine Abbildung von Altwerten.
alter table public.import_jobs
  alter column status drop default,
  alter column status type public.import_job_status
    using status::public.import_job_status,
  alter column status set default 'uploaded';

-- ============================================================================
-- 2 — Ergebnis-, Fehler- und Verknuepfungsspalten
-- ============================================================================

alter table public.import_jobs
  -- Welcher Pfad zustaendig ist. Wird beim Upload aus dem *Inhalt* bestimmt
  -- (Magic Bytes), nicht aus der Dateiendung.
  add column file_type public.import_file_type,

  -- Das Extraktionsergebnis, roh und unnormalisiert. Der File-Adapter macht
  -- daraus einen `InvoiceDraft` (guidelines 002) — hier steht bewusst noch
  -- kein berechneter Betrag: **kein LLM rechnet**.
  add column extraction_result jsonb,

  -- Feld -> Confidence. Speist die Markierungen im Review (11) und entsteht
  -- aus zwei Quellen (016): Abweichung zwischen den beiden Paessen und
  -- deterministische Regeln.
  add column field_confidence jsonb,

  -- Klartext fuer den Nutzer, nie ein Stacktrace und nie Dokumentinhalt.
  add column error_text text,

  -- Zaehlt die Korrektur-Versuche der LLM-Stufe (max. 2, danach `failed`).
  add column retry_count integer not null default 0,

  -- Nur zur Anzeige. Der Storage-Pfad traegt ihn nicht — dort steht ein
  -- sanitisierter Name, damit ein praeparierter Dateiname keinen Pfad baut.
  add column original_filename text,

  -- Setzt Spec 11 beim Bestaetigen. `on delete set null`: Ein geloeschter
  -- Entwurf darf den Job nicht mitreissen, der Job ist der Nachweis, woher
  -- die Daten kamen (guidelines 014).
  add column invoice_id uuid references public.invoices (id) on delete set null;

comment on column public.import_jobs.extraction_result is
  'Rohes Extraktionsergebnis (zod-validiert, bevor es hier landet). Normalisierung macht der File-Adapter, Persistenz als Entwurf macht Spec 11.';
comment on column public.import_jobs.field_confidence is
  'guidelines 016: Feld -> Confidence aus Zwei-Pass-Abweichung und deterministischen Regeln. Grundlage der Markierungen im Review.';

-- Der Worker sucht genau eine Menge: PDF-Jobs, die frei oder deren Lease
-- abgelaufen ist. Dafuer ein eigener Index — der bestehende
-- `import_jobs_org_status_idx` beantwortet die Frage des Nutzers, nicht die
-- des Workers (der ueber alle Mandanten sucht, 008).
create index import_jobs_claimable_idx
  on public.import_jobs (status, claimed_at)
  where status in ('uploaded', 'extracting');

-- ============================================================================
-- 3 — Uebergangsregeln als Trigger
-- ============================================================================
-- Warum ein Trigger und nicht die Anwendung: Die Policy `import_jobs_all` gibt
-- jedem Mitglied volles Schreibrecht auf die Jobs seines Mandanten, und
-- PostgREST ist direkt erreichbar — eine Regel, die nur im Route Handler
-- steht, ist keine Regel (learning.md, 26.07.2026). Der Trigger gilt fuer
-- Client **und** Worker gleichermassen; beide bewegen sich in derselben
-- Maschine.
--
-- Was hier absichtlich NICHT geprueft wird: wer welchen Uebergang macht. Ein
-- Mitglied, das seinen eigenen Job manipuliert, faelscht sich hoechstens
-- selbst einen Extraktionsvorschlag — den es in Spec 11 ohnehin frei
-- ueberschreiben kann. Die Grenze, die zaehlt, ist die zwischen Mandanten,
-- und die haelt die RLS.

create or replace function private.guard_import_job_transition()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if old.status = new.status then
    return new;
  end if;

  -- `organization_id` ist die Identitaet des Jobs, nicht ein Attribut. Ein
  -- Umhaengen waere ein Mandantenwechsel und ist auch fuer den Besitzer
  -- ausgeschlossen.
  if old.organization_id <> new.organization_id then
    raise exception 'Import-Job: organization_id ist unveraenderbar'
      using errcode = '42501';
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

create trigger import_jobs_guard_transition
  before update on public.import_jobs
  for each row execute function private.guard_import_job_transition();

-- ============================================================================
-- 4 — Claim mit Lease
-- ============================================================================
-- Der Claim muss atomar sein: Zwei Worker duerfen denselben Job nicht beide
-- bekommen. Ein einzelnes bedingtes UPDATE leistet das in Postgres von selbst
-- — entscheidend ist, dass die Bedingung **im** Statement steht und nicht als
-- vorheriges SELECT im Worker.
--
-- Als Funktion und nicht als PostgREST-Update, weil die Lease-Bedingung ein
-- Zeitvergleich ist, der sich in einer Query-Zeile nur unleserlich ausdruecken
-- laesst — und weil `grant ... to service_role` hier die Zugriffsgrenze
-- praezise beschreibt.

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
begin
  if p_worker is null or length(trim(p_worker)) = 0 then
    raise exception 'claim_import_job: p_worker fehlt' using errcode = '22023';
  end if;

  update public.import_jobs j
     set status     = 'extracting',
         claimed_by = p_worker,
         claimed_at = now()
   where j.id = p_job_id
     and j.file_type = 'pdf'
     and (
       j.status = 'uploaded'
       -- Abgelaufene Lease: der vorige Worker ist weg, der Job ist wieder frei.
       or (j.status = 'extracting'
           and j.claimed_at < now() - make_interval(secs => p_lease_seconds))
     )
  returning j.* into v_job;

  -- Kein Treffer heisst: schon vergeben, falscher Typ oder falscher Zustand.
  -- Das ist kein Fehler, sondern die normale Antwort im Wettlauf.
  return v_job;
end;
$$;

comment on function public.claim_import_job(uuid, text, integer) is
  'guidelines 008: atomarer Claim eines PDF-Jobs mit Lease. Nur fuer den Worker (service_role) — nie fuer die App-Session.';

-- Der Worker ist der einzige Aufrufer. `revoke from public` allein reicht bei
-- Supabase nicht, die Default-Grants haengen an den Rollen (learning.md,
-- 23.07.2026) — deshalb anon und authenticated ausdruecklich.
revoke execute on function public.claim_import_job(uuid, text, integer) from public, anon, authenticated;
grant  execute on function public.claim_import_job(uuid, text, integer) to service_role;

-- ============================================================================
-- 5 — Realtime
-- ============================================================================
-- Ohne Publikation liefert Realtime keine Aenderungen an dieser Tabelle. Der
-- Worker haengt daran (008), die Statusanzeige in der App ebenso (003).
-- `replica identity full`, damit `old` in UPDATE-Events mehr traegt als den
-- Primaerschluessel — der Worker unterscheidet daran einen echten
-- Statuswechsel von einem beliebigen Feld-Update.

alter table public.import_jobs replica identity full;

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'import_jobs'
  ) then
    alter publication supabase_realtime add table public.import_jobs;
  end if;
end;
$$;

-- ============================================================================
-- 6 — Storage: Quelldateien
-- ============================================================================
-- Die Quelldateien liegen im **selben** Bucket wie die Rechnungsartefakte
-- (guidelines 014: gleiche Aufbewahrung, gleiche Soft-Delete-Regel) unter
--
--     {organization_id}/imports/{job_id}/{sanitisierter_dateiname}
--
-- Das erste Pfadsegment bleibt damit die `organization_id` — die Policies aus
-- Spec 07 (`private.is_member_path((storage.foldername(name))[1])`) greifen
-- unveraendert, es entsteht keine zweite Zugriffsflaeche. Auch hier gilt
-- weiterhin nur `select` + `insert`: eine hochgeladene Quelldatei ist ein
-- Nachweis und wird nicht ueberschrieben.
--
-- Ergaenzt werden nur die erlaubten MIME-Typen. `text/plain` steht daneben,
-- weil Browser eine `.md`-Datei je nach System so ausliefern; der Upload
-- entscheidet ohnehin am Inhalt, nicht am gemeldeten Typ.

update storage.buckets
   set allowed_mime_types = array[
         'application/pdf',
         'application/xml',
         'text/xml',
         'text/markdown',
         'text/plain'
       ]
 where id = 'invoices';
