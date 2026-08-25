-- ============================================================================
-- Spec 08 — Review 06.08.2026, Befund B1
-- ============================================================================
-- ANGEWANDT am 06.08.2026 über den Supabase MCP (Version 20260806200817).
--
-- **Ein fremder Mandant konnte eine Rechnung dauerhaft unstornierbar machen.**
--
-- `invoices_cancels_invoice_uq` ist ein globaler partieller Unique-Index auf
-- `cancels_invoice_id`, und `invoice_insert` prüft nur Mitgliedschaft und
-- `status = 'draft'` — worauf `cancels_invoice_id` zeigt, prüfte niemand. Wer
-- die UUID einer fremden Rechnung kannte (geteilte URL, Screenshot), konnte im
-- eigenen Mandanten eine 384-Zeile darauf anlegen, sie regulär festschreiben
-- und damit den Indexplatz belegen. Der Eigentümer bekam beim eigenen Storno
-- danach `23505` — dauerhaft, denn beide Zeilen sind unveränderbar.
--
-- An der Datenbank nachgestellt (Transaktion mit rollback): B sah A's Rechnung
-- mit 0 Zeilen und durfte trotzdem darauf zeigen.
--
-- Das Gegenmittel ist deklarativ statt ein weiterer Guard in einer Funktion:
-- Die Selbstreferenzen tragen den Mandanten mit, sodass eine Rechnung
-- ausschließlich auf Rechnungen desselben Mandanten zeigen kann. Ein CHECK
-- könnte das nicht (keine Subqueries), ein Trigger wäre eine dritte Stelle mit
-- eigener Auslegung.
--
-- Betroffen sind alle drei Selbstreferenzen, nicht nur die aus dem Befund:
-- `cancelled_by_invoice_id` prüft `cancel_invoice` heute im Funktionsrumpf mit
-- (s_org = v_org), `replaces_invoice_id` ist noch ungenutzt (Spec 08, Out of
-- Scope) und hätte dieselbe Lücke mitgebracht, sobald sie in Gebrauch kommt.
-- Damit ist die Klasse zu, nicht der Einzelfall.

-- ----------------------------------------------------------------------------
-- 1 — Die Eindeutigkeit, an der ein mandantengebundener FK andocken kann
-- ----------------------------------------------------------------------------
-- `id` ist bereits Primärschlüssel; dieses zusätzliche Paar ist rein technisch
-- die Zielspaltenliste der FKs unten. Es erlaubt keinen Zustand, den der
-- Primärschlüssel nicht schon ausschließt.
alter table public.invoices
  add constraint invoices_org_id_uq unique (organization_id, id);

comment on constraint invoices_org_id_uq on public.invoices is
  'Spec 08 (Review 06.08.2026, B1): Zielspalten der mandantengebundenen Selbstreferenzen. Fachlich redundant zum Primaerschluessel.';

-- ----------------------------------------------------------------------------
-- 2 — Die drei Selbstreferenzen tragen den Mandanten mit
-- ----------------------------------------------------------------------------
-- MATCH SIMPLE (der Default) ist hier genau richtig: Ist die Spalte NULL, gilt
-- der FK als erfüllt, obwohl `organization_id` gesetzt ist. Eine Rechnung ohne
-- Vorgänger bleibt also uneingeschränkt zulässig.

alter table public.invoices
  drop constraint invoices_cancels_invoice_id_fkey;
alter table public.invoices
  add constraint invoices_cancels_invoice_id_fkey
  foreign key (organization_id, cancels_invoice_id)
  references public.invoices (organization_id, id);

alter table public.invoices
  drop constraint invoices_cancelled_by_invoice_id_fkey;
alter table public.invoices
  add constraint invoices_cancelled_by_invoice_id_fkey
  foreign key (organization_id, cancelled_by_invoice_id)
  references public.invoices (organization_id, id);

alter table public.invoices
  drop constraint invoices_replaces_invoice_id_fkey;
alter table public.invoices
  add constraint invoices_replaces_invoice_id_fkey
  foreign key (organization_id, replaces_invoice_id)
  references public.invoices (organization_id, id);

comment on constraint invoices_cancels_invoice_id_fkey on public.invoices is
  'Spec 08 (Review 06.08.2026, B1): Der Gegenbeleg zeigt ausschliesslich auf eine Rechnung desselben Mandanten. Vorher global — ein fremder Mandant konnte damit den Storno-Indexplatz einer fremden Rechnung belegen.';

-- ----------------------------------------------------------------------------
-- 3 — Der Unique-Index bleibt global, und das ist jetzt richtig
-- ----------------------------------------------------------------------------
-- Ihn zusätzlich auf (organization_id, cancels_invoice_id) zu ziehen, wäre
-- schwächer: Der FK nagelt den Mandanten des Ziels bereits fest, zwei Zeilen mit
-- demselben `cancels_invoice_id` liegen also zwangsläufig im selben Mandanten.
-- Global gelesen sagt der Index damit genau die fachliche Regel aus 010 —
-- höchstens ein festgeschriebener Gegenbeleg je Original, überhaupt.
