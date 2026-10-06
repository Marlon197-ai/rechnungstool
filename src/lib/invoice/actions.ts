"use server";

import { redirect } from "next/navigation";
import { refresh } from "next/cache";

import { createClient } from "@/lib/supabase/server";
import { getActiveOrg } from "@/lib/tenant/active-org";
import {
  formDataToInput,
  formToDraft,
  type FormInvoiceInput,
} from "@/lib/invoice/adapters/form";
import { invoiceDraftSchema, type InvoiceDraft } from "@/lib/invoice/draft/schema";
import { MAX_AMOUNT, isAmountInRange, toDecimal } from "@/lib/invoice/money";
import { calculateTotals, type InvoiceTotals } from "@/lib/invoice/tax/engine";
import { invoiceRow, itemRows } from "@/lib/invoice/rows";
import type { InvoiceFormState } from "@/lib/invoice/state";
import type { Tables } from "@/lib/supabase/types";

/**
 * Persistenz der Rechnungsentwuerfe.
 *
 * Zwei Dinge sind hier nicht verhandelbar:
 *
 *  1. **Der Server rechnet neu.** Die Betraege aus dem Client werden nicht
 *     einmal gelesen — das Formular schickt nur Menge, Einzelpreis und Satz.
 *     Die Live-Summen im Browser sind reine Anzeige.
 *  2. **Der Mandant wird server-seitig aufgeloest**, nicht aus dem Formular
 *     genommen, und jede Abfrage filtert zusaetzlich zur RLS explizit auf ihn
 *     (Defense in Depth, Next.js Data-Security-Guide). Server Actions sind per
 *     POST direkt erreichbar, nicht nur ueber die eigene UI.
 */

type Resolved = {
  supabase: Awaited<ReturnType<typeof createClient>>;
  organizationId: string;
  profile: Tables<"profiles">;
};

/** Authentifizierung + Mandant + Profil in einem Schritt. */
async function resolveContext(): Promise<Resolved | InvoiceFormState> {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();

  if (!user) {
    return {
      status: "error",
      message: "Nicht angemeldet. Bitte neu anmelden und erneut speichern.",
    };
  }

  const activeOrg = await getActiveOrg();

  if (!activeOrg) {
    return {
      status: "error",
      message:
        "Kein Mandant aktiv. Bitte die Seite neu laden — ohne Mandant lässt sich keine Rechnung anlegen.",
    };
  }

  const { data: profile, error } = await supabase
    .from("profiles")
    .select("*")
    .eq("organization_id", activeOrg.id)
    .maybeSingle();

  if (error || !profile) {
    return {
      status: "error",
      message:
        "Zu diesem Mandanten existiert kein Profil. Bitte die Seite neu laden.",
    };
  }

  return { supabase, organizationId: activeOrg.id, profile };
}

function isFormState(value: Resolved | InvoiceFormState): value is InvoiceFormState {
  return "status" in value;
}

/**
 * Ids kommen aus dem Netz, nicht aus der Tabelle.
 *
 * Ohne diese Pruefung landet ein beliebiger String in `.eq("id", …)` und Postgres
 * antwortet mit `22P02 invalid input syntax for type uuid` — beim Nutzer als
 * "Bitte erneut versuchen", was hier schlicht falsch waere.
 */
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

/**
 * Positionen einer Rechnung in **einer** Transaktion ersetzen.
 *
 * Vorher standen hier ein `delete` und ein `insert` als getrennte Aufrufe.
 * Scheiterte der zweite, blieb ein Entwurf mit Summen und ohne Positionen
 * stehen — beim Anlegen fing das die Kompensation ab, beim Bearbeiten nichts.
 */
async function replaceItems(
  supabase: Resolved["supabase"],
  invoiceId: string,
  draft: InvoiceDraft,
  totals: InvoiceTotals,
): Promise<boolean> {
  const { error } = await supabase.rpc("replace_invoice_items", {
    p_invoice_id: invoiceId,
    p_items: itemRows(invoiceId, draft, totals),
  });

  return !error;
}

