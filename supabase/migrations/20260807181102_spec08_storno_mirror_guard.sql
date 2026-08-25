-- ============================================================================
-- Spec 08 — Review 07.08.2026, Befund R1
-- ============================================================================
-- ANGEWANDT am 07.08.2026 über den Supabase MCP (Version 20260807181102).
--
-- **Jede 384-Zeile wurde als Gegenbeleg akzeptiert.**
--
-- `cancel_invoice` prüft vier Dinge: gleicher Mandant, `finalized`,
-- `document_type = 384`, `cancels_invoice_id = <Original>`. Es prüft nicht, ob
-- der Beleg das Spiegelbild ist. Alle vier Eigenschaften kann ein angemeldeter
-- Nutzer selbst herstellen: `invoice_insert` lässt jede Entwurfszeile zu —
-- inklusive `document_type = 384`, `cancels_invoice_id` und frei gewählter
-- Beträge —, und festgeschrieben wird sie über die reguläre Route
-- `/api/invoices/[id]/finalize`, die das Gate-Token liefert und die Belegart
-- nicht prüft.
--
-- An der Datenbank nachgestellt: Original 119,00 EUR, untergeschobener
-- "Storno" +5.950,00 EUR, `cancel_invoice` akzeptiert ihn, das Original geht
-- unveränderbar auf `cancelled` — ohne dass je ein Spiegelbeleg entstanden
-- wäre. Der Ausgabepfad `pdf_only` (Spec 13) lässt so ein Dokument auch durch
-- das Gate: veraPDF gültig, Pflichtangaben vollständig. Im Pfad `erechnung`
-- hält heute allein BR-DE-26 dagegen — eine *Warnung* der XRechnung-CIUS, kein
-- Guard dieser Anwendung.
--
-- **Der Spiegel war bisher eine Folge des Ablaufs, keine erzwungene
-- Eigenschaft.** Genau das ändert diese Migration: Die Bedingung wandert
-- dorthin, wo sie an jedem Weg gilt.
--
-- Bestand vor dem Anwenden geprüft: 3 Storno-Belege, alle mit Bezug, alle
-- exakte Spiegel — keine Zeile wird durch die neuen Regeln unzulässig.

-- ----------------------------------------------------------------------------
-- 1 — Die Beziehung ist ab jetzt beidseitig
-- ----------------------------------------------------------------------------
-- `invoices_cancels_only_on_storno` sagt seit dem 27.07.2026: `cancels_invoice_id`
-- gibt es nur an einem 384er Beleg. Die Gegenrichtung fehlte — ein 384 ohne
-- Bezug war zulässig, und genau als solcher entstand der untergeschobene Beleg.
alter table public.invoices
  add constraint invoices_storno_needs_reference
  check (document_type <> 384 or cancels_invoice_id is not null);

comment on constraint invoices_storno_needs_reference on public.invoices is
  'Spec 08 (Review 07.08.2026, R1): Ein Storno-Beleg ohne die Rechnung, die er aufhebt, ist keiner. Gegenstueck zu invoices_cancels_only_on_storno.';

-- ----------------------------------------------------------------------------
-- 2 — Was einen Gegenbeleg zum Gegenbeleg macht
-- ----------------------------------------------------------------------------
-- Eine Definition, zwei Aufrufer: `finalize_invoice` prüft mit den Werten, die
-- es gleich schreiben wird, `cancel_invoice` mit denen, die schon in der Zeile
-- stehen. Zwei Auslegungen derselben Regel wären zwei Gelegenheiten, sie
-- unterschiedlich zu treffen.
--
-- Die Beträge kommen als Parameter statt über die Storno-Id, weil sie in
-- `finalize_invoice` noch gar nicht in der Zeile stehen: Dort ist der Spiegel
-- eine Bedingung *für* das Festschreiben, nicht eine Feststellung danach.
--
-- Geprüft wird auf Gruppen- und Summenebene. Die Positionen selbst bleiben
-- außen vor: `private.assert_invoice_totals` bindet die Gruppen bereits an die
-- Positionen, und eine positionsgenaue Spiegelung wäre eine Aussage über
-- Texte, die diese Funktion nicht treffen kann.
create or replace function private.assert_storno_mirror(
  p_original_id uuid,
  p_net         numeric,
  p_tax         numeric,
  p_gross       numeric,
  p_breakdown   jsonb
)
returns void
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  o_status public.invoice_status;
  o_doc    smallint;
  o_net    numeric;
  o_tax    numeric;
  o_gross  numeric;
  o_break  jsonb;
