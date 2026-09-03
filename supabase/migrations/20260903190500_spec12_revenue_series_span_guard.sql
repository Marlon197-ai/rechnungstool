-- Spec 12, Review 03.09.2026 (Befund S1): eine Obergrenze fuer die Zeitachse.
--
-- `revenue_series` erzeugt ihre Perioden per `generate_series` und hatte nach
-- oben keine Grenze. Mit `p_bucket = 'month'` und einem Zeitraum von
-- `0001-01-01` bis `9999-12-31` sind das 119.988 Zeilen — gemessen, nicht
-- geschaetzt; schon `5000-01-01`..`8000-12-31` liefert 36.012. Die Ansicht
-- rendert daraus serverseitig Tabellenzeilen und reicht sie an das Chart
-- weiter, bei eingeschaltetem Vergleich zweimal. Ein Link genuegte, um das bei
-- jedem angemeldeten Nutzer auszuloesen.
--
-- Die eigentliche Grenze zieht die Anwendung (`MAX_RANGE_DAYS`, zehn Jahre =
-- GoBD-Aufbewahrungsfrist). Dieser Riegel liegt darunter und ist bewusst
-- **weiter** gefasst: Er ist nicht die Anzeigepolitik, sondern der Backstop
-- fuer den Fall, dass ein Aufrufer sie umgeht — dieselbe Rolle, die der
-- explizite `p_org`-Filter neben der RLS spielt. Im Normalbetrieb feuert er
-- nie; feuert er doch, ist der Aufrufer der Fehler und nicht die Eingabe.
--
-- Bewusst als Spanne in Tagen und nicht als Periodenzahl je Bucket: Welche
-- Koernung zu welcher Zeitraumlaenge gehoert, entscheidet weiterhin genau eine
-- Funktion im TS-Code (`lib/revenue/period.ts`). Ein bucket-abhaengiges Limit
-- waere eine zweite, stille Ableitung derselben Politik in der Datenbank.

create or replace function public.revenue_series(
  p_org    uuid,
  p_from   date,
  p_to     date,
  p_bucket text
)
returns table (
  period_start  date,
  invoice_count bigint,
  net           numeric,
  tax           numeric,
  gross         numeric
)
language plpgsql
stable
security invoker
set search_path = ''
as $$
declare
  -- Elf Jahre. Eine Spanne darueber ist keine Auswertung mehr, sondern ein
  -- Aufrufer ohne Grenze.
  c_max_days constant integer := 4018;
  v_step  interval;
  v_start date;
begin
  v_step := case p_bucket
              when 'day'   then interval '1 day'
              when 'week'  then interval '1 week'
              when 'month' then interval '1 month'
            end;

  if v_step is null then
    raise exception 'unbekannter Bucket: %', p_bucket using errcode = '22023';
  end if;

  if p_to - p_from > c_max_days then
    raise exception 'Zeitraum zu lang: % Tage, hoechstens % erlaubt',
      p_to - p_from, c_max_days using errcode = '22023';
  end if;

  -- 'day' braucht kein `date_trunc` — und bekaeme mit einem sonst denselben
  -- Wert. Die Fallunterscheidung existiert nur fuer 'week'/'month', deren
  -- Periode vor `p_from` beginnen kann.
  v_start := case p_bucket
               when 'day' then p_from
               else date_trunc(p_bucket, p_from::timestamp)::date
             end;

  return query
  with periods as (
    select gs::date as bucket_start
    from generate_series(v_start::timestamp, p_to::timestamp, v_step) as gs
  ),
  invoiced as (
    select
      case p_bucket
        when 'day' then i.issue_date
        else date_trunc(p_bucket, i.issue_date::timestamp)::date
      end as bucket_start,
      i.total_net,
      i.total_tax,
      i.total_gross
    from public.invoices i
    where i.organization_id = p_org
      -- 018: nicht `= 'finalized'`. Beim Storno wechselt das Original auf
      -- `cancelled`, der Gegenbeleg bleibt `finalized` mit negativen Betraegen;
      -- ein Filter auf `finalized` naehme das Original heraus und minderte den
      -- Umsatz doppelt.
      and i.status <> 'draft'
      and i.issue_date >= p_from
      and i.issue_date <= p_to
  )
  select
    p.bucket_start,
    -- `total_net` ist NOT NULL, also zaehlt das genau die getroffenen Zeilen
    -- und nicht die leeren Perioden des Left Join.
    count(v.total_net)::bigint,
    coalesce(sum(v.total_net), 0)::numeric,
    coalesce(sum(v.total_tax), 0)::numeric,
    coalesce(sum(v.total_gross), 0)::numeric
  from periods p
  left join invoiced v on v.bucket_start = p.bucket_start
  group by p.bucket_start
  order by p.bucket_start;
end;
$$;

comment on function public.revenue_series(uuid, date, date, text) is
  'guidelines 018: Umsatz je Periode (day/week/month) ueber alle Rechnungen mit status <> draft, aggregiert ueber issue_date. Lueckenlos via generate_series, Spanne auf 4018 Tage begrenzt (Review 03.09.2026, S1). Quelle fuer Dashboard-Mini-Chart und Umsatz-Ansicht (Spec 12).';

revoke execute on function public.revenue_series(uuid, date, date, text) from public, anon;
grant execute on function public.revenue_series(uuid, date, date, text) to authenticated;
