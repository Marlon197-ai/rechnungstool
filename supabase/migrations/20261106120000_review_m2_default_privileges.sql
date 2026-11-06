-- Security-Review 06.11.2026, Befund M2 — Default-Privilegien + fail-open-Pruefung
--
-- ## Der Befund
--
-- Auf der gehosteten Instanz vergibt `pg_default_acl` fuer das Schema `public`
-- an `anon` und `authenticated` EXECUTE auf **jede neue Funktion** und alle
-- Rechte auf **jede neue Tabelle und Sequenz**. Dazu kommt das eingebaute
-- Postgres-Default „EXECUTE fuer PUBLIC“ auf jede neue Funktion. Lokal und in
-- der CI sieht die Voreinstellung anders aus (`postgres=X` fuer Funktionen,
-- `Dxtm` fuer Tabellen) — dieselbe Abweichung, die beim Einspielen von Spec
-- 17–22 schon 39 Rechte Unterschied erzeugt hat.
--
-- Bisher hielt die Trennung, weil **jede** Migration ihre Funktionen mit
-- `revoke … from public, anon` und einem expliziten `grant … to authenticated`
-- abschliesst (geprueft am 06.11.: alle 24 Funktionen in `public` tragen
-- explizite Rechte, keine haengt an der Voreinstellung). Ein einziges
-- vergessenes `revoke` haette aber genuegt — und zwei Definer-Funktionen
-- waren fuer genau diesen Fall offen:
--
--   if auth.uid() is not null and (not private.is_member(…) …) then raise …
--
-- Ohne Sitzung (`anon`) entfiel die Mandantenpruefung vollstaendig. Gemeint
-- war „interner Aufrufer“ (Service Role, direkte DB-Verbindung in Tests und
-- Runbooks); getroffen haette es jeden anonymen PostgREST-Aufruf, sobald die
-- Funktion fuer `anon` ausfuehrbar geworden waere. Bei den sechs weiteren
-- Funktionen mit demselben Muster haelt zusaetzlich das Gate-Secret, das ein
-- anonymer Aufrufer nicht kennt — sie bleiben hier unberuehrt.
--
-- ## Was diese Migration tut
--
-- 1. Default-Privilegien der Rolle `postgres` (sie fuehrt die Migrationen aus):
--    - global: kein EXECUTE fuer PUBLIC auf neue Funktionen
--    - `public`: keinerlei Rechte fuer `anon`, `authenticated`, `service_role`
--      auf neue Funktionen, Tabellen und Sequenzen
--    Damit gilt gehostet, lokal und in der CI dasselbe: Rechte entstehen nur
--    noch durch ein ausdrueckliches `grant` in der Migration — so, wie es die
--    bestehenden Migrationen ohnehin schreiben. Bestehende Objekte aendern
--    sich nicht (Default-Privilegien wirken nur auf kuenftig angelegte).
--    Folge fuer kuenftige Migrationen: Eine Hilfsfunktion in `private`, die
--    eine Policy als `authenticated` aufruft, braucht ihr eigenes `grant`
--    (wie heute schon `private.is_member`). Fehlt es, scheitert sie laut
--    mit „permission denied“ — fail-closed.
-- 2. `private.is_internal_caller()`: „keine Sitzung“ zaehlt nur noch als
--    vertrauenswuerdig, wenn der Aufruf von der Service Role kommt oder nicht
--    ueber PostgREST (`session_user` ≠ `authenticator`). Ein anonymer
--    PostgREST-Aufruf faellt damit in die Mitgliedschaftspruefung und scheitert.
-- 3. `upsert_purchase_order` und `list_datev_orphan_uploads` nutzen sie. Die
--    Funktionskoerper sind unveraendert aus der Datenbank uebernommen
--    (`pg_get_functiondef`); geaendert ist nur die erste Bedingung.
--
-- Die Pruefung, dass das so bleibt, steht in
-- `supabase/tests/23-default-privileges.test.sql`.

-- ===========================================================================
-- 1 — Default-Privilegien
-- ===========================================================================
alter default privileges for role postgres
  revoke execute on functions from public;

alter default privileges for role postgres in schema public
  revoke all on functions from anon, authenticated, service_role;

alter default privileges for role postgres in schema public
  revoke all on tables from anon, authenticated, service_role;

alter default privileges for role postgres in schema public
  revoke all on sequences from anon, authenticated, service_role;

-- ===========================================================================
-- 2 — Wer gilt ohne Sitzung als interner Aufrufer?
-- ===========================================================================
-- PostgREST meldet sich als `authenticator` an und wechselt dann in die Rolle
-- aus dem Token. `session_user` bleibt dabei `authenticator` — auch innerhalb
-- einer `security definer`-Funktion. Die Service Role kommt ebenfalls ueber
-- PostgREST, traegt aber `role = service_role` im Token.
create or replace function private.is_internal_caller()
returns boolean
language sql
stable
security invoker
set search_path = ''
as $$
  select auth.uid() is null
     and (
       coalesce(auth.jwt() ->> 'role', '') = 'service_role'
       or session_user::text <> 'authenticator'
     );
$$;

revoke all on function private.is_internal_caller() from public, anon, authenticated;

-- ===========================================================================
-- 3 — Die beiden Funktionen ohne Gate-Secret
-- ===========================================================================

CREATE OR REPLACE FUNCTION public.list_datev_orphan_uploads(p_organization_id uuid)
 RETURNS SETOF text
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not private.is_internal_caller()
     and (not private.is_member(p_organization_id) or private.account_locked()) then
    raise exception 'list_datev_orphan_uploads: kein Zugriff auf diesen Mandanten' using errcode = '42501';
  end if;

  return query
    select o.name
      from storage.objects o
     where o.bucket_id = 'invoices'
       and o.name like p_organization_id::text || '/datev-exports/%'
       and private.is_orphan_datev_export(o.name, o.created_at)
     order by o.created_at
     limit 50;
