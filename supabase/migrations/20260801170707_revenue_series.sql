-- Spec 12 / guidelines 018: die Zeitachse zur bereits vorhandenen Summe.
--
-- `revenue_totals` (Spec 09) beantwortet "wie viel im Zeitraum". Diese Funktion
-- beantwortet "wie verteilt es sich" — mit **derselben** Grundmenge, damit die
-- Summe der Perioden exakt die Kennzahl darueber ergibt. Waere die Menge hier
-- anders formuliert, zeigten Chart und KPI-Zeile zwei Wahrheiten.
--
-- Drei Entscheidungen stecken darin:
--
--   * **Lueckenlos.** Die Perioden kommen aus `generate_series` und nicht aus
--     den Rechnungen. Ein Monat ohne Rechnung ist eine `0` und kein fehlender
--     Punkt — sonst zoege das Chart eine Linie ueber die Luecke hinweg und
--     behauptete Umsatz, wo keiner war.
--   * **Bucket als Argument, nicht als Ableitung.** Welche Koernung zu welcher
--     Zeitraumlaenge gehoert, entscheidet genau eine Funktion im TS-Code
--     (`lib/revenue/period.ts`). Haetten Client und Datenbank je eine eigene
--     Ableitung, waere ein Auseinanderlaufen nur eine Frage der Zeit. Ein
--     unbekannter Bucket wird deshalb abgewiesen und nicht still auf 'month'
--     gebogen — geraten wird hier nichts.
--   * **Bucket-Start als Label.** Bei 'week' liegt der Start auf dem Montag
--     (`date_trunc('week', ...)`, DIN 1355) und kann damit **vor** `p_from`
--     liegen. Das ist Absicht: Die Periode heisst nach ihrem Anfang, auch wenn
--     der Ausschnitt mittendrin beginnt. Gezaehlt werden trotzdem nur
--     Rechnungen innerhalb von `p_from`..`p_to`.
--
-- `security invoker` + `set search_path = ''` wie bei `revenue_totals`: Die RLS
-- auf `public.invoices` greift mit den Rechten des Aufrufers, der explizite
-- `p_org`-Filter kommt als zweite Schicht obendrauf.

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
  'guidelines 018: Umsatz je Periode (day/week/month) ueber alle Rechnungen mit status <> draft, aggregiert ueber issue_date. Lueckenlos via generate_series. Quelle fuer Dashboard-Mini-Chart und Umsatz-Ansicht (Spec 12).';

revoke execute on function public.revenue_series(uuid, date, date, text) from public, anon;
grant execute on function public.revenue_series(uuid, date, date, text) to authenticated;