begin
  if p_original_id is null then
    raise exception 'Ein Storno-Beleg braucht die Rechnung, die er aufhebt'
      using errcode = '42501';
  end if;

  select status, document_type, total_net, total_tax, total_gross, tax_breakdown
    into o_status, o_doc, o_net, o_tax, o_gross, o_break
  from public.invoices
  where id = p_original_id;

  -- Der Mandant steht hier nicht zur Debatte: `invoices_cancels_invoice_id_fkey`
  -- läuft seit dem 06.08.2026 über (organization_id, id) und lässt eine
  -- Referenz über die Mandantengrenze gar nicht erst entstehen (Befund B1).
  if not found then
    raise exception 'Die Rechnung, die dieser Beleg aufhebt, existiert nicht'
      using errcode = '42501';
  end if;

  if o_doc <> 380 then
    raise exception 'Ein Storno-Beleg hebt eine Rechnung auf, keinen Beleg der Art %', o_doc
      using errcode = '42501';
  end if;

  -- Zum Zeitpunkt der Prüfung steht das Original noch auf `finalized`: Der
  -- Flip auf `cancelled` ist der *letzte* Schritt des Vorgangs, nach dem
  -- Festschreiben des Gegenbelegs.
  if o_status <> 'finalized' then
    raise exception 'Nur eine festgeschriebene Rechnung wird storniert (Status %)', o_status
      using errcode = '42501';
  end if;

  if p_net is distinct from -o_net
     or p_tax is distinct from -o_tax
     or p_gross is distinct from -o_gross then
    raise exception
      'Der Gegenbeleg ist kein Spiegelbild: erwartet netto %, steuer %, brutto % — erhalten netto %, steuer %, brutto %',
      -o_net, -o_tax, -o_gross, p_net, p_tax, p_gross
      using errcode = '42501';
  end if;

  -- Und dieselbe Aussage je Steuergruppe. Ohne sie ließe sich die Summe
  -- treffen und die Aufschlüsselung trotzdem umschichten — auf einem Beleg,
  -- der danach unveränderbar ist.
  if exists (
    select 1
      from jsonb_array_elements(coalesce(p_breakdown, '[]'::jsonb)) as s(g)
      full join jsonb_array_elements(coalesce(o_break, '[]'::jsonb)) as o(g)
        on  o.g->>'taxCategory' = s.g->>'taxCategory'
        and (o.g->>'taxRate')::numeric = (s.g->>'taxRate')::numeric
     where s.g is null
        or o.g is null
        or (s.g->>'taxableAmount')::numeric is distinct from -(o.g->>'taxableAmount')::numeric
        or (s.g->>'taxAmount')::numeric    is distinct from -(o.g->>'taxAmount')::numeric
  ) then
    raise exception 'Die Steueraufschluesselung des Gegenbelegs spiegelt die der Originalrechnung nicht'
      using errcode = '42501';
  end if;
end;
$$;

comment on function private.assert_storno_mirror(uuid, numeric, numeric, numeric, jsonb) is
  'Spec 08 (Review 07.08.2026, R1): Ein Gegenbeleg ist nur dann einer, wenn er eine eigene finalisierte 380er Rechnung auf den Cent spiegelt — je Steuergruppe und in den Summen.';

revoke execute on function private.assert_storno_mirror(uuid, numeric, numeric, numeric, jsonb)
  from public, anon, authenticated;

