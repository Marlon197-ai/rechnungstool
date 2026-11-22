-- Security-Review Spec 23 (22.11.2026, docs/security/security-review-2026-11-22.md)
--
-- M1  Verwaltete Spalten waren beim INSERT frei setzbar: Der Unveraenderbarkeits-
--     Trigger lief nur bei UPDATE/DELETE. Ein Mitglied konnte per PostgREST ein
--     Angebot mit eigener PDF-Pruefsumme oder rueckdatiertem Versandzeitpunkt
--     anlegen. Jetzt: Beim Anlegen sind Status, Nummer, Zeitpunkte und PDF-Felder
--     auf Startwert festgelegt — fuer jeden Aufrufer, auch intern; setzen
--     duerfen sie nur die Uebergaenge. Dazu meldet issue_quote "versendet ohne
--     Nummer" als Fehler statt still NULL zu liefern.
-- N1  issue_quote schrieb Summen fest, die nicht zu den Positionen passen (die
--     Invoker-RPC update_quote_draft nimmt sie vom Client). Jetzt wird vor dem
--     Festschreiben geprueft: Netto = Summe der Positionsbetraege, Brutto =
--     Netto + Steuer. Die Steuerberechnung selbst bleibt im Code (Kernprinzip 2).
-- N3  Der Definer-Trigger der Uebernahme antwortete vor der RLS-Pruefung von
--     invoices und verriet so Existenz und Status fremder Angebote. Jetzt prueft
--     er die Mitgliedschaft zuerst und antwortet wie die RLS.
--
-- Funktionskoerper aus 20261120120000_spec23b_quote_status.sql; geaendert sind
-- nur die markierten Stellen. Rechte bleiben (create or replace behaelt die ACL).

-- ===========================================================================
-- M1 — Unveraenderbarkeit auch beim Anlegen
-- ===========================================================================
create or replace function private.enforce_quote_immutability()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_transition boolean;
begin
  -- Review M1: Beim Anlegen stehen die verwalteten Felder auf Startwert.
  if tg_op = 'INSERT' then
    if new.status is distinct from 'draft'
       or new.number is not null or new.numbered_at is not null
       or new.sent_at is not null or new.decided_at is not null
       or new.pdf_path is not null or new.pdf_sha256 is not null then
      raise exception 'Angebot: Status, Nummer, Zeitpunkte und PDF setzen nur die Uebergaenge'
        using errcode = '42501';
    end if;
    return new;
  end if;

  if tg_op = 'DELETE' then
    if old.status <> 'draft' then
      raise exception 'Angebot %: nur Entwuerfe duerfen geloescht werden', old.id
        using errcode = '42501';
    end if;
    if old.number is not null and not private.is_internal_caller() then
      raise exception 'Angebot %: ein nummeriertes Angebot ist nicht loeschbar', old.id
        using errcode = '42501';
    end if;
    return old;
  end if;

  v_transition := current_setting('quote.transition', true) is not distinct from new.id::text;

  if new.id is distinct from old.id
     or new.organization_id is distinct from old.organization_id
     or new.created_at is distinct from old.created_at then
    raise exception 'Angebot: id, organization_id und created_at sind nicht aenderbar'
      using errcode = '42501';
  end if;

  if (new.status, new.number, new.numbered_at, new.sent_at, new.decided_at,
      new.pdf_path, new.pdf_sha256)
     is distinct from
     (old.status, old.number, old.numbered_at, old.sent_at, old.decided_at,
      old.pdf_path, old.pdf_sha256)
     and not v_transition then
    raise exception 'Angebot: Status, Nummer und PDF setzen nur die Uebergaenge'
      using errcode = '42501';
  end if;

  if (old.number is not null and new.number is distinct from old.number)
     or (old.sent_at is not null and new.sent_at is distinct from old.sent_at)
     or (old.pdf_path is not null and new.pdf_path is distinct from old.pdf_path)
     or (old.pdf_sha256 is not null and new.pdf_sha256 is distinct from old.pdf_sha256) then
    raise exception 'Angebot: Nummer, Versandzeitpunkt und PDF sind unveraenderbar'
      using errcode = '42501';
  end if;

  if old.status <> 'draft'
     and (to_jsonb(new) - 'status' - 'number' - 'numbered_at' - 'sent_at'
                        - 'decided_at' - 'pdf_path' - 'pdf_sha256')
         is distinct from
         (to_jsonb(old) - 'status' - 'number' - 'numbered_at' - 'sent_at'
                        - 'decided_at' - 'pdf_path' - 'pdf_sha256') then
    raise exception 'Angebot %: nur Entwuerfe sind bearbeitbar', old.id
      using errcode = '42501';
  end if;

  return new;
