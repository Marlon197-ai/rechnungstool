-- Security-Review Spec 24 (22.11.2026, docs/security/security-review-2026-11-22-spec24.md), Befund M1
--
-- Das Versandprotokoll ist nur einfuegbar und auch fuer den Owner nicht
-- loeschbar (GoBD). Ohne Grenze konnte ein Mitglied per PostgREST-Massen-Insert
-- tausende Zeilen je Anweisung schreiben (live: 5 000 in 1,1 s) und die
-- Datenbank der Kundeninstallation dauerhaft fuellen — eine Grenze nur in der
-- Route waere umgehbar.
--
-- 1  Grenze in der Datenbank: je Person hoechstens 30 Eintraege in 5 Minuten
--    (`54000` program_limit_exceeded). Gezaehlt je `created_by`, nie je
--    Mandant — ein Mandanten-Zaehler liesse einen Nutzer die Kollegen
--    aussperren (Befund S5, Spec-11-Review). Interne Aufrufer sind ausgenommen.
-- 2  Zweck `mail-draft` fuer `checkRateLimit` (Routen und `prepareMailto`),
--    damit der Storage-Download vor dem Protokoll gebremst wird.

create index if not exists document_dispatch_log_rate_idx
  on public.document_dispatch_log (created_by, created_at);

create or replace function private.guard_dispatch_log()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op <> 'INSERT' then
    raise exception 'Das Versandprotokoll ist unveraenderbar' using errcode = '42501';
  end if;

  if new.created_by is distinct from auth.uid() and not private.is_internal_caller() then
    raise exception 'Versandprotokoll: created_by ist die aufrufende Person' using errcode = '42501';
  end if;

  -- Review M1 (Spec 24): Obergrenze je Person. Zeilen frueherer Zeilen
  -- derselben Anweisung zaehlen mit — ein Massen-Insert scheitert damit an
  -- der 31. Zeile und rollt komplett zurueck.
  if not private.is_internal_caller()
     and (select count(*) from public.document_dispatch_log l
           where l.created_by = new.created_by
             and l.created_at > now() - interval '5 minutes') >= 30 then
    raise exception 'Versandprotokoll: zu viele Eintraege in kurzer Folge'
      using errcode = '54000';
  end if;

  if new.invoice_id is not null then
    if not exists (select 1 from public.invoices i
                    where i.id = new.invoice_id
                      and i.organization_id = new.organization_id
                      and i.status = 'finalized') then
      raise exception 'Versandprotokoll: nur festgeschriebene, nicht stornierte Rechnungen'
        using errcode = '42501';
    end if;
    if new.format = 'pdf' then
      raise exception 'Versandprotokoll: Rechnungen tragen zugferd oder xrechnung' using errcode = '22023';
    end if;
  else
    if not exists (select 1 from public.quotes q
                    where q.id = new.quote_id
                      and q.organization_id = new.organization_id
                      and q.pdf_sha256 is not null) then
      raise exception 'Versandprotokoll: nur Angebote mit abgelegtem PDF' using errcode = '42501';
    end if;
    if new.format is not null and new.format <> 'pdf' then
      raise exception 'Versandprotokoll: Angebote tragen nur pdf' using errcode = '22023';
    end if;
  end if;

  return new;
end;
$$;

insert into private.rate_limit_scopes (scope, max_tokens, window_seconds)
values ('mail-draft', 30, 300)
on conflict (scope) do update set max_tokens = excluded.max_tokens, window_seconds = excluded.window_seconds;