-- ----------------------------------------------------------------------------
-- 3 — finalize_invoice lässt einen 384er nur noch als Spiegel durch
-- ----------------------------------------------------------------------------
-- `create or replace` statt drop+create: Die Signatur bleibt gleich, und die
-- Grants bleiben damit unangetastet.
--
-- Die Prüfung sitzt **vor** dem Zähler. In einer Transaktion wäre die
-- Reihenfolge folgenlos — die Ausnahme rollt ohnehin alles zurück —, aber der
-- Grundsatz dieser Funktion ist, dass erst geprüft und dann gezogen wird.
create or replace function public.finalize_invoice(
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
  v_uid     uuid := (select auth.uid());
  v_org     uuid;
  v_year    int;
  v_prefix  text;
  v_n       bigint;
  v_number  text;
  v_net     numeric;
  v_tax     numeric;
  v_gross   numeric;
  v_break   jsonb;
  v_print   text;
  v_doc     smallint;
  v_cancels uuid;
begin
  if v_uid is null then
    raise exception 'not authenticated' using errcode = '42501';
  end if;

  perform private.assert_gate_token('finalize', p_gate_token);

  select organization_id, extract(year from issue_date)::int,
         total_net, total_tax, total_gross, tax_breakdown,
         document_type, cancels_invoice_id
    into v_org, v_year, v_net, v_tax, v_gross, v_break, v_doc, v_cancels
  from public.invoices
  where id = p_invoice_id and status = 'draft'
  for update;
  if not found then
    raise exception 'invoice not found or not draft' using errcode = '42501';
  end if;

  if not private.is_member(v_org) then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  v_print := private.invoice_fingerprint(p_invoice_id);
  if p_fingerprint is null or p_fingerprint <> v_print then
    raise exception
      'Die Rechnung wurde geaendert, seit die Vorschau erzeugt wurde. Bitte erneut pruefen und dann festschreiben.'
      using errcode = '40001';
  end if;

  v_net   := coalesce(p_total_net,     v_net);
  v_tax   := coalesce(p_total_tax,     v_tax);
  v_gross := coalesce(p_total_gross,   v_gross);
  v_break := coalesce(p_tax_breakdown, v_break);

  perform private.assert_invoice_totals(p_invoice_id, v_net, v_tax, v_gross, v_break);

  -- Spec 08 (Review 07.08.2026, R1): Ein Gegenbeleg bekommt nur dann eine
  -- Nummer, wenn er auch einer ist. Ohne diese Zeile reichte eine über
  -- PostgREST angelegte 384-Entwurfszeile und ein Aufruf der regulären
  -- Finalisierungs-Route, um einen "Storno" mit beliebigen Beträgen
  -- unveränderbar in die Bücher zu schreiben.
  if v_doc = 384 then
    perform private.assert_storno_mirror(v_cancels, v_net, v_tax, v_gross, v_break);
  end if;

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
  'Spec 07: atomare, lueckenlose Nummernvergabe. Nur aus dem Serverpfad aufrufbar (Gate-Token), nur wenn die Zeile sich seit dem Preflight nicht geaendert hat (Fingerabdruck) — und bei document_type 384 nur, wenn der Beleg das Spiegelbild seiner Originalrechnung ist (Spec 08, R1).';

-- ----------------------------------------------------------------------------
-- 4 — cancel_invoice prüft dieselbe Bedingung noch einmal
-- ----------------------------------------------------------------------------
-- Nicht aus Misstrauen gegen Abschnitt 3, sondern weil diese Funktion die
-- unumkehrbare Wirkung hat: Sie darf sich nicht darauf verlassen, dass jede
-- 384-Zeile in der Datenbank durch die neue Prüfung gekommen ist. Bestand aus
-- der Zeit davor gibt es, künftige Wege dorthin sind nicht ausgeschlossen.
create or replace function public.cancel_invoice(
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
  s_net          numeric;
  s_tax          numeric;
  s_gross        numeric;
  s_break        jsonb;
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

  select organization_id, status, document_type, cancels_invoice_id,
         total_net, total_tax, total_gross, tax_breakdown
    into s_org, s_status, s_doc, s_cancels, s_net, s_tax, s_gross, s_break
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

  -- Spec 08 (Review 07.08.2026, R1): Zugehörigkeit ist nicht dasselbe wie
  -- Spiegelbild. Bis hierher war beides verwechselt.
  perform private.assert_storno_mirror(p_invoice_id, s_net, s_tax, s_gross, s_break);

  update public.invoices
     set status                  = 'cancelled',
         cancelled_at            = now(),
         cancelled_by_invoice_id = p_storno_invoice_id
   where id = p_invoice_id;
end;
$$;

comment on function public.cancel_invoice(uuid, uuid, text) is
  'Spec 08: setzt die Originalrechnung auf cancelled und verweist auf ihren Storno-Beleg. Nur aus dem Serverpfad aufrufbar (Gate-Token) und nur, wenn der Gegenbeleg das Spiegelbild dieser Rechnung ist (Review 07.08.2026, R1).';
