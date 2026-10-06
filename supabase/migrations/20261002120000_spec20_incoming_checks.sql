-- ============================================================================
-- 20 — Eingang: Pflichtangaben-, Rechen- und Duplikatpruefung (DB-Anteil)
-- ============================================================================
-- Die Pruefungen selbst sind reine TypeScript-Funktionen
-- (`src/lib/incoming/checks/`). Was hier steht, ist das, was **nur** die
-- Datenbank zusichern kann, weil PostgREST mit gueltigem JWT direkt erreichbar
-- ist (guidelines 023):
--
--   1  Das Modell bekommt, was die Rechenprobe braucht: Empfaenger,
--      Nachlaesse/Zuschlaege (BG-20/21/27/28), Basismenge (BT-149),
--      Vorauszahlung und Rundung (BT-113/114).
--   2  Der fachliche Duplikatriegel: Unique-Partial-Index auf
--      (organization_id, supplier_key, external_number_normalized).
--   3  Befunde werden **nur** ueber `apply_incoming_checks` ersetzt — mit
--      Gate-Secret wie `finalize_invoice` (Spec 07, S1). Ohne diesen Riegel
--      koennte jedes Mitglied seine Fehlerbefunde loeschen und freigeben.
--   4  `checked`/`needs_review` erreicht ein Beleg **nur** ueber diesen Lauf,
--      und jede spaetere Aenderung am Beleg macht das Ergebnis ungueltig
--      (`checks_stale`). Sonst liesse sich nach der Pruefung umschreiben und
--      dann freigeben.
--   5  Der Freigabe-Guard: kein `approved` bei offenem `error`, gesetztem
--      `duplicate_of_id`, nicht quittierter `warning` oder veraltetem Lauf.
--   6  Ein freigegebener Beleg ist eingefroren (Kopf, Positionen, Befunde).
--   7  Ablehnung mit Grund aus fester Liste; wird ein Erstbeleg abgelehnt,
--      bekommen seine Duplikate einen Hinweis, ruecken aber nicht nach.
--
-- Entscheidungen dieses Pakets (Nutzerentscheidung 02.10.2026, guidelines 029):
--   - Der direkte Uebergang `checked -> approved` kommt dazu. `needs_review`
--     heisst damit „es gibt etwas zu klaeren", nicht „wartet".
--   - `needs_review -> checked` kommt dazu: Nach einer Korrektur laeuft die
--     Pruefung erneut, und ein sauberer Beleg muss dorthin zurueck koennen.
--   - `extracted -> needs_review` kommt dazu: Der erste Lauf kann sofort Befunde
--     haben; ein Umweg ueber `checked` waere ein Zustand, der nie stimmte.
--
-- Das Gate-Secret steht NICHT in dieser Datei. Gesetzt wird es wie das der
-- Finalisierung (siehe Kopf von `spec07_finalize_gate_token_and_fingerprint`):
--
--   insert into private.gate_secrets (name, secret) values ('incoming_checks', '…')
--     on conflict (name) do update set secret = excluded.secret, updated_at = now();

-- ============================================================================
-- 1 — Vokabular
-- ============================================================================

-- Feste Liste statt Freitext: Die Begruendung wird ausgewertet (Spec 22, DATEV
-- uebergibt abgelehnte Belege nicht) und darf deshalb nicht in Schreibweisen
-- zerfallen. Der Freitext daneben ist die Erlaeuterung, nicht der Grund.
create type public.incoming_rejection_reason as enum (
  'duplicate',               -- derselbe Beleg ist schon erfasst
  'not_addressed_to_us',     -- an eine andere Firma gerichtet
  'incorrect_content',       -- Betraege, Positionen oder Angaben falsch
  'missing_mandatory_data',  -- Pflichtangaben fehlen, Korrektur angefordert
  'not_ordered',             -- Leistung nicht bestellt oder nicht erhalten
  'other'                    -- nur mit Erlaeuterung
);

-- ============================================================================
-- 2 — Neue Spalten
-- ============================================================================

