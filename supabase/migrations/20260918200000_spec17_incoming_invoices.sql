-- ============================================================================
-- 17 — Eingangsrechnungen: Fundament
-- ============================================================================
-- guidelines 027: Eingangsrechnungen sind ein **eigenes** Modell. `invoices`
-- haengt an Nummernkreis, Finalize-Gate und den GoBD-Triggern aus Spec 01;
-- `InvoiceDraft` setzt voraus, dass der Mandant der Verkaeufer ist. Ein
-- Eingangsbeleg hat einen fremden Verkaeufer, eine fremde Nummer und keinen
-- Finalisierungsschritt — ihn dort abzulegen hiesse, genau die Trigger mit
-- Ausnahmen zu versehen, deren Haerte die Ausgangsseite GoBD-fest macht.
--
-- Wiederverwendet wird dagegen die **Job-Maschinerie**: `import_jobs` bekommt
-- eine Spalte `kind`, keine zweite Tabelle. Claim, Lease und Pfad-Guard sind
-- gerade erst gehaertet worden (Spec 10, Review 29.08.2026) und sollen an
-- genau einer Stelle leben.
--
-- Diese Migration legt NUR den Boden. Es wird nichts eingelesen (18/19), nichts
-- geprueft (20), nichts abgeglichen (21) und nichts exportiert (22).
--
-- Die Statusmaschine:
--
--   received ──► extracted ──► checked ──► needs_review ──► approved ──► exported
--       │            │            │              │              │
--       └────────────┴────────────┴──────────────┴──────────────┘
--                              └──► rejected
--
-- Ab `exported` ist der Beleg unveraenderbar — Kopf, Positionen und Befunde.
-- Das ist dieselbe Zusage wie fuer den finalisierten Ausgangsbeleg, und sie
-- steht aus demselben Grund im Trigger und nicht in der Anwendung: RLS wird
-- von service_role umgangen, ein Trigger feuert immer (learning.md 26.07.2026).

-- ============================================================================
-- 1 — Vokabular
-- ============================================================================
-- Echte Enums statt `text` + Check, wie `public.invoice_status` (Spec 01) und
-- `public.import_job_status` (Spec 10): Ein Tippfehler ist damit ein Fehler
-- beim Schreiben und nicht eine Zeile, die niemand mehr findet.

create type public.incoming_invoice_status as enum (
  'received',      -- Datei liegt, mehr ist nicht bekannt
  'extracted',     -- ein Adapter hat daraus einen IncomingInvoice gemacht (18/19)
  'checked',       -- Pflichtangaben, Rechenprobe, Duplikat sind gelaufen (20)
  'needs_review',  -- es gibt Befunde, ein Mensch muss hinsehen
  'approved',      -- freigegeben zur Uebergabe
  'exported',      -- an DATEV uebergeben (22) — ab hier unveraenderbar
  'rejected'       -- abgelehnt; Endzustand, kein Rueckweg
);

-- Woher der Beleg kommt. Entscheidet, wie belastbar die Werte sind: die drei
-- XML-Quellen sind deterministisch geparst, `pdf_llm` ist gelesen und
-- geschaetzt — und wird im Review deshalb anders behandelt.
create type public.incoming_invoice_source as enum (
  'xrechnung_cii',
  'xrechnung_ubl',
  'zugferd',
  'pdf_llm'
);

create type public.incoming_finding_type as enum (
  'duplicate',      -- derselbe Beleg ist schon da (20)
  'missing_field',  -- eine Pflichtangabe fehlt (20)
  'calc_mismatch',  -- gelieferte Summe weicht von der nachgerechneten ab (20)
  'po_mismatch',    -- passt nicht zur Bestellung (21)
  'validation'      -- das Dokument selbst ist nicht normkonform (18)
);

create type public.incoming_finding_severity as enum ('error', 'warning', 'info');

-- ============================================================================
-- 2 — Lieferanten
-- ============================================================================
-- Eine eigene Tabelle und kein Textfeld am Beleg, weil drei spaetere Pakete an
-- der Identitaet des Lieferanten haengen: die Duplikatpruefung (20, Nummer je
-- Lieferant), der Bestellabgleich (21) und der DATEV-Export (22, Kreditor).
--
-- `supplier_key` ist der normalisierte Schluessel aus
-- `src/lib/incoming/schema.ts` (USt-IdNr. vor Steuernummer vor Name). Er steht
-- als Spalte und nicht als generierte Ausdrucksspalte, weil die Normalisierung
-- fachlich ist und nicht in SQL gehoert — sie wird an genau einer Stelle
-- gebildet.

