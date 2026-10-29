"use server";

import { refresh } from "next/cache";

import { getSessionUser } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { getActiveOrg } from "@/lib/tenant/active-org";
import { accountNumberSchema, datevSettingsSchema } from "@/lib/incoming/datev/types";
import { MANUAL_BOOKING_REASONS, type ManualBookingReason } from "@/lib/incoming/labels";

/**
 * Einstellungen und Kontierung des DATEV-Exports (Spec 22). Die Regeln stehen
 * in der Datenbank (CHECKs, RLS, Guard ab `exported`); hier wird vorab nur
 * validiert, damit der Nutzer eine lesbare Meldung bekommt.
 */

export type DatevActionState = {
  status: "idle" | "success" | "error";
  message: string | null;
  /**
   * Die eingereichten Rohwerte, nur im Fehlerfall gesetzt. React setzt das
   * Formular nach der Action zurueck — ohne sie waeren alle Eingaben nach
   * einem einzigen Validierungsfehler weg (wie `ProfileFormState.values`).
   */
  values?: Record<string, string>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function context(): Promise<
  { supabase: Awaited<ReturnType<typeof createClient>>; organizationId: string } | DatevActionState
> {
  const user = await getSessionUser();
  const activeOrg = await getActiveOrg();
  if (!user || !activeOrg) {
    return { status: "error", message: "Nicht angemeldet. Bitte neu anmelden und erneut versuchen." };
  }
  return { supabase: await createClient(), organizationId: activeOrg.id };
}

function text(formData: FormData, field: string): string {
  const value = formData.get(field);
  return typeof value === "string" ? value.trim() : "";
}

function idFrom(formData: FormData, field: string): string | null {
  const value = text(formData, field);
  return UUID.test(value) ? value : null;
}

/** Leer → `null` (kein Wert), sonst validierte Kontonummer oder Fehler. */
function optionalAccount(formData: FormData, field: string): string | null | undefined {
  const value = text(formData, field);
  if (value === "") return null;
  const parsed = accountNumberSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

function guardMessage(message: string | undefined): string {
  if (message?.includes("exportierten")) return "Der Beleg ist bereits exportiert; seine Kontierung ist festgeschrieben.";
  return "Die Kontierung ließ sich nicht speichern.";
}

export async function saveDatevSettings(_prev: DatevActionState, formData: FormData): Promise<DatevActionState> {
  const ctx = await context();
  if ("status" in ctx) return ctx;

  const raw = {
    consultantNumber: text(formData, "consultantNumber"),
    clientNumber: text(formData, "clientNumber"),
    fiscalYearStart: text(formData, "fiscalYearStart"),
    glAccountLength: text(formData, "glAccountLength"),
    chartOfAccounts: text(formData, "chartOfAccounts"),
  };
  const parsed = datevSettingsSchema.safeParse(raw);
  if (!parsed.success) {
    return { status: "error", message: parsed.error.issues[0]?.message ?? "Bitte die Angaben prüfen.", values: raw };
  }

  const { error } = await ctx.supabase.from("datev_settings").upsert(
    {
      organization_id: ctx.organizationId,
      consultant_number: parsed.data.consultantNumber,
      client_number: parsed.data.clientNumber,
      fiscal_year_start: parsed.data.fiscalYearStart,
      gl_account_length: parsed.data.glAccountLength,
      chart_of_accounts: parsed.data.chartOfAccounts,
    },
    { onConflict: "organization_id" },
  );
  if (error) return { status: "error", message: "Die Einstellungen ließen sich nicht speichern.", values: raw };

  refresh();
  return { status: "success", message: "DATEV-Einstellungen gespeichert." };
}

/** Eingereichte Kontonummern, unveraendert — fuer die Vorbelegung nach einem Fehler. */
function accountValues(formData: FormData): Record<string, string> {
  return { creditorAccount: text(formData, "creditorAccount"), expenseAccount: text(formData, "expenseAccount") };
}

/** Standard-Kontierung eines Lieferanten. Beide Konten sind Pflicht. */
export async function saveSupplierAccounts(_prev: DatevActionState, formData: FormData): Promise<DatevActionState> {
  const ctx = await context();
  if ("status" in ctx) return ctx;

  const supplierId = idFrom(formData, "supplierId");
  if (!supplierId) return { status: "error", message: "Kein Lieferant ausgewählt." };

  const creditor = optionalAccount(formData, "creditorAccount");
  const expense = optionalAccount(formData, "expenseAccount");
  if (!creditor || !expense) {
    return {
      status: "error",
      message: "Bitte Kreditoren- und Aufwandskonto angeben (nur Ziffern, höchstens 9).",
      values: accountValues(formData),
    };
  }

  const { error } = await ctx.supabase.from("supplier_accounts").upsert(
    {
      supplier_id: supplierId,
      organization_id: ctx.organizationId,
      creditor_account: creditor,
      expense_account: expense,
    },
    { onConflict: "supplier_id" },
  );
  if (error) {
    return { status: "error", message: "Die Kontierung des Lieferanten ließ sich nicht speichern.", values: accountValues(formData) };
  }

  refresh();
  return { status: "success", message: "Standard-Kontierung des Lieferanten gespeichert." };
}

/**
 * Abweichende Kontierung einer Rechnung. Beide Felder leer → die Abweichung
 * wird entfernt, es gilt wieder der Standard des Lieferanten.
 */
export async function saveInvoiceAccounts(_prev: DatevActionState, formData: FormData): Promise<DatevActionState> {
  const ctx = await context();
  if ("status" in ctx) return ctx;

  const invoiceId = idFrom(formData, "invoiceId");
  if (!invoiceId) return { status: "error", message: "Kein Beleg ausgewählt." };

  const creditor = optionalAccount(formData, "creditorAccount");
  const expense = optionalAccount(formData, "expenseAccount");
  if (creditor === undefined || expense === undefined) {
    return { status: "error", message: "Kontonummern bestehen nur aus Ziffern (höchstens 9).", values: accountValues(formData) };
  }

  if (creditor === null && expense === null) {
    const { error } = await ctx.supabase
      .from("incoming_invoice_accounts")
      .delete()
      .eq("incoming_invoice_id", invoiceId)
      .eq("organization_id", ctx.organizationId);
    if (error) return { status: "error", message: guardMessage(error.message) };
    refresh();
    return { status: "success", message: "Abweichung entfernt — es gilt die Kontierung des Lieferanten." };
  }

  const { error } = await ctx.supabase.from("incoming_invoice_accounts").upsert(
    {
      incoming_invoice_id: invoiceId,
      organization_id: ctx.organizationId,
      creditor_account: creditor,
      expense_account: expense,
    },
    { onConflict: "incoming_invoice_id" },
  );
  if (error) return { status: "error", message: guardMessage(error.message), values: accountValues(formData) };

  refresh();
  return { status: "success", message: "Kontierung dieser Rechnung gespeichert." };
}

/**
 * Beleg ausserhalb des Exports gebucht (Review Spec 22, L4). Endgueltig: Die
 * Datenbank schliesst ihn danach vom Export aus und friert seinen Status ein;
 * wer und wann setzt sie selbst.
 */
export async function bookOutsideExport(_prev: DatevActionState, formData: FormData): Promise<DatevActionState> {
  const ctx = await context();
  if ("status" in ctx) return ctx;

  const invoiceId = idFrom(formData, "invoiceId");
  if (!invoiceId) return { status: "error", message: "Kein Beleg ausgewählt." };

  const reason = text(formData, "reason");
  if (!(MANUAL_BOOKING_REASONS as readonly string[]).includes(reason)) {
    return { status: "error", message: "Bitte einen Grund wählen." };
  }
  const note = text(formData, "note");
  if (note.length === 0 || note.length > 1000) {
    return { status: "error", message: "Bitte kurz erläutern, wo und wie gebucht wurde (höchstens 1000 Zeichen)." };
  }

  const { error } = await ctx.supabase.from("incoming_invoice_manual_bookings").insert({
    incoming_invoice_id: invoiceId,
    organization_id: ctx.organizationId,
    reason: reason as ManualBookingReason,
    note,
  });
  if (error) {
    if (error.code === "23505") return { status: "error", message: "Der Beleg ist bereits als außerhalb des Exports gebucht vermerkt." };
    return { status: "error", message: "Nur ein freigegebener, nicht exportierter Beleg lässt sich so vermerken." };
  }

  refresh();
  return { status: "success", message: "Vermerkt: außerhalb des Exports gebucht. Der Beleg wird nicht mehr exportiert." };
}