alter table public.incoming_invoices
  -- BG-7 Rechnungsempfaenger. Geprueft, nicht uebernommen (Spec 20).
  add column buyer_name          text check (char_length(buyer_name) <= 200),
  add column buyer_address_line1 text check (char_length(buyer_address_line1) <= 200),
  add column buyer_address_line2 text check (char_length(buyer_address_line2) <= 200),
  add column buyer_postal_code   text check (char_length(buyer_postal_code) <= 20),
  add column buyer_city          text check (char_length(buyer_city) <= 100),
  add column buyer_country_code  char(2) check (buyer_country_code ~ '^[A-Z]{2}$'),
  add column buyer_vat_id        text check (char_length(buyer_vat_id) <= 30),

  -- BG-22, wie geliefert. Niemals Rechenergebnis dieser App.
  add column document_allowance_total numeric(14,2),  -- BT-107
  add column document_charge_total    numeric(14,2),  -- BT-108
  add column document_prepaid_amount  numeric(14,2),  -- BT-113
  add column document_rounding_amount numeric(14,2),  -- BT-114
  -- BG-20/BG-21 als jsonb wie `tax_breakdown`; Struktur validiert in
  -- `incomingDocumentAllowanceChargeSchema`.
  add column document_allowance_charges jsonb
    check (document_allowance_charges is null or jsonb_typeof(document_allowance_charges) = 'array'),

  -- Fachliches Duplikat: Verweis auf den Erstbeleg. Ueber den zusammengesetzten
  -- Fremdschluessel zwingend im selben Mandanten (Muster `cancels_invoice_id`,
  -- Spec 08, B1). `restrict`: Ein Erstbeleg, auf den Duplikate zeigen, wird
  -- nicht still entfernt — sonst stuende das Duplikat ohne Bezug da.
  add column duplicate_of_id uuid,

  -- Ist das letzte Pruefergebnis noch gueltig? `true`, bis `apply_incoming_checks`
  -- gelaufen ist, und wieder `true` nach jeder Aenderung am Beleg.
  add column checks_stale boolean not null default true,
  add column checked_at   timestamptz,

  add column rejection_reason public.incoming_rejection_reason,
  add column rejection_note   text check (char_length(rejection_note) <= 1000),
  add column rejected_at      timestamptz,
  -- Wer abgelehnt hat. Ohne Fremdschluessel: `auth.users` wird bei der
  -- Kontoloeschung anonymisiert, nicht geloescht (Spec 14) — die Kennung
  -- bleibt gueltig und zeigt dann auf einen anonymisierten Nutzer.
  add column rejected_by      uuid,

  add constraint incoming_invoices_duplicate_of_fk
    foreign key (duplicate_of_id, organization_id)
    references public.incoming_invoices (id, organization_id) on delete restrict,
  add constraint incoming_invoices_duplicate_not_self
    check (duplicate_of_id is distinct from id),
  -- Ein abgelehnter Beleg traegt seinen Grund, und nur er.
  add constraint incoming_invoices_rejection_matches_status
    check ((status = 'rejected') = (rejection_reason is not null and rejected_at is not null)),
  add constraint incoming_invoices_rejection_other_explained
    check (rejection_reason is distinct from 'other'
           or char_length(btrim(coalesce(rejection_note, ''))) > 0);

alter table public.incoming_invoice_lines
  -- BT-149. Positiv, sonst ist der Preis je Basismenge nicht definiert.
  add column price_base_quantity numeric(14,4) check (price_base_quantity is null or price_base_quantity > 0),
  add column allowance_total numeric(14,2),  -- Σ BT-136 (BG-27)
  add column charge_total    numeric(14,2);  -- Σ BT-141 (BG-28)

alter table public.incoming_invoice_findings
  -- Pfad ins Modell (`lines.2.lineNet`). Wie `code` ein Bezeichner: Er kann
  -- keinen Betrag und keinen Namen transportieren.
  add column field_path text check (field_path ~ '^[a-zA-Z][a-zA-Z0-9.]{0,127}$'),
  -- Rechtsgrundlage bzw. Norm. Strukturiert statt Freitext, damit auch hier
  -- kein Dokumentinhalt landen kann: ein Paragraf aus UStG/UStDV oder eine
  -- EN-16931-Regel.
  add column legal_basis text check (
    legal_basis ~ '^§ [0-9]+[a-z]? (Abs\. [0-9]+ )?(Satz [0-9]+ )?(Nr\. [0-9]+ )?(UStG|UStDV)$'
    or legal_basis ~ '^EN 16931 [A-Z0-9 ./()-]{1,80}$'
  ),
  add column acknowledged_at timestamptz,
  -- Ohne Fremdschluessel, aus demselben Grund wie `rejected_by`.
  add column acknowledged_by uuid,
  -- Quittieren laesst sich nur eine Warnung. Ein Fehler wird behoben oder der
  -- Beleg abgelehnt; ein Hinweis braucht keine Quittung.
  add constraint incoming_findings_ack_only_warning
    check (acknowledged_at is null or severity = 'warning'),
  add constraint incoming_findings_ack_complete
    check ((acknowledged_at is null) = (acknowledged_by is null));

