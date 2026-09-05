-- ============================================================================
-- 14 — Die Karenzsperre bekommt eine zweite Linie in der Datenbank
-- ============================================================================
-- Review 05.09.2026, S3. Die Sperre stand ausschliesslich in `proxy.ts`. Wer
-- mit gueltigem JWT und dem — oeffentlichen — Publishable Key direkt an
-- PostgREST ging, schrieb waehrend der Karenz weiter: Entwuerfe, Positionen,
-- Stammdaten, Import-Jobs. Kein Mandantenloch (es sind die eigenen Daten),
-- aber die Spec sagt "keine neue Rechnung, kein Finalisieren", und eine
-- Zusage, die nur die Oberflaeche haelt, ist keine.
--
-- ABSICHTLICH NUR SCHREIBEN. Lesen bleibt erlaubt: Die Statusseite selbst
-- laeuft im (app)-Layout, das den aktiven Mandanten aufloest — eine Sperre auf
-- SELECT wuerde genau die Seite unbrauchbar machen, die waehrend der Karenz
-- als einzige erreichbar sein soll. Die Karenz schuetzt davor, dass neuer
-- Bestand entsteht, den der Loeschlauf danach nicht kennt; sie ist kein
-- Leseverbot gegen die eigenen Daten.
--
-- INSERT und UPDATE scheitern laut (42501 aus dem WITH CHECK), DELETE trifft
-- 0 Zeilen — eine USING-Bedingung kennt keinen Gegenpart, der werfen koennte.
-- Beides ist gesperrt; nur die Auskunft unterscheidet sich.
--
-- Der Weg ueber `finalize_invoice`/`cancel_invoice` bleibt hiervon unberuehrt:
-- Diese Funktionen sind SECURITY DEFINER und umgehen RLS ohnehin — sie haengen
-- am Gate-Token, das nur server-seitig existiert, und die Route davor
-- beantwortet die Karenz mit 423.

-- ----------------------------------------------------------------------------
-- 1 — Der Zustand als Praedikat, an genau einer Stelle
-- ----------------------------------------------------------------------------
create function private.account_locked()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.deletion_requests d
     where d.user_id = (select auth.uid())
       and d.status  = 'pending'
  );
$$;

comment on function private.account_locked() is
  'Spec 14: Hat die aufrufende Sitzung einen offenen Loeschantrag? Sperrt schreibende Policies waehrend der Karenz (Review 05.09.2026, S3).';

revoke execute on function private.account_locked() from public, anon;
grant execute on function private.account_locked() to authenticated;

-- ----------------------------------------------------------------------------
-- 2 — Rechnungen: Entwuerfe anlegen, aendern, loeschen
-- ----------------------------------------------------------------------------
alter policy invoice_insert on public.invoices
  with check (private.is_member(organization_id)
              and status = 'draft'
              and not private.account_locked());

alter policy invoice_update on public.invoices
  using       (private.is_member(organization_id) and status = 'draft')
  with check  (private.is_member(organization_id)
               and status = 'draft'
               and not private.account_locked());

alter policy invoice_delete on public.invoices
  using (private.is_member(organization_id)
         and status = 'draft'
         and not private.account_locked());

-- ----------------------------------------------------------------------------
-- 3 — Positionen, Import-Jobs, Organisation: `for all` aufteilen
-- ----------------------------------------------------------------------------
-- Eine `for all`-Policy legt dieselbe Bedingung auf Lesen und Schreiben. Um
-- das Schreiben allein zu sperren, muss sie getrennt werden — die Lesehaelfte
-- bleibt wortgleich wie bisher.
drop policy invoice_items_all on public.invoice_items;

create policy invoice_items_select on public.invoice_items
  for select using (exists (
    select 1 from public.invoices i
     where i.id = invoice_items.invoice_id
       and private.is_member(i.organization_id)));

create policy invoice_items_insert on public.invoice_items
  for insert with check (exists (
    select 1 from public.invoices i
     where i.id = invoice_items.invoice_id
       and private.is_member(i.organization_id))
    and not private.account_locked());

create policy invoice_items_update on public.invoice_items
  for update using (exists (
    select 1 from public.invoices i
     where i.id = invoice_items.invoice_id
       and private.is_member(i.organization_id)))
  with check (exists (
    select 1 from public.invoices i
     where i.id = invoice_items.invoice_id
       and private.is_member(i.organization_id))
    and not private.account_locked());

create policy invoice_items_delete on public.invoice_items
  for delete using (exists (
    select 1 from public.invoices i
     where i.id = invoice_items.invoice_id
       and private.is_member(i.organization_id))
    and not private.account_locked());

drop policy import_jobs_all on public.import_jobs;

create policy import_jobs_select on public.import_jobs
  for select using (private.is_member(organization_id));

create policy import_jobs_insert on public.import_jobs
  for insert with check (private.is_member(organization_id)
                         and not private.account_locked());

create policy import_jobs_update on public.import_jobs
  for update using      (private.is_member(organization_id))
             with check (private.is_member(organization_id)
                         and not private.account_locked());

create policy import_jobs_delete on public.import_jobs
  for delete using (private.is_member(organization_id)
                    and not private.account_locked());

drop policy org_member_all on public.organizations;

create policy org_member_select on public.organizations
  for select using (private.is_member(id));

create policy org_member_update on public.organizations
  for update using      (private.is_member(id))
             with check (private.is_member(id)
                         and not private.account_locked());

-- Kein insert und kein delete: Organisationen entstehen ausschliesslich ueber
-- den Signup-Trigger (Spec 02) und werden nie geloescht, sondern per
-- `deleted_at` stillgelegt. Die alte `for all`-Policy hat beides formal
-- erlaubt; ohne Grant war es folgenlos, jetzt steht es auch in der Policy.

-- ----------------------------------------------------------------------------
-- 4 — Stammdaten
-- ----------------------------------------------------------------------------
alter policy profile_insert on public.profiles
  with check (private.is_member(organization_id)
              and not private.account_locked());

alter policy profile_update on public.profiles
  using      (private.is_member(organization_id))
  with check (private.is_member(organization_id)
              and not private.account_locked());
