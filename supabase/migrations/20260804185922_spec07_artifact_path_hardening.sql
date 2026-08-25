-- ============================================================================
-- Spec 07 — Review 04.08.2026, Befund S2: Das Archiv war mandantenintern
-- beschreibbar und damit vergiftbar.
-- ============================================================================
-- ANGEWANDT am 04.08.2026 über den Supabase MCP.
--
-- Die INSERT-Policy prüfte ausschließlich das erste Pfadsegment. Damit konnte
-- jedes Mitglied *vor* dem Finalisieren ein beliebiges PDF nach
-- `{org}/{invoice_id}/zugferd.pdf` legen. Der Upload der Finalisierung lief
-- danach in einen 409, den `archiveArtifacts` als Idempotenzfall wertete — im
-- Archiv stand ein nie validiertes Dokument, und die Zeile war ab da
-- unveränderbar.
--
-- Zwei Linien dagegen, hier die erste (die zweite ist die Byte-Gegenprobe in
-- `src/lib/invoice/archive.ts`):
--
--   1. Der Pfad muss auf eine **existierende, bereits festgeschriebene**
--      Rechnung des eigenen Mandanten zeigen. Solange die Rechnung `draft` ist,
--      gibt es also gar kein Zeitfenster zum Vorbelegen.
--   2. Es gibt genau zwei erlaubte Dateinamen und genau zwei Pfadsegmente. Der
--      Bucket ist ein Archiv, kein Ablageplatz.

-- ----------------------------------------------------------------------------
-- 1 — Prüfung für den vollständigen Artefaktpfad
-- ----------------------------------------------------------------------------
-- Wie `private.is_member_path`: Der Objektname ist vom Client beeinflussbar,
-- ein `::uuid`-Cast auf ein beliebiges Segment würde die gesamte Abfrage mit
-- 22P02 abbrechen statt die Zeile still auszufiltern. Ein fehlerhafter Pfad ist
-- kein Serverfehler, sondern schlicht kein Treffer.
create or replace function private.is_artifact_path(p_org text, p_invoice text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_org     uuid;
  v_invoice uuid;
begin
  if p_org is null or p_invoice is null then
    return false;
  end if;

  begin
    v_org     := p_org::uuid;
    v_invoice := p_invoice::uuid;
  exception when invalid_text_representation then
    return false;
  end;

  if not private.is_member(v_org) then
    return false;
  end if;

  -- `status <> 'draft'`: Artefakte entstehen ausschliesslich zu einem Beleg,
  -- der seine Nummer schon hat. Genau das schliesst das Vorbelegen aus.
  return exists (
    select 1
      from public.invoices
     where id = v_invoice
       and organization_id = v_org
       and status <> 'draft'
  );
end;
$$;

revoke execute on function private.is_artifact_path(text, text) from public;
grant  execute on function private.is_artifact_path(text, text) to authenticated, service_role;

-- ----------------------------------------------------------------------------
-- 2 — Die verengte INSERT-Policy
-- ----------------------------------------------------------------------------
-- SELECT bleibt, wie es war: Lesen darf jedes Mitglied im eigenen Ordner, und
-- das ist auch für die Gegenprobe nötig. UPDATE und DELETE gibt es weiterhin
-- nicht — Überschreiben wäre auf Dateiebene der Bruch, den der
-- Immutability-Trigger auf der Zeile verhindert.
drop policy if exists invoice_artifacts_insert on storage.objects;
create policy invoice_artifacts_insert
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'invoices'
    and array_length(storage.foldername(name), 1) = 2
    and storage.filename(name) in ('zugferd.pdf', 'xrechnung.xml')
    and private.is_artifact_path(
          (storage.foldername(name))[1],
          (storage.foldername(name))[2]
        )
  );

comment on function private.is_artifact_path(text, text) is
  'Spec 07 (Review 04.08.2026): Gehoert dieser Artefaktpfad zu einer festgeschriebenen Rechnung des eigenen Mandanten? Verhindert das Vorbelegen von Archivpfaden.';