-- Ein Befund je (Art, Code, Feld, Bezug). Grundlage des idempotenten Ersetzens:
-- Ein unveraenderter Befund bleibt dieselbe Zeile und behaelt seine Quittung.
create unique index incoming_invoice_findings_key_uq
  on public.incoming_invoice_findings (
    incoming_invoice_id,
    finding_type,
    code,
    coalesce(field_path, ''),
    coalesce(related_incoming_invoice_id, '00000000-0000-0000-0000-000000000000'::uuid)
  );

-- ============================================================================
-- 3 — Der fachliche Duplikatriegel
-- ============================================================================
-- Den Platz haelt ein Beleg, sobald er geprueft ist, solange er weder
-- abgelehnt noch selbst Duplikat ist. Belege in `received`/`extracted` halten
-- ihn noch nicht — sonst schluege schon das Einlesen (18/19) des zweiten
-- Exemplars fehl, und es gaebe keinen Beleg, an dem der Befund haengen koennte.
--
-- Dieselbe Bedingung steht in `BUSINESS_KEY_HOLDING_STATUSES`
-- (`src/lib/incoming/checks/duplicates.ts`).
create unique index incoming_invoices_business_key_uq
  on public.incoming_invoices (organization_id, supplier_key, external_number_normalized)
  where status in ('checked', 'needs_review', 'approved', 'exported')
    and duplicate_of_id is null
    and supplier_key is not null
    and external_number_normalized is not null
    and external_number_normalized <> '';

create index incoming_invoices_duplicate_of_idx
  on public.incoming_invoices (duplicate_of_id)
  where duplicate_of_id is not null;

-- ============================================================================
-- 4 — Statusmaschine, Freigabe-Guard, Einfrieren
-- ============================================================================
-- Reihenfolge wie in Spec 17 und aus demselben Grund (Spec 10, S5): Identitaet
-- und Unveraenderbarkeit stehen VOR dem Kurzschluss auf gleichen Status.

create or replace function private.guard_incoming_invoice()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  -- Laeuft gerade `apply_incoming_checks` fuer genau diesen Beleg? Die Marke
  -- ist transaktionslokal und wird nur dort gesetzt. PostgREST bietet keinen
  -- Weg, sie von aussen zu setzen: eine Anfrage ist eine Transaktion, und
  -- `set_config` ist kein freigegebener Endpunkt.
  v_applying boolean;
  -- Spalten, die nicht zum Beleginhalt gehoeren: der Zustand und seine
  -- Protokollfelder. Alles andere ist Inhalt — auch eine kuenftige Spalte,
  -- ohne dass jemand daran denken muss (Muster `invoice_fingerprint`, Spec 07).
  v_meta constant text[] := array[
    'status', 'checks_stale', 'checked_at', 'exported_at',
    'rejection_reason', 'rejection_note', 'rejected_at', 'rejected_by'
  ];
  v_changed boolean;