create table public.suppliers (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete restrict,
  supplier_key    text not null check (char_length(supplier_key) between 1 and 200),
  name            text not null check (char_length(name) between 1 and 200),
  address_line1   text check (char_length(address_line1) <= 200),
  address_line2   text check (char_length(address_line2) <= 200),
  postal_code     text check (char_length(postal_code) <= 20),
  city            text check (char_length(city) <= 100),
  country_code    char(2) check (country_code ~ '^[A-Z]{2}$'),
  vat_id          text check (char_length(vat_id) <= 30),     -- BT-31
  tax_number      text check (char_length(tax_number) <= 30), -- BT-32
  iban            text check (char_length(iban) <= 34),       -- BT-84
  created_at      timestamptz not null default now(),
  -- Ein Lieferant je Schluessel und Mandant. Die Grenze ist der Mandant: Zwei
  -- Mandanten, die denselben Lieferanten haben, fuehren ihn getrennt — alles
  -- andere waere eine Zusammenfuehrung von Daten ueber die Mandantengrenze.
  unique (organization_id, supplier_key)
);

comment on table public.suppliers is
  'Spec 17: Lieferanten der Eingangsseite (guidelines 027). supplier_key wird in src/lib/incoming/schema.ts gebildet, nicht in SQL.';

-- ============================================================================
-- 3 — Eingangsrechnungen
-- ============================================================================
-- Betragsspalten sind `numeric` wie ueberall (rules/code-conventions.md: in der
-- DB `numeric`, nie `float`) — und sie heissen `document_*`, weil sie die
-- **gelieferten** Summen sind. Was gilt, rechnet Spec 20 deterministisch aus
-- den Positionen nach; die Abweichung wird ein Befund, kein stiller Ersatz.

create table public.incoming_invoices (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete restrict,
  supplier_id     uuid references public.suppliers (id) on delete restrict,

  status public.incoming_invoice_status not null default 'received',
  source public.incoming_invoice_source not null,

  -- BT-3. Weiter als BR-DE-17 auf der Ausgangsseite (380/384): Als Empfaenger
  -- hat man nicht in der Hand, was der Lieferant schickt, und eine Gutschrift
  -- (381) ist ein normaler Eingangsbeleg.
  document_type smallint not null default 380 check (document_type in (380, 381, 384)),

  -- BT-1, die Nummer des Lieferanten. Anders als im File-Adapter der
  -- Ausgangsseite wird sie gefuehrt und nicht verworfen — es gibt hier keinen
  -- Nummernkreis, der sie ersetzen wuerde (guidelines 013 gilt nur fuer
  -- Ausgangsbelege).
  external_number            text check (char_length(external_number) <= 200),
  -- Vorbereitung der Duplikatpruefung (20): normalisiert nach
  -- `normalizeExternalNumber` — Ziffern und Buchstaben, Grossschreibung.
  external_number_normalized text check (external_number_normalized ~ '^[0-9A-Z]{0,200}$'),
  -- Redundant zu suppliers.supplier_key, und zwar mit Absicht: Der fachliche
  -- Duplikat-Index aus 20 laeuft ueber (organization_id, supplier_key,
  -- external_number_normalized) und soll keinen Join brauchen. Ausserdem gibt
  -- es einen Beleg, dessen Lieferant noch nicht zugeordnet ist.
  supplier_key               text check (char_length(supplier_key) <= 200),

  issue_date           date,  -- BT-2
  service_date         date,  -- BT-72
  service_period_start date,  -- BT-73
  service_period_end   date,  -- BT-74

  buyer_reference           text check (char_length(buyer_reference) <= 200),  -- BT-10
  purchase_order_reference  text check (char_length(purchase_order_reference) <= 200),  -- BT-13

  currency char(3) not null default 'EUR' check (currency = 'EUR'),

  -- Gelieferte Summen (BG-22). Niemals Rechenergebnis dieser App.
  document_line_total       numeric(14,2),  -- BT-106
  document_tax_basis_total  numeric(14,2),  -- BT-109
  document_tax_total        numeric(14,2),  -- BT-110
  document_grand_total      numeric(14,2),  -- BT-112
  document_due_payable      numeric(14,2),  -- BT-115
  -- Steueraufschluesselung (BG-23) als jsonb, wie `invoices.tax_breakdown`:
  -- eine Gruppe je Kategorie und Satz, Struktur validiert in
  -- `incomingTaxBreakdownEntrySchema`.
  tax_breakdown jsonb,

  -- Duplikat-Vorbereitung: der Fingerabdruck der Quelldatei. Er faengt den
  -- Fall ab, den die fachliche Pruefung nicht sieht — dieselbe Datei zweimal
  -- hochgeladen, bevor ueberhaupt etwas extrahiert wurde.
  file_sha256 text check (file_sha256 ~ '^[0-9a-f]{64}$'),

  received_at timestamptz not null default now(),
  created_at  timestamptz not null default now(),
  exported_at timestamptz,

  -- Zusammengesetzter Schluessel als Ziel der Kind-Tabellen. Ohne ihn liesse
  -- sich die Zugehoerigkeit einer Position zum Mandanten ihrer Rechnung nur im
  -- Trigger pruefen; so erledigt es der Fremdschluessel.
  unique (id, organization_id),

  -- Entweder ein Leistungsdatum oder ein Leistungszeitraum, nicht beides —
  -- spiegelt `incomingInvoiceSchema`.
  constraint incoming_invoices_service_period_complete
    check ((service_period_start is null) = (service_period_end is null)),
  constraint incoming_invoices_service_period_ordered
    check (service_period_start is null or service_period_start <= service_period_end),
  constraint incoming_invoices_service_date_xor_period
    check (service_date is null or service_period_start is null),
  -- Derselbe aeussere Datumsrahmen wie im Schema.
  constraint incoming_invoices_dates_bounded
    check (
      (issue_date           is null or issue_date           between date '2000-01-01' and date '2099-12-31') and
      (service_date         is null or service_date         between date '2000-01-01' and date '2099-12-31') and
      (service_period_start is null or service_period_start between date '2000-01-01' and date '2099-12-31') and
      (service_period_end   is null or service_period_end   between date '2000-01-01' and date '2099-12-31')
    ),
  -- `exported_at` ist die Aussage „uebergeben", nicht ein beliebiger
  -- Zeitstempel: Es steht genau dann, wenn der Status es sagt.
  constraint incoming_invoices_exported_at_matches_status
    check ((status = 'exported') = (exported_at is not null))
);