/**
 * Normalisieren -> validieren -> rechnen.
 *
 * Gibt entweder den geprueften Draft mit seinen Summen zurueck oder einen
 * Formularzustand mit Feldfehlern. Der Pfad ist fuer Anlegen und Bearbeiten
 * derselbe, damit die beiden nicht auseinanderlaufen koennen.
 */
function buildDraft(
  input: FormInvoiceInput,
  profile: Tables<"profiles">,
): { draft: InvoiceDraft; totals: InvoiceTotals } | InvoiceFormState {
  const parsed = invoiceDraftSchema.safeParse(formToDraft(input, profile));

  if (!parsed.success) {
    const fieldErrors: Record<string, string> = {};

    for (const issue of parsed.error.issues) {
      // zod-Pfad -> Formularfeldname. ["lines", 0, "quantity"] wird zu
      // "lines[0].quantity", ["buyer","name"] zu "buyerName".
      const key = fieldNameFromPath(issue.path);
      if (key && !(key in fieldErrors)) fieldErrors[key] = issue.message;
    }

    return {
      status: "error",
      message:
        Object.keys(fieldErrors).length > 0
          ? "Bitte die markierten Felder korrigieren."
          : "Die Rechnung ist unvollständig. Bitte die Eingaben prüfen.",
      fieldErrors,
      values: input,
    };
  }

  const totals = calculateTotals(parsed.data);

  // Jede Position kann fuer sich im Rahmen liegen und die Summe trotzdem aus der
  // Spalte laufen (`numeric(14,2)`). Das Draft-Schema kann das nicht sehen — es
  // kennt keine Summen, und das soll so bleiben. Also hier, unmittelbar nachdem
  // sie entstanden sind, und mit einer Meldung statt eines Overflows aus Postgres.
  if (!isAmountInRange(toDecimal(totals.grandTotal))) {
    return {
      status: "error",
      message: `Die Rechnungssumme überschreitet den zulässigen Höchstbetrag (${MAX_AMOUNT} €).`,
      values: input,
    };
  }

  return { draft: parsed.data, totals };
}

function fieldNameFromPath(path: readonly PropertyKey[]): string | null {
  if (path.length === 0) return null;

  const [head, ...rest] = path;

  if (head === "lines") {
    const [index, field] = rest;
    if (typeof index === "number" && typeof field === "string") {
      return `lines[${index}].${field}`;
    }
    return "lines";
  }

  if (head === "buyer" && typeof rest[0] === "string") {
    return `buyer${rest[0][0].toUpperCase()}${rest[0].slice(1)}`;
  }

  return typeof head === "string" ? head : null;
}

// ---------------------------------------------------------------------------

export async function createDraft(
  _prev: InvoiceFormState,
  formData: FormData,
): Promise<InvoiceFormState> {
  const context = await resolveContext();
  if (isFormState(context)) return context;

  const input = formDataToInput(formData);
  const built = buildDraft(input, context.profile);
  if ("status" in built) return built;

  const { draft, totals } = built;

  const { data: invoice, error } = await context.supabase
    .from("invoices")
    .insert({
      organization_id: context.organizationId,
      status: "draft",
      // Keine Nummer und kein finalized_at — die Vergabe passiert erst beim
      // Finalisieren (rules/invoicing.md), und der DB-Check
      // invoices_draft_unnumbered wuerde alles andere ohnehin abweisen.
      ...invoiceRow(draft, totals),
    })
    .select("id")
    .single();

  if (error || !invoice) {
    return {
      status: "error",
      message: "Der Entwurf konnte nicht angelegt werden. Bitte erneut versuchen.",
      values: input,
    };
  }

  if (!(await replaceItems(context.supabase, invoice.id, draft, totals))) {
    // Die Positionen selbst kommen atomar; scheitert der Aufruf trotzdem, bliebe
    // sonst eine Rechnung ohne Positionen stehen. Ein Entwurf ist loeschbar, die
    // Kompensation ist also zulaessig.
    await context.supabase.from("invoices").delete().eq("id", invoice.id);

    return {
      status: "error",
      message: "Die Positionen konnten nicht gespeichert werden. Bitte erneut versuchen.",
      values: input,
    };
  }

  redirect(`/rechnungen/${invoice.id}`);
}