begin
  if tg_op = 'DELETE' then
    if old.status = 'exported' then
      raise exception 'GoBD: exportierte Eingangsrechnung % darf nicht geloescht werden', old.id
        using errcode = '42501';
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    -- Ein Beleg beginnt am Anfang der Kette. Ohne diese Zeile liesse sich eine
    -- Zeile direkt mit `status = 'approved'` anlegen — an jedem Guard vorbei.
    if new.status not in ('received', 'extracted') then
      raise exception 'Eingangsrechnung: ein neuer Beleg beginnt bei received oder extracted, nicht bei %', new.status
        using errcode = '42501';
    end if;
    new.checks_stale := true;
    new.checked_at := null;
    return new;
  end if;

  if old.organization_id <> new.organization_id then
    raise exception 'Eingangsrechnung: organization_id ist unveraenderbar'
      using errcode = '42501';
  end if;

  if old.status = 'exported' then
    raise exception 'GoBD: exportierte Eingangsrechnung % ist unveraenderbar', old.id
      using errcode = '42501';
  end if;

  v_applying := current_setting('incoming.applying_checks', true) is not distinct from new.id::text;
  v_changed := (to_jsonb(new) - v_meta) is distinct from (to_jsonb(old) - v_meta);

  -- Freigegeben heisst: so, wie er geprueft und quittiert wurde. Erlaubt
  -- bleiben nur Zustandswechsel (exportieren, ablehnen).
  if old.status = 'approved' and v_changed then
    raise exception 'Eingangsrechnung % ist freigegeben und nicht mehr aenderbar', old.id
      using errcode = '42501';
  end if;

  -- Der Grund einer Ablehnung ist Teil der Aufzeichnung.
  if old.status = 'rejected' and (
       new.rejection_reason is distinct from old.rejection_reason or
       new.rejection_note   is distinct from old.rejection_note or
       new.rejected_at      is distinct from old.rejected_at or
       new.rejected_by      is distinct from old.rejected_by
     ) then
    raise exception 'Eingangsrechnung: die Ablehnung ist unveraenderbar'
      using errcode = '42501';
  end if;

  -- Das Pruefergebnis setzt nur der Prueflauf. Jeder andere darf es nur
  -- entwerten — eine Aenderung am Inhalt tut das von selbst.
  if not v_applying then
    new.checks_stale := old.checks_stale or new.checks_stale or v_changed;
    new.checked_at := old.checked_at;
  end if;

  if old.status = new.status then
    return new;
  end if;

  if new.status = 'rejected' then
    if old.status = 'rejected' then
      return new;
    end if;
    new.rejected_at := now();
    new.rejected_by := auth.uid();
    return new;
  end if;

  if (old.status, new.status) not in (
    ('received',     'extracted'),
    ('extracted',    'checked'),
    ('extracted',    'needs_review'),
    ('checked',      'needs_review'),
    ('needs_review', 'checked'),
    ('checked',      'approved'),
    ('needs_review', 'approved'),
    ('approved',     'exported')
  ) then
    raise exception 'Eingangsrechnung: unzulaessiger Statusuebergang % -> %', old.status, new.status
      using errcode = '42501';
  end if;

  if new.status in ('checked', 'needs_review') and not v_applying then
    raise exception 'Eingangsrechnung: % setzt nur der Prueflauf (apply_incoming_checks)', new.status
      using errcode = '42501';
  end if;

  if new.status = 'approved' then
    if new.checks_stale then
      raise exception 'Freigabe abgewiesen: der Beleg wurde nach der letzten Pruefung geaendert'
        using errcode = '42501';
    end if;

    if new.duplicate_of_id is not null then
      raise exception 'Freigabe abgewiesen: der Beleg ist ein Duplikat'
        using errcode = '42501';
    end if;

    if exists (
      select 1 from public.incoming_invoice_findings f
       where f.incoming_invoice_id = new.id and f.severity = 'error'
    ) then
      raise exception 'Freigabe abgewiesen: es gibt offene Fehlerbefunde'
        using errcode = '42501';
    end if;

    if exists (
      select 1 from public.incoming_invoice_findings f
       where f.incoming_invoice_id = new.id
         and f.severity = 'warning'
         and f.acknowledged_at is null
    ) then
      raise exception 'Freigabe abgewiesen: es gibt nicht quittierte Warnungen'
        using errcode = '42501';
    end if;
  end if;

  return new;
end;
$$;

drop trigger if exists incoming_invoices_guard on public.incoming_invoices;
create trigger incoming_invoices_guard
  before insert or update or delete on public.incoming_invoices
  for each row execute function private.guard_incoming_invoice();

-- --- Positionen -------------------------------------------------------------
-- Eine Aenderung an einer Position ist eine Aenderung am Beleg: Sie entwertet
-- das Pruefergebnis. Ab `approved` ist sie ausgeschlossen.
create or replace function private.guard_incoming_line()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_invoice_id uuid := coalesce(new.incoming_invoice_id, old.incoming_invoice_id);
  v_status public.incoming_invoice_status;