create index incoming_invoices_org_status_idx
  on public.incoming_invoices (organization_id, status);
create index incoming_invoices_org_issue_idx
  on public.incoming_invoices (organization_id, issue_date);
create index incoming_invoices_supplier_idx
  on public.incoming_invoices (supplier_id);

-- Der technische Duplikatriegel: dieselbe Datei kommt in einem Mandanten
-- genau einmal an. Der **fachliche** Index ueber (supplier_key,
-- external_number_normalized) folgt in Spec 20 — er braucht die Entscheidung,
-- wie mit einem abgelehnten Beleg umzugehen ist, und die faellt dort.
create unique index incoming_invoices_org_file_sha256_uq
  on public.incoming_invoices (organization_id, file_sha256)
  where file_sha256 is not null;

comment on column public.incoming_invoices.document_grand_total is
  'BT-112, wie vom Lieferanten ausgewiesen. Wird nie uebernommen — Spec 20 rechnet nach und legt die Abweichung als Befund ab (CLAUDE.md Prinzip 2).';

-- ============================================================================
-- 4 — Positionen
-- ============================================================================
-- `organization_id` steht hier redundant und ist Teil des Fremdschluessels auf
-- (id, organization_id) der Rechnung. Damit kann eine Position **strukturell**
-- nicht an die Rechnung eines fremden Mandanten haengen, und die RLS-Policy
-- ist ein einfaches `private.is_member(organization_id)` statt eines
-- `exists`-Unterselects wie bei `invoice_items` (Spec 01). Der Unterschied ist
-- nicht Bequemlichkeit: Ein Unterselect haelt nur, solange er in jeder Policy
-- steht; der Fremdschluessel haelt auch gegen service_role.

create table public.incoming_invoice_lines (
  id                  uuid primary key default gen_random_uuid(),
  incoming_invoice_id uuid not null,
  organization_id     uuid not null,

  position    int  not null check (position between 1 and 400),
  description text not null check (char_length(description) between 1 and 1000),
  quantity    numeric(14,4),  -- BT-129
  unit_code   text check (unit_code ~ '^[A-Z0-9]{1,3}$'),  -- BT-130
  unit_price  numeric(14,4),  -- BT-146
  tax_rate    numeric(5,2) check (tax_rate is null or tax_rate between 0 and 100),  -- BT-152
  tax_category text check (tax_category in ('S','Z','E','AE','K','G','L','M')),     -- BT-151
  -- BT-131, wie geliefert. Spec 20 vergleicht gegen quantity x unit_price.
  line_net    numeric(14,2),
  created_at  timestamptz not null default now(),

  foreign key (incoming_invoice_id, organization_id)
    references public.incoming_invoices (id, organization_id) on delete cascade,
  unique (incoming_invoice_id, position)
);

create index incoming_invoice_lines_invoice_idx
  on public.incoming_invoice_lines (incoming_invoice_id, position);