export async function updateDraft(
  _prev: InvoiceFormState,
  formData: FormData,
): Promise<InvoiceFormState> {
  const context = await resolveContext();
  if (isFormState(context)) return context;

  const invoiceId = formData.get("invoiceId");
  if (!isUuid(invoiceId)) {
    return { status: "error", message: "Kein Entwurf ausgewählt." };
  }

  const input = formDataToInput(formData);
  const built = buildDraft(input, context.profile);
  if ("status" in built) return built;

  const { draft, totals } = built;

  const { data: updated, error } = await context.supabase
    .from("invoices")
    .update(invoiceRow(draft, totals))
    .eq("id", invoiceId)
    .eq("organization_id", context.organizationId)
    // Nur Entwuerfe. Die Unveraenderbarkeit haelt ohnehin der DB-Trigger, aber
    // ein 42501 aus dem Trigger ist keine Fehlermeldung fuer den Nutzer.
    .eq("status", "draft")
    .select("id")
    .maybeSingle();

  if (error) {
    return {
      status: "error",
      message: "Der Entwurf konnte nicht gespeichert werden. Bitte erneut versuchen.",
      values: input,
    };
  }

  if (!updated) {
    return {
      status: "error",
      message:
        "Dieser Entwurf existiert nicht mehr oder ist bereits finalisiert. Finalisierte Rechnungen sind unveränderbar.",
      values: input,
    };
  }

  // Positionen komplett ersetzen statt zeilenweise abzugleichen: der Editor
  // erlaubt Umsortieren und Entfernen, ein Diff waere aufwendiger und
  // fehleranfaelliger als ein Neuaufbau. Loeschen und Neuanlegen liegen in
  // *einer* Transaktion (`replace_invoice_items`) — sonst kann ein Fehlschlag
  // auf halbem Weg einen Entwurf ohne Positionen hinterlassen.
  if (!(await replaceItems(context.supabase, invoiceId, draft, totals))) {
    return {
      status: "error",
      message: "Die Positionen konnten nicht gespeichert werden. Bitte erneut versuchen.",
      values: input,
    };
  }

  refresh();

  return { status: "success", message: "Entwurf gespeichert." };
}

/**
 * Import bestaetigen (Spec 11): geprueftes Extraktionsergebnis -> Entwurf.
 *
 * **Warum diese Action hier steht und nicht bei den Import-Modulen.** Was sie
 * tut, ist zu neun Zehnteln `createDraft`: Sie nimmt Formularwerte, validiert
 * sie, laesst den **Server** die Betraege neu rechnen und legt einen Entwurf
 * an. Laege sie woanders, gaebe es einen zweiten Ort, an dem eine Rechnung
 * entsteht — und damit einen zweiten Ort, an dem sich die Rundung, die
 * Kleinunternehmer-Ableitung oder die Nummernvergabe unterscheiden koennten.
 * Der Import-Teil ist der kleinere: den Job als `confirmed` markieren und ihn
 * mit der Rechnung verknuepfen.
 *
 * Der Weg des Extraktionsergebnisses hierher fuehrt ueber
 * `extractionToFormInput` (Datei-Adapter, guidelines 002) in das Formular —
 * hier kommen also **Nutzereingaben** an, keine Modellausgabe. Genau deshalb
 * ist es richtig, dass sie dieselbe Bahn nehmen wie das Formular.
 *
 * **Reihenfolge:** erst die Rechnung, dann der Job. Bricht es zwischendrin ab,
 * steht ein Entwurf ohne Job-Verknuepfung da — sichtbar, loeschbar und ohne
 * Schaden. Andersherum waere der Job `confirmed` ohne Rechnung, und der Nutzer
 * haette weder Entwurf noch die Moeglichkeit, es erneut zu versuchen.
 */
