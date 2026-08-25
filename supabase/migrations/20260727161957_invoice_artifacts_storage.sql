-- Spec 07: Archiv der finalisierten Rechnungsartefakte.
--
-- Pfadschema: {organization_id}/{invoice_id}/{dateiname}
-- Die Mandantentrennung haengt damit am ersten Pfadsegment — genau wie die
-- RLS-Policies unten es pruefen.

-- --------------------------------------------------------------------------
-- 1) Bucket. Privat: guidelines 015 (Aufbewahrung) und rules/security.md.
--    Gelesen wird ausschliesslich ueber die Session des Nutzers, nie oeffentlich.
-- --------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'invoices', 'invoices', false,
  26214400,                                  -- 25 MiB; eine Rechnung liegt bei ~30 KB
  array['application/pdf', 'application/xml', 'text/xml']
)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- --------------------------------------------------------------------------
-- 2) Mitgliedschaftspruefung fuer Pfadsegmente.
--
--    `private.is_member` erwartet eine uuid. Der Objektname ist aber vom Client
--    beeinflussbar, und ein `::uuid`-Cast auf ein beliebiges Pfadsegment wuerde
--    bei jedem Nicht-UUID-Ordner die gesamte Abfrage mit 22P02 abbrechen statt
--    die Zeile still auszufiltern. Ein fehlerhafter Pfad ist aber kein
--    Serverfehler, sondern schlicht kein Treffer.
-- --------------------------------------------------------------------------
create or replace function private.is_member_path(p_segment text)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_org uuid;
begin
  begin
    v_org := p_segment::uuid;
  exception when invalid_text_representation then
    return false;
  end;

  return private.is_member(v_org);
end;
$$;

revoke execute on function private.is_member_path(text) from public;

-- --------------------------------------------------------------------------
-- 3) Policies auf storage.objects.
--
--    Bewusst nur SELECT und INSERT: Artefakte gehoeren zu finalisierten,
--    unveraenderbaren Rechnungen (guidelines 004). Ein UPDATE oder DELETE waere
--    genau der Bruch, den der Immutability-Trigger auf der Rechnungszeile
--    verhindert — auf Dateiebene waere er sonst weiterhin moeglich.
--    Das Aufraeumen beim Loeschantrag laeuft ueber den Admin-Pfad (Spec 14),
--    nicht ueber die Nutzersession.
-- --------------------------------------------------------------------------
drop policy if exists invoice_artifacts_select on storage.objects;
create policy invoice_artifacts_select
  on storage.objects for select
  to authenticated
  using (
    bucket_id = 'invoices'
    and private.is_member_path((storage.foldername(name))[1])
  );

drop policy if exists invoice_artifacts_insert on storage.objects;
create policy invoice_artifacts_insert
  on storage.objects for insert
  to authenticated
  with check (
    bucket_id = 'invoices'
    and private.is_member_path((storage.foldername(name))[1])
  );