-- ============================================================================
-- 5 — Prüfbefunde
-- ============================================================================
-- Der Befund ist maschinenlesbar und traegt **keinen Dokumentinhalt**:
-- `rules/security.md` (keine PII, keine Betraege in Logs) gilt hier genauso,
-- denn ein Befund wird angezeigt, exportiert und protokolliert. Der CHECK auf
-- `code` erzwingt das — ein Kleinbuchstaben-Bezeichner kann weder einen Betrag
-- noch einen Freitext transportieren.

create table public.incoming_invoice_findings (
  id                  uuid primary key default gen_random_uuid(),
  incoming_invoice_id uuid not null,
  organization_id     uuid not null,

  finding_type public.incoming_finding_type     not null,
  severity     public.incoming_finding_severity not null,
  code         text not null check (code ~ '^[a-z][a-z0-9_]{0,63}$'),

  -- Verweis auf die andere Rechnung, etwa bei `duplicate`. Ueber den
  -- zusammengesetzten Fremdschluessel liegt sie zwingend im selben Mandanten —
  -- dieselbe Lehre wie `cancels_invoice_id` auf der Ausgangsseite (Spec 08, B1).
  related_incoming_invoice_id uuid,

  created_at timestamptz not null default now(),

  foreign key (incoming_invoice_id, organization_id)
    references public.incoming_invoices (id, organization_id) on delete cascade,
  foreign key (related_incoming_invoice_id, organization_id)
    references public.incoming_invoices (id, organization_id) on delete restrict,
  constraint incoming_findings_not_self
    check (related_incoming_invoice_id is distinct from incoming_invoice_id)
);

create index incoming_invoice_findings_invoice_idx
  on public.incoming_invoice_findings (incoming_invoice_id, severity);

comment on column public.incoming_invoice_findings.code is
  'Maschinenlesbarer Bezeichner, z. B. `duplicate_file_hash`. Der CHECK haelt Betraege und Freitext aus dem Dokument heraus (rules/security.md).';

-- ============================================================================
-- 6 — Statusmaschine und Unveränderbarkeit
-- ============================================================================
-- Die Reihenfolge der Pruefungen ist die Lehre aus Spec 10, Befund S5: Die
-- `organization_id`-Pruefung stand dort HINTER dem Kurzschluss
-- `if old.status = new.status then return new` und lief damit in genau dem
-- Fall nie, in dem sie gebraucht wird. Hier steht sie als Erstes, und die
-- Unveraenderbarkeit direkt danach — ebenfalls vor dem Kurzschluss, sonst
-- waere ein exportierter Beleg ohne Statuswechsel frei editierbar.

create or replace function private.guard_incoming_invoice()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'DELETE' then
    if old.status = 'exported' then
      raise exception 'GoBD: exportierte Eingangsrechnung % darf nicht geloescht werden', old.id
        using errcode = '42501';
    end if;
    return old;
  end if;

  -- Die Identitaet des Belegs, nicht ein Attribut: Ein Umhaengen waere ein
  -- Mandantenwechsel und ist auch fuer den Besitzer ausgeschlossen.
  if old.organization_id <> new.organization_id then
    raise exception 'Eingangsrechnung: organization_id ist unveraenderbar'
      using errcode = '42501';
  end if;

  if old.status = 'exported' then
    raise exception 'GoBD: exportierte Eingangsrechnung % ist unveraenderbar', old.id
      using errcode = '42501';
  end if;

  if old.status = new.status then
    return new;
  end if;

  -- Jeder Zustand vor `exported` darf abgelehnt werden. `rejected` selbst ist
  -- ein Endzustand: Ein Rueckweg waere ein stiller Wiedereintritt in die
  -- Pruefkette, und niemand saehe, dass der Beleg schon einmal abgelehnt war.
  if new.status = 'rejected' and old.status <> 'rejected' then
    return new;
  end if;

  if (old.status, new.status) in (
    ('received',     'extracted'),
    ('extracted',    'checked'),
    ('checked',      'needs_review'),
    ('needs_review', 'approved'),
    ('approved',     'exported')
  ) then
    return new;
  end if;

  raise exception 'Eingangsrechnung: unzulaessiger Statusuebergang % -> %', old.status, new.status
    using errcode = '42501';
end;
$$;

create trigger incoming_invoices_guard
  before update or delete on public.incoming_invoices
  for each row execute function private.guard_incoming_invoice();

-- Positionen und Befunde eines exportierten Belegs sind mit ihm eingefroren.
-- Faellt der Elternteil im Cascade weg, ist der Status NULL -> erlaubt (das ist
-- dann das Loeschen eines nicht exportierten Belegs, das der Trigger oben
-- bereits zugelassen hat). Muster: `enforce_item_immutability` aus Spec 01.
create or replace function private.guard_incoming_child()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_status public.incoming_invoice_status;
begin
  if tg_op = 'UPDATE' and old.organization_id <> new.organization_id then
    raise exception 'Eingangsrechnung: organization_id ist unveraenderbar'
      using errcode = '42501';
  end if;

  select i.status into v_status
    from public.incoming_invoices i
   where i.id = coalesce(new.incoming_invoice_id, old.incoming_invoice_id);

  if v_status = 'exported' then
    raise exception 'GoBD: Positionen und Befunde einer exportierten Eingangsrechnung sind unveraenderbar'
      using errcode = '42501';
  end if;

  return coalesce(new, old);