begin
  if tg_op = 'UPDATE' and old.organization_id <> new.organization_id then
    raise exception 'Eingangsrechnung: organization_id ist unveraenderbar'
      using errcode = '42501';
  end if;

  select i.status into v_status from public.incoming_invoices i where i.id = v_invoice_id;

  -- NULL: Der Beleg faellt gerade im Cascade weg — das Loeschen hat der
  -- Kopf-Trigger bereits zugelassen.
  if v_status is null then
    return coalesce(new, old);
  end if;

  if v_status = 'exported' then
    raise exception 'GoBD: Positionen und Befunde einer exportierten Eingangsrechnung sind unveraenderbar'
      using errcode = '42501';
  end if;

  if v_status = 'approved' then
    raise exception 'Positionen einer freigegebenen Eingangsrechnung sind nicht mehr aenderbar'
      using errcode = '42501';
  end if;

  update public.incoming_invoices
     set checks_stale = true
   where id = v_invoice_id and not checks_stale;

  return coalesce(new, old);
end;
$$;

-- --- Befunde ----------------------------------------------------------------
-- Ein Nutzer darf einen Befund **anlegen** (Spec 18 schreibt `validation`
-- unter seinem JWT) und eine Warnung **quittieren**. Loeschen und Umschreiben
-- sind dem Prueflauf vorbehalten — das Loeschrecht ist `authenticated` unten
-- entzogen, und hier wird jede Aenderung ausser der Quittung abgewiesen.
create or replace function private.guard_incoming_finding()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_invoice_id uuid := coalesce(new.incoming_invoice_id, old.incoming_invoice_id);
  v_status public.incoming_invoice_status;
begin
  if tg_op = 'UPDATE' and old.organization_id <> new.organization_id then
    raise exception 'Eingangsrechnung: organization_id ist unveraenderbar'
      using errcode = '42501';
  end if;

  select i.status into v_status from public.incoming_invoices i where i.id = v_invoice_id;

  if v_status is null then
    return coalesce(new, old);
  end if;

  if v_status = 'exported' then
    raise exception 'GoBD: Positionen und Befunde einer exportierten Eingangsrechnung sind unveraenderbar'
      using errcode = '42501';
  end if;

  if v_status = 'approved' then
    raise exception 'Befunde einer freigegebenen Eingangsrechnung sind nicht mehr aenderbar'
      using errcode = '42501';
  end if;

  if tg_op = 'INSERT' then
    -- Kein vorab quittierter Befund: Die Quittung ist eine Handlung, kein Feld.
    new.acknowledged_at := null;
    new.acknowledged_by := null;
    return new;
  end if;

  if tg_op = 'DELETE' then
    return old;
  end if;

  -- UPDATE: ausschliesslich die Quittung, einmalig, durch einen Menschen.
  if (to_jsonb(new) - array['acknowledged_at', 'acknowledged_by'])
       is distinct from (to_jsonb(old) - array['acknowledged_at', 'acknowledged_by']) then
    raise exception 'Ein Befund ist unveraenderbar — nur eine Warnung kann quittiert werden'
      using errcode = '42501';
  end if;

  if old.acknowledged_at is not null then
    raise exception 'Der Befund ist bereits quittiert'
      using errcode = '42501';
  end if;

  if new.acknowledged_at is null then
    return new;
  end if;

  if auth.uid() is null then
    raise exception 'Quittieren kann nur ein angemeldeter Nutzer'
      using errcode = '42501';
  end if;

  -- Wer und wann bestimmt die Datenbank, nicht der Aufrufer.
  new.acknowledged_by := auth.uid();
  new.acknowledged_at := now();
  return new;
end;
$$;

drop trigger if exists incoming_invoice_lines_guard on public.incoming_invoice_lines;
create trigger incoming_invoice_lines_guard
  before insert or update or delete on public.incoming_invoice_lines
  for each row execute function private.guard_incoming_line();

drop trigger if exists incoming_invoice_findings_guard on public.incoming_invoice_findings;
create trigger incoming_invoice_findings_guard
  before insert or update or delete on public.incoming_invoice_findings
  for each row execute function private.guard_incoming_finding();

-- Die gemeinsame Fassung aus Spec 17 hat keine Aufrufer mehr.
drop function private.guard_incoming_child();

