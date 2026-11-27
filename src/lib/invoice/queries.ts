import { createClient } from "@/lib/supabase/server";
import type { FormInvoiceInput } from "@/lib/invoice/adapters/form";
import type { ExportTarget } from "@/lib/invoice/export";
import { PAGE_SIZE, type InvoiceFilter, type StatusKey } from "@/lib/invoice/filters";
import { toGermanDecimalInput } from "@/lib/invoice/format";
import type { Tables } from "@/lib/supabase/types";

/**
 * Lesezugriffe auf Rechnungen. Server-only (`createClient` liest Cookies).
 *
 * Jede Abfrage filtert zusaetzlich zur RLS explizit auf die `organization_id`.
 * Die RLS allein wuerde reichen — aber ein vergessener Filter waere dann nur
 * eine Policy von einem Datenleck entfernt.
 */

export type DraftWithItems = {
  invoice: Tables<"invoices">;
  items: Tables<"invoice_items">[];
};

export async function getDraft(
  invoiceId: string,
  organizationId: string,
): Promise<DraftWithItems | null> {
  const supabase = await createClient();

  const { data: invoice, error } = await supabase
    .from("invoices")
    .select("*")
    .eq("id", invoiceId)
    .eq("organization_id", organizationId)
    .maybeSingle();

  if (error || !invoice) return null;

  const { data: items } = await supabase
    .from("invoice_items")
    .select("*")
    .eq("invoice_id", invoiceId)
    .order("position", { ascending: true });

  return { invoice, items: items ?? [] };
}

// ---------------------------------------------------------------------------
// Rechnungsliste (Spec 09)
// ---------------------------------------------------------------------------

/**
 * Die Spalten, die die Tabelle wirklich braucht — nicht `*`.
 *
 * Eine Rechnungszeile traegt Adresse, Notizen und den Verkaeufer-Snapshot; das
 * sind PII, die in einer Liste nichts zu suchen haben und ueber 50 Zeilen auch
 * spuerbar Bytes kosten. Die Detailansicht laedt die volle Zeile.
 */
const LIST_COLUMNS =
  "id, number, buyer_name, issue_date, total_gross, status, document_type, artifact_pdf_path, artifact_xml_path" as const;

export type InvoiceListRow = Pick<
  Tables<"invoices">,
  | "id"
  | "number"
  | "buyer_name"
  | "issue_date"
  | "total_gross"
  | "status"
  | "document_type"
  | "artifact_pdf_path"
  | "artifact_xml_path"
>;

export type InvoicePage = {
  rows: InvoiceListRow[];
  /** Zeilen im aktiven Filter insgesamt — inklusive Entwuerfen. */
  total: number;
  page: number;
  pageCount: number;
};

/**
 * `%` und `_` im Suchbegriff sind Zeichen, keine Platzhalter.
 *
 * Ohne diese Maskierung wuerde eine Suche nach "%" jede Zeile treffen. Der
 * Backslash ist das Default-Escape von LIKE/ILIKE in Postgres.
 */
function likePattern(search: string): string {
  const escaped = search.replace(/\\/g, "\\\\").replace(/[%_]/g, (char) => `\\${char}`);
  return `%${escaped}%`;
}

/**
 * Ein Wert fuer die PostgREST-`or`-Syntax.
 *
 * Innerhalb von `or=(...)` sind Komma, Punkt und Klammern Trennzeichen. Ein
 * Suchbegriff wie "Muster, GmbH" wuerde die Bedingung sonst zerreissen —
 * PostgREST erlaubt dafuer doppelte Anfuehrungszeichen, in denen `"` und `\`
 * ihrerseits mit Backslash maskiert werden.
 */
