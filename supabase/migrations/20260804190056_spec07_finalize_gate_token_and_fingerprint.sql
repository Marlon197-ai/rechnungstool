-- ============================================================================
-- Spec 07 — Review 04.08.2026, Befunde S1 und S5
-- ============================================================================
-- ANGEWANDT am 04.08.2026 über den Supabase MCP.
--
-- **S1: Das Pflicht-Gate war über PostgREST umgehbar.** `finalize_invoice` ist
-- für `authenticated` direkt als /rest/v1/rpc/finalize_invoice erreichbar. Jedes
-- Mitglied konnte damit im eigenen Mandanten eine Nummer ziehen und einen Beleg
-- unveränderbar festschreiben — ohne KoSIT, ohne veraPDF, ohne Artefakte.
-- guidelines 009 („kein Bypass, auch nicht im Dev") galt damit nur für den Weg
-- durch den Route Handler.
--
-- Die Datenbank kann KoSIT nicht ausführen; sie kann aber verlangen, dass der
-- Aufruf **aus dem Serverpfad** kommt. Dafür teilen sich App und Datenbank ein
-- Geheimnis, das die Rolle `authenticated` nicht lesen kann: Es liegt in
-- `private.gate_secrets` (kein Grant, keine Policy) und wird nur von
-- SECURITY-DEFINER-Funktionen gelesen. Die App reicht es aus einer
-- server-seitigen Env-Variablen herein (`FINALIZE_GATE_SECRET`, nie
-- `NEXT_PUBLIC_`, nie geloggt).
--
-- Das ist bewusst **kein** Service-Role-Key: Der bliebe an RLS und
-- Immutability-Trigger vorbei und widerspräche `rules/security.md`. Hier bleibt
-- jeder Zugriff RLS-geprüft, es kommt nur eine Bedingung hinzu.
--
-- Das Geheimnis selbst steht **nicht** in dieser Datei. Es wird nach dem
-- Anwenden gesetzt und gehört in `.env` (siehe `validator/README.md`):
--
--   insert into private.gate_secrets (name, secret) values ('finalize', '…')
--     on conflict (name) do update set secret = excluded.secret, updated_at = now();
--
-- **S5: TOCTOU zwischen Preflight und Commit.** Der Beleg entstand aus der
-- Zeile, wie sie beim Laden des Kontexts aussah. `assert_invoice_totals` prüfte
-- beim Festschreiben die Beträge nach — Käufer, Datum, Leitweg-ID, Notizen und
-- die Positionstexte aber nicht. Eine parallele Änderung ließ Zeile und
-- archiviertes Dokument dauerhaft auseinanderlaufen.
--
-- Gegenmittel ist ein Fingerabdruck über alles Belegrelevante. Er wird **in
-- SQL** gebildet, nicht in TypeScript: Beide Seiten müssten sonst die
-- Textdarstellung von numeric und Datum bitgenau gleich erzeugen, und die erste
-- Abweichung wäre ein falscher Alarm auf einer unumkehrbaren Aktion.

-- ============================================================================
-- 1 — Das geteilte Geheimnis
-- ============================================================================
create table if not exists private.gate_secrets (
  name       text primary key,
  secret     text not null check (length(secret) >= 32),
  updated_at timestamptz not null default now()
);

comment on table private.gate_secrets is
  'Spec 07 (Review 04.08.2026): Nachweis, dass ein RPC-Aufruf aus dem Serverpfad kommt. Kein Grant fuer anon/authenticated — nur SECURITY-DEFINER-Funktionen lesen hier.';

alter table private.gate_secrets enable row level security;
revoke all on table private.gate_secrets from public, anon, authenticated;

create or replace function private.assert_gate_token(p_name text, p_token text)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_secret text;
begin
  select secret into v_secret from private.gate_secrets where name = p_name;

  -- Nicht konfiguriert heisst zu, nicht offen. Sonst waere das Gate genau so
  -- lange wirkungslos, wie jemand vergisst, es einzurichten.
  if v_secret is null then
    raise exception 'Gate-Secret "%" ist nicht konfiguriert — dieser Vorgang ist gesperrt', p_name
      using errcode = '42501';
  end if;

  if p_token is null or p_token <> v_secret then
    raise exception 'Dieser Vorgang ist kein direkt aufrufbarer Endpunkt'
      using errcode = '42501';
  end if;
end;
$$;

revoke execute on function private.assert_gate_token(text, text) from public, anon, authenticated;

-- ============================================================================
-- 2 — Fingerabdruck des belegrelevanten Zustands
-- ============================================================================
-- Enthalten ist alles, was ins Dokument geht. Ausgenommen sind nur die Spalten,
-- die die Festschreibung selbst setzt (Status, Nummer, Snapshot, Artefaktpfade,
-- Summen) — die Summen prueft `private.assert_invoice_totals` unabhaengig, und
-- die Zeile darf dort bewusst vom Preflight abweichen.
--
-- Neue Spalten sind damit automatisch erfasst: Wer eine hinzufuegt, muss sich
-- aktiv fuer den Ausschluss entscheiden. Das ist bei einer Integritaetspruefung
-- die richtige Richtung.
create or replace function private.invoice_fingerprint(p_invoice_id uuid)
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select md5(
    coalesce((
      select (to_jsonb(i)
               - 'status'    - 'number'            - 'finalized_at'
               - 'cancelled_at' - 'cancelled_by_invoice_id'
               - 'artifact_pdf_path' - 'artifact_xml_path'
               - 'seller_snapshot'   - 'spec_version'
               - 'total_net' - 'total_tax' - 'total_gross' - 'tax_breakdown'
               - 'created_at')::text
        from public.invoices i
       where i.id = p_invoice_id
    ), '')
    ||
    coalesce((
      select jsonb_agg(to_jsonb(it) - 'id' - 'invoice_id'
                       order by it.position, it.description)::text
        from public.invoice_items it
       where it.invoice_id = p_invoice_id
    ), '[]')
  );
$$;

revoke execute on function private.invoice_fingerprint(uuid) from public, anon, authenticated;

-- Der Lesezugriff fuer die App. Er ist ungefaehrlich: Der Wert ist ein Hash der
-- eigenen Daten, und ohne Gate-Token nuetzt er niemandem etwas.
create or replace function public.invoice_fingerprint(p_invoice_id uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_org uuid;
begin
  select organization_id into v_org from public.invoices where id = p_invoice_id;
  if not found or not private.is_member(v_org) then
    raise exception 'invoice not found' using errcode = '42501';
  end if;

  return private.invoice_fingerprint(p_invoice_id);
end;
$$;

comment on function public.invoice_fingerprint(uuid) is
  'Spec 07 (Review 04.08.2026): Fingerabdruck des belegrelevanten Zustands. Wird vor dem Lesen der Rechnung geholt und beim Festschreiben zurueckgegeben — weicht er ab, hat sich die Zeile zwischendurch geaendert.';

revoke execute on function public.invoice_fingerprint(uuid) from public, anon;
grant  execute on function public.invoice_fingerprint(uuid) to authenticated;

-- ============================================================================
-- 3 — finalize_invoice mit Gate-Token und Fingerabdruck
-- ============================================================================
-- Ersetzt statt ueberladen: Mit Defaults waere ein Aufruf mehrdeutig (dieselbe
-- Begruendung wie in `finalize_invoice_with_snapshot` und
-- `spec05_integrity_hardening`).
drop function if exists public.finalize_invoice(uuid, jsonb, text, text, text, numeric, numeric, numeric, jsonb);

create function public.finalize_invoice(
  p_invoice_id        uuid,
  p_gate_token        text,
  p_fingerprint       text,
  p_seller_snapshot   jsonb   default null,
  p_spec_version      text    default null,
  p_artifact_pdf_path text    default null,
  p_artifact_xml_path text    default null,
  p_total_net         numeric default null,
  p_total_tax         numeric default null,
  p_total_gross       numeric default null,
  p_tax_breakdown     jsonb   default null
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
  v_net    numeric;
  v_tax    numeric;
  v_gross  numeric;
  v_break  jsonb;
  v_print  text;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;

  -- Vor allem anderen: Kommt der Aufruf aus dem Serverpfad?
  perform private.assert_gate_token('finalize', p_gate_token);

  -- Entwurf sperren, damit zwei Finalisierungen sich nicht überholen.
  select organization_id, extract(year from issue_date)::int,
         total_net, total_tax, total_gross, tax_breakdown
    into v_org, v_year, v_net, v_tax, v_gross, v_break
  from public.invoices
  where id = p_invoice_id and status = 'draft'
  for update;
  if not found then
    raise exception 'invoice not found or not draft' using errcode = '42501';
  end if;

  if not private.is_member(v_org) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  -- Unter der Sperre nachrechnen: Ab hier kann sich nichts mehr bewegen, was
  -- den Beleg betrifft. Weicht der Fingerabdruck ab, wurde die Rechnung
  -- geaendert, nachdem das Dokument daraus entstanden ist — dann waere das
  -- Archiv dauerhaft ein anderes als die Zeile.
  v_print := private.invoice_fingerprint(p_invoice_id);
  if p_fingerprint is null or p_fingerprint <> v_print then
    raise exception
      'Die Rechnung wurde geaendert, seit die Vorschau erzeugt wurde. Bitte erneut pruefen und dann festschreiben.'
      using errcode = '40001';
  end if;

  -- Übergebene Werte gewinnen: Sie stammen aus dem Preflight und damit aus
  -- derselben Berechnung wie der Beleg, der gleich erzeugt wird. Fehlen sie,
  -- bleibt der Stand der Zeile — geprüft wird in beiden Fällen.
  v_net   := coalesce(p_total_net,     v_net);
  v_tax   := coalesce(p_total_tax,     v_tax);
  v_gross := coalesce(p_total_gross,   v_gross);
  v_break := coalesce(p_tax_breakdown, v_break);

  perform private.assert_invoice_totals(p_invoice_id, v_net, v_tax, v_gross, v_break);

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
         seller_snapshot   = coalesce(p_seller_snapshot, seller_snapshot),
         spec_version      = coalesce(p_spec_version, spec_version),
         artifact_pdf_path = coalesce(p_artifact_pdf_path, artifact_pdf_path),
         artifact_xml_path = coalesce(p_artifact_xml_path, artifact_xml_path),
         total_net         = v_net,
         total_tax         = v_tax,
         total_gross       = v_gross,
         tax_breakdown     = v_break
   where id = p_invoice_id;

  return v_number;
end;
$$;

comment on function public.finalize_invoice(uuid, text, text, jsonb, text, text, text, numeric, numeric, numeric, jsonb) is
  'Spec 07: atomare, lueckenlose Nummernvergabe. Nur aus dem Serverpfad aufrufbar (Gate-Token) und nur, wenn die Zeile sich seit dem Preflight nicht geaendert hat (Fingerabdruck).';

revoke execute on function
  public.finalize_invoice(uuid, text, text, jsonb, text, text, text, numeric, numeric, numeric, jsonb)
  from public, anon;
grant execute on function
  public.finalize_invoice(uuid, text, text, jsonb, text, text, text, numeric, numeric, numeric, jsonb)
  to authenticated;

-- ============================================================================
-- 4 — cancel_invoice bekommt dasselbe Gate
-- ============================================================================
-- Allein liesse sich damit kein ungeprueftes Dokument erzeugen — die Funktion
-- verlangt einen bereits festgeschriebenen Gegenbeleg. Sie ist aber genauso ein
-- Schritt, der nur aus dem Serverpfad kommen darf, und stand in derselben
-- Advisor-Meldung. Ein zweiter Massstab fuer denselben Uebergang waere die
-- naechste Luecke.
drop function if exists public.cancel_invoice(uuid, uuid);

create function public.cancel_invoice(
  p_invoice_id        uuid,
  p_storno_invoice_id uuid,
  p_gate_token        text default null
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_uid          uuid := (select auth.uid());
  v_org          uuid;
  v_status       public.invoice_status;
  v_doc          smallint;
  v_cancelled_by uuid;
  s_org          uuid;
  s_status       public.invoice_status;
  s_doc          smallint;
  s_cancels      uuid;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;

  perform private.assert_gate_token('finalize', p_gate_token);

  -- Original sperren: zwei gleichzeitige Storni sollen sich nicht überholen.
  select organization_id, status, document_type, cancelled_by_invoice_id
    into v_org, v_status, v_doc, v_cancelled_by
  from public.invoices
  where id = p_invoice_id
  for update;
  if not found then
    raise exception 'invoice not found' using errcode = '42501';
  end if;

  if not private.is_member(v_org) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  -- Idempotenz: Derselbe Storno ein zweites Mal ist ein No-op, kein Fehler.
  -- Ein *anderer* Storno auf derselben Rechnung dagegen sehr wohl.
  if v_status = 'cancelled' then
    if v_cancelled_by is not distinct from p_storno_invoice_id then
      return;
    end if;
    raise exception 'invoice already cancelled by another document'
      using errcode = '42501';
  end if;

  if v_status <> 'finalized' then
    raise exception 'only a finalized invoice can be cancelled (status %)', v_status
      using errcode = '42501';
  end if;

  if v_doc <> 380 then
    raise exception 'document type % cannot be cancelled', v_doc
      using errcode = '42501';
  end if;

  select organization_id, status, document_type, cancels_invoice_id
    into s_org, s_status, s_doc, s_cancels
  from public.invoices
  where id = p_storno_invoice_id;
  if not found then
    raise exception 'cancellation document not found' using errcode = '42501';
  end if;

  if s_org is distinct from v_org
     or s_status <> 'finalized'
     or s_doc <> 384
     or s_cancels is distinct from p_invoice_id then
    raise exception 'cancellation document does not belong to this invoice'
      using errcode = '42501';
  end if;

  update public.invoices
     set status                  = 'cancelled',
         cancelled_at            = now(),
         cancelled_by_invoice_id = p_storno_invoice_id
   where id = p_invoice_id;
end;
$$;

comment on function public.cancel_invoice(uuid, uuid, text) is
  'Spec 08: setzt die Originalrechnung auf cancelled und verweist auf ihren Storno-Beleg. Nur aus dem Serverpfad aufrufbar (Gate-Token).';

revoke execute on function public.cancel_invoice(uuid, uuid, text) from public, anon;
grant  execute on function public.cancel_invoice(uuid, uuid, text) to authenticated;