end;
$$;

create trigger incoming_invoice_lines_guard
  before insert or update or delete on public.incoming_invoice_lines
  for each row execute function private.guard_incoming_child();

create trigger incoming_invoice_findings_guard
  before insert or update or delete on public.incoming_invoice_findings
  for each row execute function private.guard_incoming_child();

-- ============================================================================
-- 7 — RLS
-- ============================================================================
-- `private.is_member` und nicht `public.is_member`: Die Fassung in `private`
-- schliesst stillgelegte Mandanten aus (guidelines 025, Review 06.09.2026, S1).

alter table public.suppliers                 enable row level security;
alter table public.incoming_invoices         enable row level security;
alter table public.incoming_invoice_lines    enable row level security;
alter table public.incoming_invoice_findings enable row level security;

create policy suppliers_all on public.suppliers
  for all using (private.is_member(organization_id))
        with check (private.is_member(organization_id));

create policy incoming_invoices_all on public.incoming_invoices
  for all using (private.is_member(organization_id))
        with check (private.is_member(organization_id));

-- Die Policies der Kind-Tabellen fragen die eigene Spalte ab; dass sie mit der
-- Rechnung uebereinstimmt, erzwingt der zusammengesetzte Fremdschluessel.
create policy incoming_invoice_lines_all on public.incoming_invoice_lines
  for all using (private.is_member(organization_id))
        with check (private.is_member(organization_id));

create policy incoming_invoice_findings_all on public.incoming_invoice_findings
  for all using (private.is_member(organization_id))
        with check (private.is_member(organization_id));

-- ============================================================================
-- 8 — Grants
-- ============================================================================
-- Ausgeschrieben statt der Voreinstellung ueberlassen — die Lehre aus
-- `20260825203000_spec15_table_grants_baseline`: Ein Rechtemodell, das von
-- einer Plattformvoreinstellung abhaengt, ist keines, und der `db`-Job faehrt
-- von Null.

grant select, insert, update, delete on public.suppliers                 to authenticated;
grant select, insert, update, delete on public.incoming_invoices         to authenticated;
grant select, insert, update, delete on public.incoming_invoice_lines    to authenticated;
grant select, insert, update, delete on public.incoming_invoice_findings to authenticated;

-- `delete` ist kein Widerspruch zur Unveraenderbarkeit: Ein exportierter Beleg
-- faellt am Trigger, ein noch nicht exportierter darf verworfen werden.

revoke all on public.suppliers                 from anon;
revoke all on public.incoming_invoices         from anon;
revoke all on public.incoming_invoice_lines    from anon;
revoke all on public.incoming_invoice_findings from anon;

revoke references, trigger, truncate on public.suppliers                 from authenticated;
revoke references, trigger, truncate on public.incoming_invoices         from authenticated;
revoke references, trigger, truncate on public.incoming_invoice_lines    from authenticated;
revoke references, trigger, truncate on public.incoming_invoice_findings from authenticated;

-- Der Worker und der Loeschlauf fahren darunter (guidelines 008). Die
-- Sammelanweisung aus dem Grants-Baseline galt nur fuer die damals
-- vorhandenen Tabellen — neue erben sie nicht.
grant select, insert, update, delete, truncate on public.suppliers                 to service_role;
grant select, insert, update, delete, truncate on public.incoming_invoices         to service_role;
grant select, insert, update, delete, truncate on public.incoming_invoice_lines    to service_role;
grant select, insert, update, delete, truncate on public.incoming_invoice_findings to service_role;

-- ============================================================================
-- 9 — `import_jobs` bekommt eine Art
-- ============================================================================
-- Die Job-Maschinerie wird geteilt, nicht kopiert (guidelines 027). Der
-- Default haelt jede bestehende Zeile und jeden bestehenden Aufrufer auf dem
-- Ausgangspfad: Spec 10 und 11 schreiben `kind` nirgends, und genau das soll
-- so bleiben.

create type public.import_job_kind as enum ('outgoing_draft', 'incoming_invoice');

alter table public.import_jobs
  add column kind public.import_job_kind not null default 'outgoing_draft',
  -- Setzt Spec 19 beim Uebernehmen. `on delete set null` wie `invoice_id`: Ein
  -- geloeschter Beleg darf den Job nicht mitreissen, der Job ist der Nachweis,
  -- woher die Daten kamen (guidelines 014).
  add column incoming_invoice_id uuid references public.incoming_invoices (id) on delete set null;