end;
$function$;

CREATE OR REPLACE FUNCTION public.upsert_purchase_order(p_organization_id uuid, p_source text, p_external_id text, p_header jsonb, p_lines jsonb)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_id     uuid;
  v_head   public.purchase_orders;
  v_old    jsonb;
  v_new    jsonb;
  v_result text;
begin
  if not private.is_internal_caller()
     and (not private.is_member(p_organization_id) or private.account_locked()) then
    raise exception 'upsert_purchase_order: kein Zugriff auf diesen Mandanten' using errcode = '42501';
  end if;
  if p_source is null or p_source !~ '^[a-z][a-z0-9_]{0,31}$' then
    raise exception 'upsert_purchase_order: ungueltige Quelle' using errcode = '22023';
  end if;

  if p_lines is null or jsonb_typeof(p_lines) <> 'array' or jsonb_array_length(p_lines) = 0 then
    raise exception 'upsert_purchase_order: eine Bestellung braucht mindestens eine Position'
      using errcode = '22023';
  end if;
  if jsonb_array_length(p_lines) > 9999 then
    raise exception 'upsert_purchase_order: zu viele Positionen' using errcode = '22023';
  end if;

  v_head := jsonb_populate_record(null::public.purchase_orders, p_header);

  select id into v_id
    from public.purchase_orders
   where organization_id = p_organization_id
     and source = p_source
     and external_id = p_external_id
   for update;

  -- Vergleichsform: Kopf ohne Verwaltungsspalten, Positionen nach Nummer.
  v_new := jsonb_build_object(
    'head', jsonb_build_object(
      'order_number', v_head.order_number,
      'order_number_normalized', v_head.order_number_normalized,
      'order_date', v_head.order_date,
      'supplier_key', v_head.supplier_key,
      'supplier_name', v_head.supplier_name,
      'supplier_vat_id', v_head.supplier_vat_id),
    'lines', (
      select jsonb_agg(jsonb_build_object(
               'line_number', l.line_number, 'article_number', l.article_number,
               'description', l.description, 'quantity', l.quantity, 'unit_code', l.unit_code,
               'unit_price', l.unit_price, 'tax_rate', l.tax_rate) order by l.line_number)
        from jsonb_populate_recordset(null::public.purchase_order_lines, p_lines) l));

  if v_id is null then
    insert into public.purchase_orders
      (organization_id, source, external_id, order_number, order_number_normalized, order_date,
       supplier_key, supplier_name, supplier_vat_id)
    values
      (p_organization_id, p_source, p_external_id, v_head.order_number, v_head.order_number_normalized,
       v_head.order_date, v_head.supplier_key, v_head.supplier_name, v_head.supplier_vat_id)
    returning id into v_id;
    v_result := 'created';
  else
    select jsonb_build_object(
      'head', jsonb_build_object(
        'order_number', o.order_number,
        'order_number_normalized', o.order_number_normalized,
        'order_date', o.order_date,
        'supplier_key', o.supplier_key,
        'supplier_name', o.supplier_name,
        'supplier_vat_id', o.supplier_vat_id),
      'lines', (
        select jsonb_agg(jsonb_build_object(
                 'line_number', l.line_number, 'article_number', l.article_number,
                 'description', l.description, 'quantity', l.quantity, 'unit_code', l.unit_code,
                 'unit_price', l.unit_price, 'tax_rate', l.tax_rate) order by l.line_number)
          from public.purchase_order_lines l where l.purchase_order_id = o.id))
      into v_old
      from public.purchase_orders o
     where o.id = v_id;

    if v_old = v_new then
      return 'unchanged';
    end if;

    update public.purchase_orders
       set order_number            = v_head.order_number,
           order_number_normalized = v_head.order_number_normalized,
           order_date              = v_head.order_date,
           supplier_key            = v_head.supplier_key,
           supplier_name           = v_head.supplier_name,
           supplier_vat_id         = v_head.supplier_vat_id,
           synced_at               = now()
     where id = v_id;
    v_result := 'updated';
  end if;

  -- Positionen: nach Nummer aktualisieren, neue anlegen, entfallene loeschen.
  -- Eine entfallene Position, auf die eine Rechnung verweist, laesst der
  -- Fremdschluessel nicht gehen — die ganze Bestellung scheitert dann und
  -- wird im Importlauf gemeldet, statt halb geschrieben zu werden.
  delete from public.purchase_order_lines l
   where l.purchase_order_id = v_id
     and l.line_number not in (
       select (x ->> 'line_number')::int from jsonb_array_elements(p_lines) x);

  insert into public.purchase_order_lines
    (purchase_order_id, organization_id, line_number, article_number, description,
     quantity, unit_code, unit_price, tax_rate)
  select v_id, p_organization_id, l.line_number, l.article_number, l.description,
         l.quantity, l.unit_code, l.unit_price, l.tax_rate
    from jsonb_populate_recordset(null::public.purchase_order_lines, p_lines) l
  on conflict (purchase_order_id, line_number) do update
     set article_number = excluded.article_number,
         description    = excluded.description,
         quantity       = excluded.quantity,
         unit_code      = excluded.unit_code,
         unit_price     = excluded.unit_price,
         tax_rate       = excluded.tax_rate;

  perform private.refresh_purchase_order_status(v_id);
  return v_result;
end;
$function$;