export async function confirmImport(
  _prev: InvoiceFormState,
  formData: FormData,
): Promise<InvoiceFormState> {
  const context = await resolveContext();
  if (isFormState(context)) return context;

  const jobId = formData.get("jobId");
  if (!isUuid(jobId)) {
    return { status: "error", message: "Kein Import ausgewählt." };
  }

  // Zusaetzlich zur RLS explizit auf den Mandanten filtern (Defense in Depth).
  const { data: job } = await context.supabase
    .from("import_jobs")
    .select("id, status, invoice_id")
    .eq("id", jobId)
    .eq("organization_id", context.organizationId)
    // Nur Ausgangs-Importe werden zu Entwuerfen (guidelines 027).
    .eq("kind", "outgoing_draft")
    .maybeSingle();

  if (!job) {
    return { status: "error", message: "Dieser Import existiert nicht." };
  }

  // Idempotenz (`rules/security.md`): Ein zweiter Aufruf legt keine zweite
  // Rechnung an, sondern fuehrt zu derselben. Ohne diese Abzweigung wuerde ein
  // doppelter Klick — oder ein Reload nach dem Absenden — den Beleg
  // verdoppeln.
  if (job.status === "confirmed" && job.invoice_id) {
    redirect(`/rechnungen/${job.invoice_id}`);
  }

  if (job.status !== "extracted") {
    return {
      status: "error",
      message:
        "Dieser Import ist noch nicht ausgewertet oder bereits übernommen. Bitte die Seite neu laden.",
    };
  }

  const input = formDataToInput(formData);
  const built = buildDraft(input, context.profile);
  if ("status" in built) return built;

  const { draft, totals } = built;

  const { data: invoice, error } = await context.supabase
    .from("invoices")
    .insert({
      organization_id: context.organizationId,
      status: "draft",
      ...invoiceRow(draft, totals),
    })
    .select("id")
    .single();

  if (error || !invoice) {
    return {
      status: "error",
      message: "Der Entwurf konnte nicht angelegt werden. Bitte erneut versuchen.",
      values: input,
    };
  }

  if (!(await replaceItems(context.supabase, invoice.id, draft, totals))) {
    await context.supabase.from("invoices").delete().eq("id", invoice.id);

    return {
      status: "error",
      message: "Die Positionen konnten nicht gespeichert werden. Bitte erneut versuchen.",
      values: input,
    };
  }

  // Nur aus `extracted` heraus — zwei gleichzeitige Bestaetigungen sollen nicht
  // zwei Rechnungen ergeben, von denen die zweite den Job ueberschreibt.
  //
  // **Das `.select()` ist die eigentliche Zusicherung** (Review 01.09.2026,
  // Befund S2). Ein UPDATE, das keine Zeile trifft, ist fuer PostgREST kein
  // Fehler: `error` bleibt `null`, und die Filterbedingung oben waere eine
  // Behauptung ohne Wirkung gewesen — der Verlierer des Rennens haette einen
  // zweiten Entwurf hinterlassen und den ohne Meldung als erfolgreich
  // gemeldet. Erst die zurueckgegebenen Zeilen machen den leeren Treffer
  // sichtbar.
  const { data: claimed, error: jobError } = await context.supabase
    .from("import_jobs")
    .update({ status: "confirmed", invoice_id: invoice.id })
    .eq("id", jobId)
    .eq("organization_id", context.organizationId)
    .eq("status", "extracted")
    .select("id");

  if (!jobError && claimed?.length === 0) {
    // Kein Treffer heisst: Der Job ist nicht mehr `extracted` — eine andere
    // Bestaetigung war schneller und hat ihren eigenen Entwurf angelegt.
    // Dieser hier gehoert zu niemandem und wird zurueckgenommen; ihn stehen zu
    // lassen hiesse, aus einem Import zwei Rechnungen zu machen.
    await context.supabase.from("invoices").delete().eq("id", invoice.id);

    return {
      status: "error",
      message:
        "Dieser Import wurde inzwischen bereits übernommen. Bitte die Seite neu laden.",
    };
  }

  if (jobError) {
    // Der Entwurf bleibt bestehen: Er ist gueltig, nur die Verknuepfung fehlt.
    // Ihn hier zu loeschen hiesse, dem Nutzer eine fertige Arbeit wegzunehmen,
    // weil ein Statusfeld gehakt hat.
    return {
      status: "error",
      message:
        "Der Entwurf wurde angelegt, der Import ließ sich aber nicht als übernommen markieren.",
      invoiceId: invoice.id,
      values: input,
    };
  }

  redirect(`/rechnungen/${invoice.id}`);
}

