"use server";

import { refresh } from "next/cache";

import { getSessionUser } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/server";
import { getActiveOrg } from "@/lib/tenant/active-org";
import { recheckIncomingInvoice, validateIncomingInvoice } from "@/lib/incoming/stage";
import { toDecimal } from "@/lib/invoice/money";
import { numeric } from "@/lib/supabase/numeric";
import { checkRateLimit } from "@/lib/rate-limit";
import { REJECTION_REASONS, type RejectionReason } from "@/lib/incoming/labels";
import { reviewPayload, reviewToInvoice, reviewValuesSchema, type ReviewErrors } from "@/lib/incoming/review";
import { GateSecretMissingError, incomingChecksGateToken } from "@/lib/invoice/gate";

export type IncomingActionState = {
  status: "idle" | "success" | "error";
  message: string | null;
  /** Eingereichte Rohwerte im Fehlerfall — React setzt das Formular nach der Action zurueck. */
  values?: Record<string, string>;
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * KoSIT-Pruefung erneut anstossen (Spec 18) — z. B. nachdem der Container
 * nicht erreichbar war (`validator_unavailable`). Der Beleg wird nicht neu
 * gespeichert; nur die `validation`-Befunde werden ersetzt.
 */
export async function revalidateIncomingInvoice(
  _prev: IncomingActionState,
  formData: FormData,
): Promise<IncomingActionState> {
  const user = await getSessionUser();
  const activeOrg = await getActiveOrg();
  if (!user || !activeOrg) {
    return { status: "error", message: "Nicht angemeldet. Bitte neu anmelden und erneut versuchen." };
  }

  const invoiceId = formData.get("invoiceId");
  if (typeof invoiceId !== "string" || !UUID.test(invoiceId)) {
    return { status: "error", message: "Kein Beleg ausgewählt." };
  }

  const limit = await checkRateLimit("incoming-validate");
  if (!limit.allowed) {
    return {
      status: "error",
      message: `Zu viele Prüfläufe in kurzer Folge. Bitte in ${limit.retryAfterSeconds} Sekunden erneut versuchen.`,
    };
  }

  const supabase = await createClient();
  const result = await validateIncomingInvoice(supabase, invoiceId, activeOrg.id);

  if (result.error) return { status: "error", message: result.error };

  refresh();
  return { status: "success", message: "Die Prüfung wurde erneut ausgeführt." };
}

// ---------------------------------------------------------------------------
// Freigabe, Ablehnung, Quittung (Spec 20)
// ---------------------------------------------------------------------------
//
// Die Regeln stehen in der Datenbank (`guard_incoming_invoice`,
// `guard_incoming_finding`) und gelten genauso fuer einen direkten
// PostgREST-Aufruf. Diese Actions pruefen deshalb nichts vorab, was der Guard
// ohnehin entscheidet — sie uebersetzen nur seine Abweisung in eine Meldung.
// Eine zweite, eigene Pruefung hier koennte vom Guard abweichen und dem Nutzer
// etwas anderes sagen, als die Datenbank tut.


/** Die Meldungen des Guards (Spec 20), uebersetzt. Unbekannte → allgemeiner Text. */
function guardMessage(message: string | undefined): string {
  if (!message) return "Die Aktion wurde von der Datenbank abgewiesen.";
  if (message.includes("im Review noch nicht bestaetigt")) {
    return "Freigabe nicht möglich: Die vom Modell gelesenen Daten sind noch nicht im Review bestätigt. Bitte „Daten prüfen und bestätigen“.";
  }
  if (message.includes("offene Fehlerbefunde")) return "Freigabe nicht möglich: Es gibt offene Fehlerbefunde.";
  if (message.includes("Bestellung waere ueberfakturiert")) {
    return "Freigabe nicht möglich: Zusammen mit bereits freigegebenen Rechnungen wäre mehr berechnet als bestellt.";
  }
  if (message.includes("Formatpruefung (KoSIT) ist nicht gelaufen")) {
    return "Freigabe nicht möglich: Die Formatprüfung (KoSIT) ist noch nicht gelaufen. Bitte die Prüfung erneut ausführen.";
  }
  if (message.includes("nicht quittierte Warnungen")) return "Freigabe nicht möglich: Alle Warnungen müssen zuerst quittiert werden.";
  if (message.includes("Duplikat")) return "Freigabe nicht möglich: Der Beleg ist als Duplikat erkannt.";
  if (message.includes("nach der letzten Pruefung geaendert")) {
    return "Freigabe nicht möglich: Der Beleg wurde nach der letzten Prüfung geändert. Bitte die Prüfung erneut ausführen.";
  }
  if (message.includes("ausserhalb des Exports gebucht")) {
    return "Der Beleg ist als außerhalb des Exports gebucht vermerkt; sein Status ist endgültig.";
  }
  if (message.includes("unzulaessiger Statusuebergang")) return "Der Beleg ist in diesem Zustand nicht mehr änderbar.";
  return "Die Aktion wurde von der Datenbank abgewiesen.";
}

async function context(): Promise<
  { supabase: Awaited<ReturnType<typeof createClient>>; organizationId: string } | IncomingActionState
> {
  const user = await getSessionUser();
  const activeOrg = await getActiveOrg();
  if (!user || !activeOrg) {
    return { status: "error", message: "Nicht angemeldet. Bitte neu anmelden und erneut versuchen." };
  }
  return { supabase: await createClient(), organizationId: activeOrg.id };
}

function idFrom(formData: FormData, field: string): string | null {
  const value = formData.get(field);
  return typeof value === "string" && UUID.test(value) ? value : null;
}

export async function approveIncomingInvoice(
  _prev: IncomingActionState,
  formData: FormData,
): Promise<IncomingActionState> {
  const ctx = await context();
  if ("status" in ctx) return ctx;

  const invoiceId = idFrom(formData, "invoiceId");
  if (!invoiceId) return { status: "error", message: "Kein Beleg ausgewählt." };

  const { data, error } = await ctx.supabase
    .from("incoming_invoices")
    .update({ status: "approved" })
    .eq("id", invoiceId)
    .eq("organization_id", ctx.organizationId)
    .in("status", ["checked", "needs_review"])
    .select("id");

  if (error) return { status: "error", message: guardMessage(error.message) };
  if (!data || data.length === 0) {
    return { status: "error", message: "Der Beleg ist in diesem Zustand nicht freigebbar. Bitte die Seite neu laden." };
  }

  refresh();
  return { status: "success", message: "Der Beleg ist freigegeben." };
}

export async function rejectIncomingInvoice(
  _prev: IncomingActionState,
  formData: FormData,
): Promise<IncomingActionState> {
  const ctx = await context();
  if ("status" in ctx) return ctx;

  const invoiceId = idFrom(formData, "invoiceId");
  if (!invoiceId) return { status: "error", message: "Kein Beleg ausgewählt." };

  const reason = formData.get("reason");
  if (typeof reason !== "string" || !REJECTION_REASONS.includes(reason as RejectionReason)) {
    return { status: "error", message: "Bitte einen Ablehnungsgrund wählen." };
  }

  const rawNote = formData.get("note");
  const note = typeof rawNote === "string" ? rawNote.trim() : "";
  if (note.length > 1000) return { status: "error", message: "Die Erläuterung ist zu lang (max. 1000 Zeichen)." };
  if (reason === "other" && note === "") {
    return { status: "error", message: "Bei „Sonstiges“ ist eine Erläuterung Pflicht." };
  }

  const { data, error } = await ctx.supabase
    .from("incoming_invoices")
    .update({
      status: "rejected",
      rejection_reason: reason as RejectionReason,
      rejection_note: note === "" ? null : note,
    })
    .eq("id", invoiceId)
    .eq("organization_id", ctx.organizationId)
    .not("status", "in", "(rejected,exported)")
    .select("id");

  if (error) return { status: "error", message: guardMessage(error.message) };
  if (!data || data.length === 0) {
    return { status: "error", message: "Der Beleg ist in diesem Zustand nicht mehr ablehnbar. Bitte die Seite neu laden." };
  }

  refresh();
  return { status: "success", message: "Der Beleg ist abgelehnt." };
}

export async function acknowledgeIncomingFinding(
  _prev: IncomingActionState,
  formData: FormData,
): Promise<IncomingActionState> {
  const ctx = await context();
  if ("status" in ctx) return ctx;

  const findingId = idFrom(formData, "findingId");
  if (!findingId) return { status: "error", message: "Kein Befund ausgewählt." };

  // Wer und wann setzt der Guard selbst (`auth.uid()`, `now()`); der Wert hier
  // ist nur das Signal „quittieren".
  const { data, error } = await ctx.supabase
    .from("incoming_invoice_findings")
    .update({ acknowledged_at: new Date().toISOString() })
    .eq("id", findingId)
    .eq("organization_id", ctx.organizationId)
    .eq("severity", "warning")
    .is("acknowledged_at", null)
    .select("id");

  if (error) return { status: "error", message: guardMessage(error.message) };
  if (!data || data.length === 0) {
    return { status: "error", message: "Dieser Befund lässt sich nicht (mehr) quittieren." };
  }

  refresh();
  return { status: "success", message: "Quittiert." };
}

// ---------------------------------------------------------------------------
// Bestellabgleich (Spec 21)
// ---------------------------------------------------------------------------

/**
 * Zuordnung zu einer Bestellung manuell setzen (`purchaseOrderId`) oder
 * ausdruecklich loesen (leer). Danach laufen die Pruefungen neu — ohne KoSIT,
 * am Dokument hat sich nichts geaendert.
 *
 * Eine fremde Bestellung laesst sich auch hier nicht setzen: Der
 * zusammengesetzte Fremdschluessel `(purchase_order_id, organization_id)`
 * weist sie ab, egal was im Formular steht.
 */
export async function assignPurchaseOrder(
  _prev: IncomingActionState,
  formData: FormData,
): Promise<IncomingActionState> {
  const ctx = await context();
  if ("status" in ctx) return ctx;

  const invoiceId = idFrom(formData, "invoiceId");
  if (!invoiceId) return { status: "error", message: "Kein Beleg ausgewählt." };

  const raw = formData.get("purchaseOrderId");
  const purchaseOrderId = raw === "" || raw === null ? null : idFrom(formData, "purchaseOrderId");
  if (raw !== "" && raw !== null && !purchaseOrderId) {
    return { status: "error", message: "Ungültige Bestellung." };
  }

  const { data, error } = await ctx.supabase
    .from("incoming_invoices")
    .update({ purchase_order_id: purchaseOrderId, po_assignment: "manual" })
    .eq("id", invoiceId)
    .eq("organization_id", ctx.organizationId)
    .in("status", ["extracted", "checked", "needs_review"])
    .select("id");

  if (error) return { status: "error", message: "Die Zuordnung ließ sich nicht speichern." };
  if (!data || data.length === 0) {
    return { status: "error", message: "Der Beleg ist in diesem Zustand nicht mehr änderbar." };
  }

  const rechecked = await recheckIncomingInvoice(ctx.supabase, invoiceId, ctx.organizationId);
  refresh();

  if (rechecked.error) return { status: "error", message: `Zuordnung gespeichert, Prüfung fehlgeschlagen: ${rechecked.error}` };
  return {
    status: "success",
    message: purchaseOrderId ? "Bestellung zugeordnet, Prüfung erneut ausgeführt." : "Zuordnung gelöst, Prüfung erneut ausgeführt.",
  };
}

/** Prozent bzw. Euro aus dem Formular — Komma oder Punkt, nie `parseFloat`. */
function toleranceValue(formData: FormData, field: string, max: string): string | null {
  const raw = formData.get(field);
  if (typeof raw !== "string") return null;
  const value = raw.trim().replace(",", ".");
  if (!/^\d{1,10}(\.\d{1,4})?$/.test(value)) return null;
  return toDecimal(value).lessThanOrEqualTo(toDecimal(max)) ? value : null;
}

/** Toleranzen des Mandanten (Spec 21). Jede Aenderung protokolliert die Datenbank. */
export async function updatePurchaseOrderTolerances(
  _prev: IncomingActionState,
  formData: FormData,
): Promise<IncomingActionState> {
  const ctx = await context();
  if ("status" in ctx) return ctx;

  const raw = Object.fromEntries(
    ["priceRelative", "priceAbsolute", "quantityRelative"].map((field) => {
      const value = formData.get(field);
      return [field, typeof value === "string" ? value : ""];
    }),
  );
  const priceRelative = toleranceValue(formData, "priceRelative", "100");
  const priceAbsolute = toleranceValue(formData, "priceAbsolute", "1000000");
  const quantityRelative = toleranceValue(formData, "quantityRelative", "100");

  if (priceRelative === null || priceAbsolute === null || quantityRelative === null) {
    return {
      status: "error",
      message: "Bitte gültige Werte eingeben: Prozent zwischen 0 und 100, Betrag zwischen 0 und 1.000.000 €.",
      values: raw,
    };
  }
  if ((priceAbsolute.split(".")[1] ?? "").length > 2) {
    return { status: "error", message: "Der Betrag hat höchstens zwei Nachkommastellen.", values: raw };
  }

  const { error } = await ctx.supabase.from("purchase_order_tolerances").upsert(
    {
      organization_id: ctx.organizationId,
      price_relative: numeric(priceRelative),
      price_absolute: numeric(priceAbsolute),
      quantity_relative: numeric(quantityRelative),
    },
    { onConflict: "organization_id" },
  );

  if (error) return { status: "error", message: "Die Toleranzen ließen sich nicht speichern.", values: raw };

  refresh();
  return { status: "success", message: "Toleranzen gespeichert. Sie gelten ab der nächsten Prüfung." };
}

// ---------------------------------------------------------------------------
// Review (Spec 19)
// ---------------------------------------------------------------------------

export type IncomingReviewState = IncomingActionState & { errors?: ReviewErrors };

/**
 * Korrektur eines geschaetzten Belegs speichern und danach pruefen.
 *
 * Kein FormData: Das Formular hat Positionen und Steuergruppen, deren Zahl
 * der Nutzer veraendert. Die Werte kommen als Objekt — und sind bis
 * `reviewValuesSchema` trotzdem `unknown`.
 *
 * Die Regeln, *ob* gespeichert werden darf (nur `pdf_llm`, nur vor der
 * Freigabe, nur Mitglied, Positivliste der Felder), stehen in
 * `save_incoming_review` und gelten auch fuer einen direkten Aufruf. Hier wird
 * nur der Inhalt geprueft und die Abweisung uebersetzt.
 *
 * Danach laeuft die Pruefstufe (Spec 20) gegen den gespeicherten Stand — beim
 * ersten Speichern samt dem Vermerk „keine KoSIT-Pruefung moeglich". Erst
 * damit wird der Beleg freigebbar.
 */
export async function saveIncomingReview(invoiceId: string, rawValues: unknown): Promise<IncomingReviewState> {
  const user = await getSessionUser();
  const activeOrg = await getActiveOrg();
  if (!user || !activeOrg) {
    return { status: "error", message: "Nicht angemeldet. Bitte neu anmelden und erneut versuchen." };
  }
  if (!UUID.test(invoiceId)) return { status: "error", message: "Kein Beleg ausgewählt." };

  const limit = await checkRateLimit("incoming-validate");
  if (!limit.allowed) {
    return {
      status: "error",
      message: `Zu viele Speichervorgänge in kurzer Folge. Bitte in ${limit.retryAfterSeconds} Sekunden erneut versuchen.`,
    };
  }

  const values = reviewValuesSchema.safeParse(rawValues);
  if (!values.success) return { status: "error", message: "Die Eingaben haben nicht die erwartete Form." };

  const converted = reviewToInvoice(values.data);
  if (!converted.ok) {
    return { status: "error", message: "Bitte die markierten Eingaben korrigieren.", errors: converted.errors };
  }

  let token: string;
  try {
    token = incomingChecksGateToken();
  } catch (error: unknown) {
    if (error instanceof GateSecretMissingError) return { status: "error", message: error.message };
    throw error;
  }

  const supabase = await createClient();
  const payload = reviewPayload(converted.invoice);
  const { error } = await supabase.rpc("save_incoming_review", {
    p_invoice_id: invoiceId,
    p_invoice: payload.invoice,
    p_lines: payload.lines,
    p_gate_token: token,
  });

  if (error) return { status: "error", message: reviewMessage(error.message) };

  const checked = await recheckIncomingInvoice(supabase, invoiceId, activeOrg.id);

  refresh();
  if (checked.error) {
    return { status: "error", message: `Gespeichert, aber die Prüfung ist gescheitert: ${checked.error}` };
  }
  return { status: "success", message: "Gespeichert und geprüft." };
}

/** Die Abweisungen von `save_incoming_review`, uebersetzt. */
function reviewMessage(message: string | undefined): string {
  if (!message) return "Die Korrektur wurde von der Datenbank abgewiesen.";
  if (message.includes("Korrektur nur vor der Freigabe")) {
    return "Der Beleg ist bereits freigegeben oder abgelehnt und lässt sich nicht mehr korrigieren.";
  }
  if (message.includes("nur aus PDF extrahierte Belege")) {
    return "Dieser Beleg stammt aus einer strukturierten Rechnung (XML) und ist nicht korrigierbar.";
  }
  if (message.includes("Beleg nicht gefunden")) return "Dieser Beleg existiert nicht.";
  return "Die Korrektur wurde von der Datenbank abgewiesen.";
}