comment on column public.import_jobs.kind is
  'guidelines 027: Welche Richtung dieser Job bedient. Der Worker aus Spec 10 claimt ausschliesslich `outgoing_draft`; den Dispatch fuer `incoming_invoice` baut Spec 19.';

-- `kind` ist wie `organization_id` die Identitaet des Jobs: Ein nachtraeglicher
-- Wechsel wuerde ein Ergebnis in die falsche Maschine schieben.
create or replace function private.guard_import_job_transition()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  -- `organization_id` ist die Identitaet des Jobs, nicht ein Attribut. Ein
  -- Umhaengen waere ein Mandantenwechsel und ist auch fuer den Besitzer
  -- ausgeschlossen. Die Pruefung steht VOR dem Kurzschluss auf gleichen Status
  -- (Spec 10, Review 29.08.2026, Befund S5).
  if old.organization_id <> new.organization_id then
    raise exception 'Import-Job: organization_id ist unveraenderbar'
      using errcode = '42501';
  end if;

  if old.kind <> new.kind then
    raise exception 'Import-Job: kind ist unveraenderbar'
      using errcode = '42501';
  end if;

  if old.status = new.status then
    return new;
  end if;

  if (old.status, new.status) in (
    ('uploaded',   'parsing'),
    ('uploaded',   'extracting'),
    ('parsing',    'extracted'),
    ('parsing',    'failed'),
    ('extracting', 'extracted'),
    ('extracting', 'failed'),
    -- Reclaim: eine abgelaufene Lease faellt zurueck, damit ein anderer
    -- Worker den Job holen kann (008).
    ('extracting', 'uploaded'),
    -- Ein gescheiterter Job darf erneut angestossen werden — die Pipeline ist
    -- idempotent, ein Retry ueberschreibt sauber statt zu duplizieren.
    ('failed',     'uploaded'),
    ('extracted',  'confirmed')
  ) then
    return new;
  end if;

  raise exception 'Import-Job: unzulaessiger Statusuebergang % -> %', old.status, new.status
    using errcode = '42501';
end;
$$;

-- Der Claim bekommt die Art als zusaetzliche Bedingung. Ohne sie wuerde der
-- bestehende Worker einen Eingangs-Job holen und ihn mit dem Prompt der
-- Ausgangsseite an das Modell geben — ein Ergebnis, das niemand erwartet hat.
-- Der Dispatch nach `kind` baut Spec 19; bis dahin ist `incoming_invoice`
-- schlicht unclaimbar.
create or replace function public.claim_import_job(
  p_job_id uuid,
  p_worker text,
  p_lease_seconds integer default 600
)
returns public.import_jobs
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_job public.import_jobs;
begin
  if p_worker is null or length(trim(p_worker)) = 0 then
    raise exception 'claim_import_job: p_worker fehlt' using errcode = '22023';
  end if;

  update public.import_jobs j
     set status     = 'extracting',
         claimed_by = p_worker,
         claimed_at = now()
   where j.id = p_job_id
     and j.file_type = 'pdf'
     and j.kind = 'outgoing_draft'
     and (
       j.status = 'uploaded'
       or (j.status = 'extracting'
           and j.claimed_at < now() - make_interval(secs => p_lease_seconds))
     )
  returning j.* into v_job;

  -- Kein Treffer heisst: schon vergeben, falsche Art, falscher Typ oder
  -- falscher Zustand. Das ist kein Fehler, sondern die normale Antwort im
  -- Wettlauf.
  return v_job;
end;
$$;

comment on function public.claim_import_job(uuid, text, integer) is
  'guidelines 008: atomarer Claim eines PDF-Jobs der Ausgangsseite mit Lease. Nur fuer den Worker (service_role). Seit Spec 17 zusaetzlich auf kind = outgoing_draft eingeschraenkt.';

revoke execute on function public.claim_import_job(uuid, text, integer) from public, anon, authenticated;
grant  execute on function public.claim_import_job(uuid, text, integer) to service_role;

-- ============================================================================
-- 10 — PII-Inventar (Spec 14, guidelines 020)
-- ============================================================================
-- Jede neue Spalte wird klassifiziert, sonst wird der Drift-Test rot — das ist
-- der Zweck von 14 und der Grund, warum es vor allen weiteren
-- Schema-Aenderungen gebaut wurde.
--
-- Eingangsrechnungen sind **aufbewahrungspflichtig**: § 147 Abs. 1 Nr. 4 AO
-- i. V. m. § 14b Abs. 1 UStG verlangt die Aufbewahrung empfangener Rechnungen
-- fuer 10 Jahre — dieselbe Pflicht wie fuer die eigenen Ausgangsbelege, und
-- deshalb dieselbe Klassifikation. Der Loeschlauf
-- (`private.execute_due_deletions`) fasst diese Tabellen folgerichtig nicht an.
--
-- Menschliche Fassung mit Begruendung: `references/pii-inventar.md`.