export type DeleteDraftsResult = {
  status: "success" | "error";
  deleted: number;
  message: string;
};

/**
 * Entwuerfe loeschen — einzeln und als Auswahl (Spec 09).
 *
 * Eine Funktion fuer beide Faelle: Der Einzelfall ist die Auswahl mit einem
 * Element. Zwei Actions waeren zwei Gelegenheiten, die Bedingung "nur
 * Entwuerfe" unterschiedlich zu formulieren.
 *
 * Entwuerfe sind frei loeschbar, finalisierte Rechnungen nie
 * (`rules/invoicing.md`). Diese Regel steht an drei Stellen, und das ist
 * Absicht: die Policy `invoice_delete` verlangt `status = 'draft'`, die
 * Abfrage unten filtert zusaetzlich darauf, und die Oberflaeche bietet die
 * Aktion nur fuer Entwuerfe an. Die Policy ist die verbindliche; die anderen
 * beiden sorgen dafuer, dass ein Fehlgriff eine Meldung ergibt und nicht ein
 * stilles Nichts.
 *
 * **Erst aufloesen, dann loeschen.** Die ids kommen aus der Auswahl im
 * Browser. Wuerde diese Funktion die Positionen ungefiltert loeschen, traefe
 * sie bei einer untergeschobenen finalisierten id den Immutability-Trigger —
 * und der wirft, statt nichts zu tun. Es werden deshalb zuerst die Zeilen
 * ermittelt, die wirklich Entwuerfe dieses Mandanten sind.
 */
export async function deleteDrafts(ids: string[]): Promise<DeleteDraftsResult> {
  const context = await resolveContext();
  if (isFormState(context)) {
    return {
      status: "error",
      deleted: 0,
      message: context.message ?? "Die Anmeldung ist abgelaufen. Bitte neu anmelden.",
    };
  }

  const requested = ids.filter(isUuid);
  if (requested.length === 0) {
    return { status: "error", deleted: 0, message: "Keine Entwürfe ausgewählt." };
  }

  const { data: drafts, error: lookupError } = await context.supabase
    .from("invoices")
    .select("id")
    .eq("organization_id", context.organizationId)
    .eq("status", "draft")
    .in("id", requested);

  if (lookupError) {
    return {
      status: "error",
      deleted: 0,
      message: "Die Auswahl konnte nicht geprüft werden. Bitte erneut versuchen.",
    };
  }

  const deletable = (drafts ?? []).map((row) => row.id);

  if (deletable.length === 0) {
    return {
      status: "error",
      deleted: 0,
      message:
        "Kein Entwurf in der Auswahl. Finalisierte Rechnungen sind unveränderbar und lassen sich nicht löschen.",
    };
  }

  const { error: itemsError } = await context.supabase
    .from("invoice_items")
    .delete()
    .in("invoice_id", deletable);

  if (itemsError) {
    return {
      status: "error",
      deleted: 0,
      message: "Die Positionen konnten nicht gelöscht werden. Bitte erneut versuchen.",
    };
  }

  const { data: removed, error } = await context.supabase
    .from("invoices")
    .delete()
    .eq("organization_id", context.organizationId)
    .eq("status", "draft")
    .in("id", deletable)
    .select("id");

  if (error) {
    return {
      status: "error",
      deleted: 0,
      message: "Die Entwürfe konnten nicht gelöscht werden. Bitte erneut versuchen.",
    };
  }

  const deleted = removed?.length ?? 0;
  const skipped = requested.length - deleted;

  refresh();

  return {
    status: "success",
    deleted,
    message:
      skipped > 0
        ? `${countLabel(deleted)} gelöscht. ${skipped} Auswahl${skipped === 1 ? "" : "en"} übersprungen — nur Entwürfe sind löschbar.`
        : `${countLabel(deleted)} gelöscht.`,
  };
}

function countLabel(count: number): string {
  return count === 1 ? "1 Entwurf" : `${count} Entwürfe`;
}
