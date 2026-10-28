-- Review 02.10.2026, Befund B5: Entwurf speichern in einer Transaktion
--
-- `updateDraft` schrieb den Kopf samt Summen in einem Request und ersetzte die
-- Positionen in einem zweiten (`replace_invoice_items`). Scheiterte der zweite,
-- stand ein Entwurf mit neuen Kopfsummen und alten Positionen da —
-- `assert_invoice_totals` fing das erst beim Festschreiben ab, Liste und
-- Umsatz zeigten bis dahin falsche Werte.
--
-- `update_invoice_draft` macht beides in einem Aufruf und damit in einer
-- Transaktion. SECURITY INVOKER: RLS, Unveraenderbarkeits-Trigger und
-- Karenzsperre greifen wie beim direkten Update.
--
-- Der Kopf kommt als JSON in der Form von `invoiceRow` (src/lib/invoice/rows.ts)
-- und wird ueber den Zeilentyp gelesen — Typen und Laengen prueft damit die
-- Tabelle selbst. Gesetzt werden genau die Spalten, die `invoiceRow` kennt;
-- Nummer, Status, Storno-Bezuege und Zeitstempel sind nicht erreichbar.
--
-- `deleteDrafts` braucht keine Funktion: `invoice_items.invoice_id` hat
-- `on delete cascade`, das Loeschen der Koepfe nimmt die Positionen in
-- derselben Anweisung mit (siehe actions.ts).

create function public.update_invoice_draft(
  p_invoice_id      uuid,
  p_organization_id uuid,
  p_head            jsonb,
  p_items           jsonb
)
returns boolean
language plpgsql
set search_path = ''
as $$
declare
  r public.invoices;
begin
  if p_head is null or jsonb_typeof(p_head) <> 'object' then
    raise exception 'update_invoice_draft: p_head muss ein JSON-Objekt sein' using errcode = '22023';
  end if;

  r := jsonb_populate_record(null::public.invoices, p_head);

  update public.invoices i
     set document_type       = r.document_type,
         currency            = r.currency,
         issue_date          = r.issue_date,
         service_date        = r.service_date,
         buyer_reference     = r.buyer_reference,
         notes               = r.notes,
         buyer_name          = r.buyer_name,
         buyer_address_line1 = r.buyer_address_line1,
         buyer_address_line2 = r.buyer_address_line2,
         buyer_postal_code   = r.buyer_postal_code,
         buyer_city          = r.buyer_city,
         buyer_country_code  = r.buyer_country_code,
         buyer_vat_id        = r.buyer_vat_id,
         buyer_email         = r.buyer_email,
         total_net           = r.total_net,
         total_tax           = r.total_tax,
         total_gross         = r.total_gross,
         tax_breakdown       = r.tax_breakdown,
         is_small_business   = r.is_small_business,
         small_business_note = r.small_business_note,
         output_mode         = r.output_mode
   where i.id = p_invoice_id
     and i.organization_id = p_organization_id
     and i.status = 'draft';

  -- Kein Treffer: fremd, geloescht oder schon festgeschrieben. Die Positionen
  -- bleiben dann unberuehrt.
  if not found then
    return false;
  end if;

  perform public.replace_invoice_items(p_invoice_id, p_items);
  return true;
end;
$$;
comment on function public.update_invoice_draft(uuid, uuid, jsonb, jsonb) is
  'Review B5: Kopf und Positionen eines Entwurfs in einer Transaktion speichern. SECURITY INVOKER, nur Entwuerfe. false = kein Entwurf dieses Mandanten.';

revoke execute on function public.update_invoice_draft(uuid, uuid, jsonb, jsonb) from public, anon;
grant  execute on function public.update_invoice_draft(uuid, uuid, jsonb, jsonb) to authenticated;