insert into private.pii_inventory (table_schema, table_name, column_name, classification, basis) values
('public','suppliers','id','aufbewahren','Technischer Schluessel des Lieferanten am aufbewahrungspflichtigen Eingangsbeleg.'),
('public','suppliers','organization_id','aufbewahren','Zuordnung des aufbewahrungspflichtigen Belegs.'),
('public','suppliers','supplier_key','aufbewahren','Abgeleitet aus USt-IdNr., Steuernummer, IBAN oder Firmierung; teilt deren Schicksal. Enthaelt im Einzelfall eine Bankverbindung; Rechtsgrundlage wie bei suppliers.iban (Art. 6 Abs. 1 lit. b und c DSGVO i. V. m. § 147 AO).'),
('public','suppliers','name','aufbewahren','Name des Rechnungsausstellers, § 14 Abs. 4 Nr. 1 UStG — PII, aber aufbewahrungspflichtig.'),
('public','suppliers','address_line1','aufbewahren','Anschrift des Rechnungsausstellers, § 14 Abs. 4 Nr. 1 UStG.'),
('public','suppliers','address_line2','aufbewahren','Anschrift des Rechnungsausstellers, § 14 Abs. 4 Nr. 1 UStG.'),
('public','suppliers','postal_code','aufbewahren','Anschrift des Rechnungsausstellers, § 14 Abs. 4 Nr. 1 UStG.'),
('public','suppliers','city','aufbewahren','Anschrift des Rechnungsausstellers, § 14 Abs. 4 Nr. 1 UStG.'),
('public','suppliers','country_code','aufbewahren','Bestandteil der Anschrift auf dem aufbewahrten Beleg.'),
('public','suppliers','vat_id','aufbewahren','USt-IdNr. des Ausstellers, § 14 Abs. 4 Nr. 2 UStG — Voraussetzung des Vorsteuerabzugs.'),
('public','suppliers','tax_number','aufbewahren','Steuernummer des Ausstellers, § 14 Abs. 4 Nr. 2 UStG.'),
('public','suppliers','iban','aufbewahren','Zahlungsangabe des Belegs (BT-84); Teil der aufbewahrten Aufzeichnung.'),
('public','suppliers','created_at','aufbewahren','Entstehungszeitpunkt des Stammsatzes, GoBD-Nachvollziehbarkeit.'),

('public','incoming_invoices','id','aufbewahren','§ 147 Abs. 1 Nr. 4 AO i. V. m. § 14b Abs. 1 UStG: empfangene Rechnungen 10 Jahre.'),
('public','incoming_invoices','organization_id','aufbewahren','Zuordnung des aufbewahrungspflichtigen Belegs.'),
('public','incoming_invoices','supplier_id','aufbewahren','Zuordnung zum Rechnungsaussteller.'),
('public','incoming_invoices','status','aufbewahren','Belegzustand, Teil der aufbewahrungspflichtigen Aufzeichnung.'),
('public','incoming_invoices','source','aufbewahren','Herkunft des Belegs, GoBD-Nachvollziehbarkeit der Erfassung.'),
('public','incoming_invoices','document_type','aufbewahren','Belegart (380/381/384), Pflichtangabe.'),
('public','incoming_invoices','external_number','aufbewahren','Rechnungsnummer des Ausstellers, § 14 Abs. 4 Nr. 4 UStG.'),
('public','incoming_invoices','external_number_normalized','aufbewahren','Normalisierte Fassung derselben Nummer; teilt deren Schicksal.'),
('public','incoming_invoices','supplier_key','aufbewahren','Abgeleitet aus den Steuermerkmalen, der IBAN oder der Firmierung des Ausstellers; teilt deren Schicksal. Redundante Kopie von suppliers.supplier_key.'),
('public','incoming_invoices','issue_date','aufbewahren','Rechnungsdatum, § 14 Abs. 4 Nr. 3 UStG.'),
('public','incoming_invoices','service_date','aufbewahren','Leistungsdatum, § 14 Abs. 4 Nr. 6 UStG.'),
('public','incoming_invoices','service_period_start','aufbewahren','Leistungszeitraum, § 14 Abs. 4 Nr. 6 UStG.'),
('public','incoming_invoices','service_period_end','aufbewahren','Leistungszeitraum, § 14 Abs. 4 Nr. 6 UStG.'),
('public','incoming_invoices','buyer_reference','aufbewahren','Kaeuferreferenz des Belegs (BT-10), Bestandteil der Aufzeichnung.'),
('public','incoming_invoices','purchase_order_reference','aufbewahren','Bestellnummer (BT-13), Grundlage des Abgleichs und Bestandteil des Belegs.'),
('public','incoming_invoices','currency','aufbewahren','Bestandteil des Belegs.'),
('public','incoming_invoices','document_line_total','aufbewahren','Ausgewiesener Betrag, § 14 Abs. 4 Nr. 7 UStG.'),
('public','incoming_invoices','document_tax_basis_total','aufbewahren','Ausgewiesener Betrag, § 14 Abs. 4 Nr. 7 UStG.'),
('public','incoming_invoices','document_tax_total','aufbewahren','Ausgewiesener Steuerbetrag, § 14 Abs. 4 Nr. 8 UStG.'),
('public','incoming_invoices','document_grand_total','aufbewahren','Ausgewiesener Betrag, Bestandteil des Belegs.'),
('public','incoming_invoices','document_due_payable','aufbewahren','Ausgewiesener Zahlbetrag, Bestandteil des Belegs.'),
('public','incoming_invoices','tax_breakdown','aufbewahren','Steueraufschluesselung, § 14 Abs. 4 Nr. 8 UStG.'),
('public','incoming_invoices','file_sha256','aufbewahren','Fingerabdruck der Belegdatei; Nachweis der Unveraendertheit (GoBD).'),
('public','incoming_invoices','received_at','aufbewahren','Eingangszeitpunkt des Belegs, GoBD.'),
('public','incoming_invoices','created_at','aufbewahren','Entstehungszeitpunkt des Datensatzes.'),
('public','incoming_invoices','exported_at','aufbewahren','Zeitpunkt der Uebergabe an die Buchhaltung, GoBD.'),

