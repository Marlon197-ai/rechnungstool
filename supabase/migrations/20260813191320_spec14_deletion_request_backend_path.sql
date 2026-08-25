-- Der Antrags-Trigger unterscheidet Sitzung und Backend sauber.
--
-- Erste Fassung: Der Trigger liess nur `pending -> cancelled` und
-- `pending -> executed` zu — fuer JEDEN Aufrufer. Damit war auch dem Backend
-- der Weg verstellt, an einem offenen Antrag ueberhaupt etwas zu aendern, etwa
-- die Faelligkeit fuer einen Testlauf oder eine Korrektur aus dem Runbook. Ein
-- `update ... set scheduled_for = ...` scheiterte mit "unzulaessiger
-- Statuswechsel pending -> pending".
--
-- Die Zusage, die zaehlt, ist eng: **eine Nutzersitzung** darf die Karenzfrist
-- nicht verkuerzen, den Vollzug nicht setzen und den Antrag nicht loeschen.
-- Fuer das Backend (Cron, Runbook — beides postgres) waere dieselbe Sperre
-- Theater: Wer die Tabelle besitzt, kann den Trigger abschalten. Der Trigger
-- prueft deshalb, was er wirklich schuetzen kann, und laesst das Backend
-- durch — sichtbar und begruendet statt scheinbar streng.
create or replace function private.enforce_deletion_request_integrity()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_session boolean := (select auth.uid()) is not null;
begin
  if tg_op = 'INSERT' then
    if v_session then
      -- Alles, was den Vollzug terminiert, kommt aus der Datenbank.
      new.requested_at  := now();
      new.scheduled_for := now() + private.deletion_grace();
      new.status        := 'pending';
      new.executed_at   := null;
      new.cancelled_at  := null;
    else
      new.requested_at  := coalesce(new.requested_at, now());
      new.scheduled_for := coalesce(new.scheduled_for, now() + private.deletion_grace());
    end if;
    return new;
  end if;

  if tg_op = 'UPDATE' then
    if not v_session then
      -- Backend: Zeitpunkte nachtragen, sonst nicht eingreifen.
      if new.status = 'executed'  and new.executed_at  is null then new.executed_at  := now(); end if;
      if new.status = 'cancelled' and new.cancelled_at is null then new.cancelled_at := now(); end if;
      return new;
    end if;

    -- Nutzersession: Widerruf, und sonst nichts. Der Vollzug ist von hier aus
    -- nicht erreichbar, die Terminspalten sind es ueber das Spaltenrecht
    -- ebenfalls nicht.
    if old.status = 'pending' and new.status = 'cancelled' then
      if (to_jsonb(new) - 'status' - 'cancelled_at')
         is distinct from
         (to_jsonb(old) - 'status' - 'cancelled_at') then
        raise exception 'DSGVO: beim Widerruf darf nur der Status wechseln'
          using errcode = '42501';
      end if;
      new.cancelled_at := now();
      return new;
    end if;

    raise exception 'DSGVO: unzulaessiger Statuswechsel % -> %', old.status, new.status
      using errcode = '42501';
  end if;

  -- DELETE: Der Antrag ist der Nachweis, dass und wann geloescht wurde. Aus
  -- einer Sitzung heraus ist er unloeschbar; dem Backend bleibt der Weg offen,
  -- damit Testbestand entfernbar bleibt.
  if v_session then
    raise exception 'DSGVO: Loeschantraege sind Nachweis und werden nicht geloescht'
      using errcode = '42501';
  end if;
  return old;
end;
$$;
