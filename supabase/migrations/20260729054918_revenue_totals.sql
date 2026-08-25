-- Spec 09 / guidelines 018: **eine** Quelle fuer die Kennzahlen.
--
-- Die Rechnungsliste (09), das Dashboard und die Umsatz-Ansicht (12) zeigen
-- dieselbe Zahl — also darf es die Definition nur einmal geben. Sie steht hier
-- in SQL und nicht in der App, damit kein zweiter Aufrufer sie versehentlich
-- anders formuliert.
--
-- Die Definition selbst (018):
--   * Grundmenge ist `status <> 'draft'` — nicht `status = 'finalized'`.
--     Beim Storno wechselt das **Original** auf `cancelled`, waehrend der
--     **Gegenbeleg** eine eigene finalisierte Rechnung mit negativen Betraegen
--     ist. Ein Filter auf `finalized` naehme das Original heraus, behielte den
--     negativen Gegenbeleg und wuerde den Umsatz doppelt mindern.
--   * Aggregiert wird ueber `issue_date` (013). Ein Storno verrechnet sich
--     damit in der Periode seines eigenen Datums, nicht rueckwirkend beim
--     Original — vergangene Perioden bleiben stabil (GoBD, 004).
--   * `net` ist der Umsatz. `tax` wird getrennt ausgewiesen und nie
--     hinzuaddiert; `gross` gibt es fuer die Liste, deren Betragsspalte brutto
--     ist.
--
-- `security invoker`: Die RLS auf `public.invoices` greift mit den Rechten des
-- Aufrufers. Ein `security definer` waere hier genau der Fehler — die Funktion
-- wuerde die Mandantentrennung umgehen, statt sie zu benutzen. Der explizite
-- `p_org`-Filter kommt zusaetzlich obendrauf (Defense in Depth).

create or replace function public.revenue_totals(
  p_org      uuid,
  p_from     date,
  p_to       date,
  -- Optional, damit die Kennzahlen der Liste **denselben** aktiven Filter
  -- sehen wie die Tabelle darunter. Dashboard und Umsatz-Ansicht rufen ohne
  -- diese Argumente auf und bekommen die reine Perioden-Aggregation.
  p_statuses text[] default null,
  p_search   text   default null
)
returns table (
  invoice_count bigint,
  net           numeric,
  tax           numeric,
  gross         numeric
)
language sql
stable
security invoker
set search_path = ''
as $$
  with needle as (
    -- Die Wildcards von ILIKE werden neutralisiert: Eine Suche nach "%" soll
    -- das Zeichen finden und nicht jede Zeile.
    select case
             when coalesce(p_search, '') = '' then null
             else '%' || replace(replace(replace(p_search, '\', '\\'), '%', '\%'), '_', '\_') || '%'
           end as pattern
  )
  select
    count(*)::bigint,
    coalesce(sum(i.total_net), 0)::numeric,
    coalesce(sum(i.total_tax), 0)::numeric,
    coalesce(sum(i.total_gross), 0)::numeric
  from public.invoices i
  cross join needle n
  where i.organization_id = p_org
    and i.status <> 'draft'
    and i.issue_date >= p_from
    and i.issue_date <= p_to
    and (
      p_statuses is null
      -- Die vier Anzeigezustaende ergeben sich aus zwei Spalten, nicht aus
      -- `status` allein (Spec 08): ein Gegenbeleg ist `finalized` und trotzdem
      -- keine Rechnung. 'draft' ist als Chip zugelassen, trifft hier aber nie —
      -- Entwuerfe sind kein Umsatz (017/018).
      or ('finalized' = any(p_statuses) and i.status = 'finalized' and i.document_type <> 384)
      or ('storno'    = any(p_statuses) and i.document_type = 384)
      or ('cancelled' = any(p_statuses) and i.status = 'cancelled' and i.document_type <> 384)
    )
    and (
      n.pattern is null
      or i.number ilike n.pattern
      or i.buyer_name ilike n.pattern
    );
$$;

comment on function public.revenue_totals(uuid, date, date, text[], text) is
  'guidelines 018: Kennzahlen ueber alle Rechnungen mit status <> draft, aggregiert ueber issue_date. Gemeinsame Quelle fuer Rechnungsliste (09), Dashboard und Umsatz-Ansicht (12).';

revoke execute on function public.revenue_totals(uuid, date, date, text[], text) from public, anon;
grant execute on function public.revenue_totals(uuid, date, date, text[], text) to authenticated;