-- --- Erstbeleg abgelehnt -----------------------------------------------------
-- Spec 20: Das Duplikat bleibt `needs_review` mit Hinweis, statt automatisch
-- nachzuruecken. Nachruecken waere eine Entscheidung ueber einen Beleg, den in
-- diesem Moment niemand angesehen hat; der naechste Prueflauf (Korrektur oder
-- „erneut pruefen") stellt ihn regulaer frei, weil der abgelehnte Erstbeleg
-- den Index-Platz nicht mehr haelt.
create or replace function private.flag_duplicates_of_rejected()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.incoming_invoice_findings
    (incoming_invoice_id, organization_id, finding_type, severity, code, related_incoming_invoice_id)
  select d.id, d.organization_id, 'duplicate', 'info', 'duplicate_original_rejected', new.id
    from public.incoming_invoices d
   where d.duplicate_of_id = new.id
     and d.status not in ('rejected', 'approved', 'exported')
  on conflict do nothing;

  return null;
end;
$$;

create trigger incoming_invoices_flag_duplicates_of_rejected
  after update of status on public.incoming_invoices
  for each row
  when (new.status = 'rejected' and old.status is distinct from 'rejected')
  execute function private.flag_duplicates_of_rejected();

-- ============================================================================
-- 5 — Der Prueflauf
-- ============================================================================
-- Ersetzt die Befunde der eigenen Arten idempotent, setzt den Status und faengt
-- den Wettlauf um den fachlichen Schluessel ab.
--
-- SECURITY DEFINER, weil das Gate-Secret nur so lesbar ist und weil Befunde
-- geloescht werden muessen, was `authenticated` nicht darf. Die
-- Mandantengrenze prueft die Funktion deshalb selbst.

create or replace function public.apply_incoming_checks(
  p_invoice_id      uuid,
  p_findings        jsonb,
  p_duplicate_of_id uuid,
  p_gate_token      text
)
returns public.incoming_invoice_status
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_invoice public.incoming_invoices;
  v_target  public.incoming_invoice_status;
  v_holder  uuid;
  v_constraint text;
begin
  perform private.assert_gate_token('incoming_checks', p_gate_token);

  select * into v_invoice
    from public.incoming_invoices
   where id = p_invoice_id
   for update;

  -- Unbekannt und fremd sind dieselbe Antwort: Die Funktion verraet nicht,
  -- welche Belege es in anderen Mandanten gibt. `auth.uid()` ist NULL fuer den
  -- Worker (service_role, Spec 19) — der hat keinen Mandanten, sondern einen Job.
  if v_invoice.id is null
     or (auth.uid() is not null and not private.is_member(v_invoice.organization_id)) then
    raise exception 'apply_incoming_checks: Beleg nicht gefunden'
      using errcode = '42501';
  end if;

  if v_invoice.status not in ('extracted', 'checked', 'needs_review') then
    raise exception 'apply_incoming_checks: ein Beleg im Status % wird nicht geprueft', v_invoice.status
      using errcode = '42501';
  end if;

  if p_findings is null or jsonb_typeof(p_findings) <> 'array' then
    raise exception 'apply_incoming_checks: p_findings muss ein Array sein'
      using errcode = '22023';
  end if;

  if jsonb_array_length(p_findings) > 2000 then
    raise exception 'apply_incoming_checks: zu viele Befunde'
      using errcode = '22023';
  end if;

  -- Nur die eigenen Arten. `validation` (18) und `po_mismatch` (21) gehoeren
  -- anderen Stufen; ueber diesen Weg darf weder einer entstehen noch einer
  -- verschwinden.
  if exists (
    select 1 from jsonb_to_recordset(p_findings) as f(type text)
     where f.type is null or f.type not in ('duplicate', 'missing_field', 'calc_mismatch')
  ) then
    raise exception 'apply_incoming_checks: unzulaessige Befundart'
      using errcode = '22023';
  end if;

  -- --- Befunde ersetzen ----------------------------------------------------
  -- Entfernt wird, was nicht mehr zutrifft; was unveraendert zutrifft, bleibt
  -- dieselbe Zeile — samt Quittung. Ein zweiter Lauf ohne Aenderung am Beleg
  -- aendert damit nichts.
  delete from public.incoming_invoice_findings x
   where x.incoming_invoice_id = p_invoice_id
     and x.finding_type in ('duplicate', 'missing_field', 'calc_mismatch')
     and not exists (
       select 1
         from jsonb_to_recordset(p_findings) as f(
                type text, severity text, code text,
                "fieldPath" text, "legalBasis" text, "relatedInvoiceId" uuid)
        where f.type = x.finding_type::text
          and f.severity = x.severity::text
          and f.code = x.code
          and f."fieldPath" is not distinct from x.field_path
          and f."legalBasis" is not distinct from x.legal_basis
          and f."relatedInvoiceId" is not distinct from x.related_incoming_invoice_id
     );

  insert into public.incoming_invoice_findings
    (incoming_invoice_id, organization_id, finding_type, severity, code,
     field_path, legal_basis, related_incoming_invoice_id)
  select p_invoice_id, v_invoice.organization_id,
         f.type::public.incoming_finding_type,
         f.severity::public.incoming_finding_severity,
         f.code, f."fieldPath", f."legalBasis", f."relatedInvoiceId"
    from jsonb_to_recordset(p_findings) as f(
           type text, severity text, code text,
           "fieldPath" text, "legalBasis" text, "relatedInvoiceId" uuid)
  on conflict do nothing;

  -- --- Status ableiten ------------------------------------------------------
  -- Aus **allen** Befunden, auch denen anderer Stufen: Ein KoSIT-Fehler (18)
  -- ist genauso ein Grund hinzusehen wie ein Rechenfehler.
  v_target := case
    when p_duplicate_of_id is not null
      or exists (
           select 1 from public.incoming_invoice_findings f
            where f.incoming_invoice_id = p_invoice_id
              and (f.severity = 'error'
                   or (f.finding_type = 'duplicate' and f.severity = 'warning'))
         )
    then 'needs_review'::public.incoming_invoice_status
    else 'checked'::public.incoming_invoice_status
  end;

  perform set_config('incoming.applying_checks', p_invoice_id::text, true);

  begin
    update public.incoming_invoices
       set status          = v_target,
           duplicate_of_id = p_duplicate_of_id,
           checks_stale    = false,
           checked_at      = now()
     where id = p_invoice_id;
  exception when unique_violation then
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint is distinct from 'incoming_invoices_business_key_uq' then
      raise;
    end if;

    -- Verlorener Wettlauf: Ein anderer Lauf hat denselben Beleg zwischen
    -- Abfrage der Kandidaten und diesem Update zum Original gemacht. Kein 500,
    -- sondern das Ergebnis, das der Lauf mit aktuellen Kandidaten gehabt haette.
    select i.id into v_holder
      from public.incoming_invoices i
     where i.organization_id = v_invoice.organization_id
       and i.supplier_key = v_invoice.supplier_key
       and i.external_number_normalized = v_invoice.external_number_normalized
       and i.status in ('checked', 'needs_review', 'approved', 'exported')
       and i.duplicate_of_id is null
       and i.id <> p_invoice_id;

    insert into public.incoming_invoice_findings
      (incoming_invoice_id, organization_id, finding_type, severity, code,
       field_path, related_incoming_invoice_id)
    values
      (p_invoice_id, v_invoice.organization_id, 'duplicate', 'error',
       'duplicate_external_number', 'externalNumber', v_holder)
    on conflict do nothing;

    v_target := 'needs_review';

    update public.incoming_invoices
       set status          = v_target,
           duplicate_of_id = v_holder,
           checks_stale    = false,
           checked_at      = now()
     where id = p_invoice_id;
  end;

  perform set_config('incoming.applying_checks', '', true);

  return v_target;
end;
$$;

comment on function public.apply_incoming_checks(uuid, jsonb, uuid, text) is
  'Spec 20: ersetzt die Befunde der Pruefstufe idempotent und setzt checked/needs_review. Nur mit Gate-Secret (incoming_checks) aufrufbar.';

revoke execute on function public.apply_incoming_checks(uuid, jsonb, uuid, text) from public, anon;
grant  execute on function public.apply_incoming_checks(uuid, jsonb, uuid, text) to authenticated, service_role;

-- ============================================================================
-- 6 — Grants
-- ============================================================================
-- Befunde loescht nur der Prueflauf. Ein `delete` waere sonst der kuerzeste
-- Weg an jedem Freigabe-Guard vorbei: Fehler weg, freigeben.
revoke delete on public.incoming_invoice_findings from authenticated;

-- ============================================================================
-- 7 — PII-Inventar (Spec 14, guidelines 020/028)
-- ============================================================================
-- Menschliche Fassung: `references/pii-inventar.md`.

insert into private.pii_inventory (table_schema, table_name, column_name, classification, basis) values
('public','incoming_invoices','buyer_name','aufbewahren','Name des Leistungsempfaengers auf dem Beleg, § 14 Abs. 4 Nr. 1 UStG; bei Einzelunternehmern der Klarname.'),
('public','incoming_invoices','buyer_address_line1','aufbewahren','Anschrift des Leistungsempfaengers, § 14 Abs. 4 Nr. 1 UStG.'),
('public','incoming_invoices','buyer_address_line2','aufbewahren','Anschrift des Leistungsempfaengers, § 14 Abs. 4 Nr. 1 UStG.'),
('public','incoming_invoices','buyer_postal_code','aufbewahren','Anschrift des Leistungsempfaengers, § 14 Abs. 4 Nr. 1 UStG.'),
('public','incoming_invoices','buyer_city','aufbewahren','Anschrift des Leistungsempfaengers, § 14 Abs. 4 Nr. 1 UStG.'),
('public','incoming_invoices','buyer_country_code','aufbewahren','Bestandteil der Anschrift auf dem aufbewahrten Beleg.'),
('public','incoming_invoices','buyer_vat_id','aufbewahren','USt-IdNr. des Leistungsempfaengers (BT-48), Bestandteil des Belegs.'),
('public','incoming_invoices','document_allowance_total','aufbewahren','Ausgewiesener Betrag (BT-107), Bestandteil des Belegs.'),
('public','incoming_invoices','document_charge_total','aufbewahren','Ausgewiesener Betrag (BT-108), Bestandteil des Belegs.'),
('public','incoming_invoices','document_prepaid_amount','aufbewahren','Ausgewiesener Betrag (BT-113), Bestandteil des Belegs.'),
('public','incoming_invoices','document_rounding_amount','aufbewahren','Ausgewiesener Betrag (BT-114), Bestandteil des Belegs.'),
('public','incoming_invoices','document_allowance_charges','aufbewahren','Nachlaesse und Zuschlaege auf Belegebene (BG-20/21), § 14 Abs. 4 Nr. 7 UStG.'),
('public','incoming_invoices','duplicate_of_id','aufbewahren','Verkettung zweier Belege (Duplikat), GoBD-Nachvollziehbarkeit.'),
('public','incoming_invoices','checks_stale','keine pii','Steuerwert: ob das Pruefergebnis noch gilt.'),
('public','incoming_invoices','checked_at','aufbewahren','Zeitpunkt der letzten Pruefung, GoBD-Nachvollziehbarkeit.'),
('public','incoming_invoices','rejection_reason','aufbewahren','Grund der Ablehnung aus fester Liste, GoBD-Nachvollziehbarkeit.'),
('public','incoming_invoices','rejection_note','aufbewahren','Freitext zur Ablehnung; kann Namen enthalten. Teil der aufbewahrten Aufzeichnung zum Beleg.'),
('public','incoming_invoices','rejected_at','aufbewahren','Zeitpunkt der Ablehnung, GoBD.'),
('public','incoming_invoices','rejected_by','aufbewahren','Nutzerkennung der ablehnenden Person; pseudonym, nach Kontoloeschung auf einen anonymisierten Nutzer zeigend. GoBD-Nachvollziehbarkeit.'),

('public','incoming_invoice_lines','price_base_quantity','aufbewahren','Basismenge des Preises (BT-149), Bestandteil des Belegs.'),
('public','incoming_invoice_lines','allowance_total','aufbewahren','Positionsnachlass (BG-27), Bestandteil des Belegs.'),
('public','incoming_invoice_lines','charge_total','aufbewahren','Positionszuschlag (BG-28), Bestandteil des Belegs.'),

('public','incoming_invoice_findings','field_path','keine pii','Pfad ins Datenmodell; der CHECK haelt Dokumentinhalt heraus.'),
('public','incoming_invoice_findings','legal_basis','keine pii','Norm aus fester Struktur (UStG/UStDV/EN 16931); der CHECK haelt Dokumentinhalt heraus.'),
('public','incoming_invoice_findings','acknowledged_at','aufbewahren','Zeitpunkt der Quittung, GoBD-Nachvollziehbarkeit der Freigabe.'),
('public','incoming_invoice_findings','acknowledged_by','aufbewahren','Nutzerkennung der quittierenden Person; pseudonym, nach Kontoloeschung auf einen anonymisierten Nutzer zeigend. GoBD-Nachvollziehbarkeit.');