('public','incoming_invoice_lines','id','aufbewahren','Positionen sind Bestandteil des aufbewahrungspflichtigen Belegs.'),
('public','incoming_invoice_lines','incoming_invoice_id','aufbewahren','Zuordnung zum Beleg.'),
('public','incoming_invoice_lines','organization_id','aufbewahren','Zuordnung des aufbewahrungspflichtigen Belegs.'),
('public','incoming_invoice_lines','position','aufbewahren','Bestandteil des Belegs.'),
('public','incoming_invoice_lines','description','aufbewahren','Leistungsbeschreibung, § 14 Abs. 4 Nr. 5 UStG.'),
('public','incoming_invoice_lines','quantity','aufbewahren','Menge, § 14 Abs. 4 Nr. 5 UStG.'),
('public','incoming_invoice_lines','unit_code','aufbewahren','Einheit (BT-130), Bestandteil des Belegs.'),
('public','incoming_invoice_lines','unit_price','aufbewahren','Einzelpreis, Bestandteil des Belegs.'),
('public','incoming_invoice_lines','tax_rate','aufbewahren','Steuersatz, § 14 Abs. 4 Nr. 8 UStG.'),
('public','incoming_invoice_lines','tax_category','aufbewahren','Steuerkategorie (BT-151), Bestandteil des Belegs.'),
('public','incoming_invoice_lines','line_net','aufbewahren','Positionsbetrag, Bestandteil des Belegs.'),
('public','incoming_invoice_lines','created_at','aufbewahren','Entstehungszeitpunkt der Position.'),

('public','incoming_invoice_findings','id','keine pii','Technischer Schluessel.'),
('public','incoming_invoice_findings','incoming_invoice_id','aufbewahren','Zuordnung des Pruefvermerks zum aufbewahrten Beleg, GoBD-Nachvollziehbarkeit.'),
('public','incoming_invoice_findings','organization_id','aufbewahren','Zuordnung des Pruefvermerks zum Mandanten.'),
('public','incoming_invoice_findings','finding_type','aufbewahren','Art des Pruefvermerks, GoBD-Nachvollziehbarkeit der Verarbeitung.'),
('public','incoming_invoice_findings','severity','aufbewahren','Schwere des Pruefvermerks, GoBD-Nachvollziehbarkeit.'),
('public','incoming_invoice_findings','code','keine pii','Maschinenlesbarer Bezeichner; der CHECK haelt Dokumentinhalt heraus.'),
('public','incoming_invoice_findings','related_incoming_invoice_id','aufbewahren','Verkettung zweier Belege (Duplikat), GoBD-Nachvollziehbarkeit.'),
('public','incoming_invoice_findings','created_at','aufbewahren','Zeitpunkt der Pruefung, GoBD.'),

('public','import_jobs','kind','keine pii','Welche Richtung der Job bedient; Steuerwert ohne Personenbezug.'),
('public','import_jobs','incoming_invoice_id','keine pii','Technischer Schluessel; entscheidet wie invoice_id, ob der Job aufbewahrt wird.');