function quoteForOr(value: string): string {
  return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/**
 * Status-Chips -> PostgREST-Bedingung.
 *
 * Die vier Anzeigezustaende ergeben sich aus **zwei** Spalten (siehe
 * `components/invoice/invoice-status.tsx`): Ein Storno-Beleg ist `finalized`
 * und trotzdem keine Rechnung. Dieselbe Abbildung steht in der Migration
 * `revenue_totals` — Tabelle und Kennzahlen muessen dieselbe Menge meinen,
 * sonst zaehlt die Kopfzeile etwas anderes, als darunter steht. Wer eine von
 * beiden aendert, aendert beide.
 */
const STATUS_CONDITION: Record<StatusKey, string> = {
  draft: "status.eq.draft",
  finalized: "and(status.eq.finalized,document_type.neq.384)",
  cancelled: "and(status.eq.cancelled,document_type.neq.384)",
  storno: "document_type.eq.384",
};

/**
 * Eine Seite der gefilterten Rechnungsliste.
 *
 * **Offset-Pagination**, bewusst nicht Keyset: Die Liste hat eine sichtbare
 * Seitenzahl und einen Gesamtzaehler, und beides braucht ohnehin ein
 * `count: exact`. Keyset waere schneller, kann aber weder "Seite 3 von 7"
 * anzeigen noch rueckwaerts springen. Die Datenmenge pro Mandant liegt in einer
 * Groessenordnung, in der der Unterschied nicht messbar ist — bei Bedarf ist
 * der Wechsel auf Keyset eine lokale Aenderung an dieser Funktion.
 */
export async function listInvoicePage(
  organizationId: string,
  filter: InvoiceFilter,
): Promise<InvoicePage> {
  const supabase = await createClient();

  let query = supabase
    .from("invoices")
    .select(LIST_COLUMNS, { count: "exact" })
    .eq("organization_id", organizationId)
    .gte("issue_date", filter.from)
    .lte("issue_date", filter.to);

  if (filter.statuses.length > 0) {
    query = query.or(filter.statuses.map((key) => STATUS_CONDITION[key]).join(","));
  }

  if (filter.search !== "") {
    const pattern = quoteForOr(likePattern(filter.search));
    query = query.or(`number.ilike.${pattern},buyer_name.ilike.${pattern}`);
  }

  const offset = (filter.page - 1) * PAGE_SIZE;

  const { data, count, error } = await query
    // `issue_date` ist der fachliche Ordnungsbegriff (013). `created_at` und
    // `id` haengen nur an, damit die Reihenfolge bei gleichem Datum stabil ist
    // — sonst wandern Zeilen zwischen zwei Seiten hin und her.
    .order("issue_date", { ascending: false })
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .range(offset, offset + PAGE_SIZE - 1);

  const total = error ? 0 : (count ?? 0);

  return {
    rows: error ? [] : (data ?? []),
    total,
    page: filter.page,
    pageCount: Math.max(1, Math.ceil(total / PAGE_SIZE)),
  };
}

/**
 * Die letzten Rechnungen fuer das Dashboard (Spec 12).
 *
 * Bewusst **kein** Aufruf von `listInvoicePage` mit `PAGE_SIZE = 8`: Die Liste
 * traegt Filter, Suche und Seitenzahlen, das Dashboard zeigt schlicht die
 * juengsten Zeilen ueber alle Zeitraeume. Entwuerfe sind dabei — sie sind kein
 * Umsatz, aber genau das, woran der Nutzer morgens weiterarbeitet (017).
 *
 * Dieselbe Sortierung wie die Liste, damit "die letzten acht" hier und dort
 * dieselben acht sind.
 */
export async function listRecentInvoices(
  organizationId: string,
  limit: number,
): Promise<InvoiceListRow[]> {
  const supabase = await createClient();

  const { data, error } = await supabase
    .from("invoices")
    .select(LIST_COLUMNS)
    .eq("organization_id", organizationId)
    .order("issue_date", { ascending: false })
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit);

  // Review 03.09.2026, Befund S3: nicht zu einer leeren Liste glaetten.
  // Siehe `hasAnyInvoice` — dort steht die Begruendung.
  if (error) throw new Error("Die letzten Rechnungen konnten nicht geladen werden.");

  return data ?? [];
}

/**
 * Hat der Mandant ueberhaupt schon eine Rechnung — unabhaengig vom Filter?
 *
 * Entscheidet, welcher Empty State greift: der frische Account bekommt
 * "Erste Rechnung erstellen", ein leeres Filterergebnis bekommt den Hinweis auf
 * den Filter. Ohne diese Unterscheidung wuerde ein Nutzer mit 200 Rechnungen im
 * Vorjahr lesen, er habe noch keine.
 */
export async function hasAnyInvoice(organizationId: string): Promise<boolean> {
  const supabase = await createClient();

  const { count, error } = await supabase
    .from("invoices")
    .select("id", { count: "exact", head: true })
    .eq("organization_id", organizationId);

  // Review 03.09.2026, Befund S3.
  //
  // Bis hierher wurde `error` verschluckt: `count` blieb `null`, die Funktion
  // antwortete `false`, und das Dashboard zeigte einem Nutzer mit 200
  // Rechnungen "Noch keine Rechnungen. Erste Rechnung erstellen." Das ist
  // dieselbe Glaettung, die `lib/revenue/queries.ts` fuer die Betraege
  // ausdruecklich verwirft — hier wiegt sie schwerer, weil sie nicht eine
  // Kachel faelscht, sondern die ganze Seite gegen ihren Leerzustand
  // austauscht und dem Nutzer nahelegt, eine Rechnung ein zweites Mal zu
  // schreiben. Lieber sichtbar kein Ergebnis als unsichtbar ein falsches;
  // `(app)/error.tsx` faengt es ab.
  if (error) throw new Error("Der Rechnungsbestand konnte nicht geprüft werden.");

  return (count ?? 0) > 0;
}

// ---------------------------------------------------------------------------
// Export (Spec 09)
// ---------------------------------------------------------------------------

const EXPORT_COLUMNS =
  "id, number, issue_date, artifact_pdf_path, artifact_xml_path, output_mode" as const;