end;
$$;

drop trigger trg_quotes_immutable on public.quotes;
create trigger trg_quotes_immutable
  before insert or update or delete on public.quotes
  for each row execute function private.enforce_quote_immutability();

-- ===========================================================================
-- M1 + N1 — issue_quote
-- ===========================================================================
create or replace function public.issue_quote(p_quote_id uuid)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_quote  public.quotes;
  v_number text;
  v_lines  numeric;
begin
  if auth.uid() is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;

  select * into v_quote from public.quotes where id = p_quote_id for update;

  if not found or not private.is_member(v_quote.organization_id) then
    raise exception 'Angebot nicht gefunden' using errcode = '42501';
  end if;

  if private.account_locked() then
    raise exception 'Das Konto ist zur Loeschung vorgemerkt — dieser Vorgang ist gesperrt'
      using errcode = '42501';
  end if;

  if v_quote.sent_at is not null then
    -- Review M1: versendet ohne Nummer darf es nicht geben — kein stilles NULL.
    if v_quote.number is null then
      raise exception 'Angebot %: versendet, aber ohne Nummer', v_quote.id
        using errcode = '55000';
    end if;
    return v_quote.number;
  end if;

  if v_quote.status <> 'draft' then
    raise exception 'Angebot %: nur ein Entwurf kann versendet werden', v_quote.id
      using errcode = '42501';
  end if;

  if not exists (select 1 from public.quote_items where quote_id = v_quote.id) then
    raise exception 'Angebot %: ohne Positionen nicht versendbar', v_quote.id
      using errcode = '22023';
  end if;

  -- Review N1: Eingefroren wird nur, was in sich stimmt.
  select coalesce(sum(line_net), 0) into v_lines
    from public.quote_items where quote_id = v_quote.id;
  if v_quote.total_net <> v_lines
     or v_quote.total_gross <> v_quote.total_net + v_quote.total_tax then
    raise exception 'Angebot %: Summen passen nicht zu den Positionen', v_quote.id
      using errcode = '22023';
  end if;

  perform set_config('quote.transition', v_quote.id::text, true);
  v_number := private.assign_quote_number(v_quote);
  update public.quotes
     set status   = 'sent',
         sent_at  = now(),
         pdf_path = organization_id::text || '/quotes/' || id::text || '/angebot.pdf'
   where id = v_quote.id;
  perform set_config('quote.transition', '', true);

  return v_number;
end;
$$;

-- ===========================================================================
-- N3 — Uebernahme: Mitgliedschaft zuerst
-- ===========================================================================
create or replace function private.link_quote_on_invoice_insert()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_quote  public.quotes;
  v_number text;
begin
  if new.quote_id is null then
    return new;
  end if;

  -- Review N3: Der Trigger laeuft vor der RLS-Pruefung von invoices. Ein
  -- Fremder bekommt deshalb hier schon dieselbe Antwort wie von der RLS —
  -- nichts ueber Existenz oder Status des Angebots, keine Sperre.
  if not private.is_internal_caller() and not private.is_member(new.organization_id) then
    raise exception 'new row violates row-level security policy for table "invoices"'
      using errcode = '42501';
  end if;

  select * into v_quote
    from public.quotes q
   where q.id = new.quote_id
     and q.organization_id = new.organization_id
   for update;

  if not found then
    raise exception 'Angebot nicht gefunden' using errcode = '23503';
  end if;

  if v_quote.status = 'invoiced' then
    raise exception 'Angebot % ist bereits in eine Rechnung uebernommen', v_quote.id
      using errcode = '23505';
  end if;

  if v_quote.status not in ('draft', 'sent', 'accepted') then
    raise exception 'Angebot %: aus einem abgelehnten Angebot entsteht keine Rechnung', v_quote.id
      using errcode = '42501';
  end if;

  perform set_config('quote.transition', v_quote.id::text, true);
  v_number := private.assign_quote_number(v_quote);
  update public.quotes set status = 'invoiced' where id = v_quote.id;
  perform set_config('quote.transition', '', true);

  new.notes := 'Bezug: Angebot ' || v_number || ' vom '
               || to_char(v_quote.issue_date, 'DD.MM.YYYY')
               || coalesce(E'\n\n' || nullif(btrim(new.notes), ''), '');
  return new;
end;
$$;