function toExportTarget(row: {
  id: string;
  number: string | null;
  issue_date: string;
  artifact_pdf_path: string | null;
  artifact_xml_path: string | null;
  output_mode: string;
}): ExportTarget {
  return {
    id: row.id,
    number: row.number,
    issueDate: row.issue_date,
    pdfPath: row.artifact_pdf_path,
    xmlPath: row.artifact_xml_path,
    outputMode: row.output_mode,
  };
}

/** Eine einzelne Rechnung fuer den Download — ohne Profil und Positionen. */
export async function getExportTarget(
  invoiceId: string,
  organizationId: string,
): Promise<ExportTarget | null> {
  const supabase = await createClient();

  const { data } = await supabase
    .from("invoices")
    .select(EXPORT_COLUMNS)
    .eq("id", invoiceId)
    .eq("organization_id", organizationId)
    .maybeSingle();

  return data ? toExportTarget(data) : null;
}

/**
 * Die auswaehlbaren Rechnungen einer Sammel-Anforderung.
 *
 * `status <> 'draft'` ist hier die eigentliche Aussage: Ein Entwurf hat keine
 * Artefakte, weil er nie festgeschrieben wurde. Die Oberflaeche laesst ihn
 * deshalb gar nicht erst in die Download-Auswahl — dass er hier trotzdem
 * herausfaellt, ist die zweite Haelfte derselben Regel und kein Doppel:
 * `ids` kommt aus einem POST und damit aus dem Netz, nicht aus der Tabelle.
 *
 * Die Reihenfolge folgt der Liste (neueste zuerst), damit das Archiv so
 * aussieht wie die Auswahl, aus der es entstanden ist.
 */
export async function listExportTargets(
  organizationId: string,
  ids: string[],
): Promise<ExportTarget[]> {
  if (ids.length === 0) return [];

  const supabase = await createClient();

  const { data } = await supabase
    .from("invoices")
    .select(EXPORT_COLUMNS)
    .eq("organization_id", organizationId)
    .neq("status", "draft")
    .in("id", ids)
    .order("issue_date", { ascending: false })
    .order("created_at", { ascending: false });

  return (data ?? []).map(toExportTarget);
}

export type RelatedInvoice = { id: string; number: string | null; issueDate: string };

/**
 * Die Gegenseite einer Storno-Beziehung (Spec 08).
 *
 * Eine Rechnung zeigt entweder auf ihren Storno (`cancelled_by_invoice_id`)
 * oder — als Storno — auf ihr Original (`cancels_invoice_id`). Beides zugleich
 * gibt es nicht: Ein Storno-Beleg wird nicht seinerseits storniert. Deshalb
 * eine Funktion mit einem Ergebnis und nicht zwei Abfragen.
 */
export async function getRelatedInvoice(
  invoice: Tables<"invoices">,
  organizationId: string,
): Promise<RelatedInvoice | null> {
  const relatedId = invoice.cancels_invoice_id ?? invoice.cancelled_by_invoice_id;
  if (!relatedId) return null;

  const supabase = await createClient();

  const { data } = await supabase
    .from("invoices")
    .select("id, number, issue_date")
    .eq("id", relatedId)
    .eq("organization_id", organizationId)
    .maybeSingle();

  return data ? { id: data.id, number: data.number, issueDate: data.issue_date } : null;
}

/**
 * Gespeicherte Zeile -> Formular-Rohwerte.
 *
 * Die Gegenrichtung zum Adapter. Betraege kommen als `numeric` aus PostgREST
 * und damit in JS bereits als `number` an — sie werden hier nur noch zu String
 * mit Dezimalkomma gemacht (wie eingegeben), nicht gerechnet. Der Wert stammt aus der DB, ist dort mit voller
 * Praezision abgelegt und geht unveraendert zurueck ins Feld.
 */
export function draftToFormInput(draft: DraftWithItems): FormInvoiceInput {
  const { invoice, items } = draft;

  return {
    issueDate: invoice.issue_date,
    serviceDate: invoice.service_date ?? "",
    buyerReference: invoice.buyer_reference ?? "",
    notes: invoice.notes ?? "",
    buyerName: invoice.buyer_name ?? "",
    buyerAddressLine1: invoice.buyer_address_line1 ?? "",
    buyerAddressLine2: invoice.buyer_address_line2 ?? "",
    buyerPostalCode: invoice.buyer_postal_code ?? "",
    buyerCity: invoice.buyer_city ?? "",
    buyerCountryCode: invoice.buyer_country_code,
    buyerVatId: invoice.buyer_vat_id ?? "",
    buyerEmail: invoice.buyer_email ?? "",
    outputMode: invoice.output_mode,
    lines: items.map((item) => ({
      description: item.description,
      quantity: toGermanDecimalInput(item.quantity),
      unitPrice: toGermanDecimalInput(item.unit_price),
      taxRate: toGermanDecimalInput(item.tax_rate),
      unitCode: item.unit_code,
    })),
  };
}
