import {
  finalizeInvoice,
  loadContext,
  placeholderNumber,
  preflightDraft,
  type Context,
  type FinalizeResult,
  type GateProblem,
  type PreflightResult,
  type ValidationSummary,
} from "@/lib/invoice/finalize";
import { buildStornoDraft, StornoBuildError } from "@/lib/invoice/storno";
import { gateToken, GateSecretMissingError } from "@/lib/invoice/gate";
import { calculateTotals } from "@/lib/invoice/tax/engine";
import { toDecimal } from "@/lib/invoice/money";
import { invoiceRow, itemRows } from "@/lib/invoice/rows";
import { todayIso } from "@/lib/invoice/format";
import type { InvoiceDraft } from "@/lib/invoice/draft/schema";
import type { Tables } from "@/lib/supabase/types";

/**
 * Storno-Orchestrierung (Spec 08).
 *
 * Der Ablauf ist bewusst **derselbe** wie beim Finalisieren — der Storno ist
 * eine Rechnung, keine Sonderform:
 *
 *   1. **Guards**    Original ist finalisiert, ist kein Storno-Beleg, ist nicht
 *                    bereits storniert.
 *   2. **Entwurf**   Der Gegenbeleg entsteht als Draft-Zeile. Anders geht es
 *                    auch gar nicht: `invoice_insert` laesst ausschliesslich
 *                    `status = 'draft'` zu, und `finalize_invoice` sperrt genau
 *                    auf diesen Status.
 *   3. **07-Maschinerie** Preflight -> Nummer -> Artefakte -> Archiv,
 *                    unveraendert.
 *   4. **Flip**      Erst *danach* geht das Original auf `cancelled`.
 *
 * ## Zwei Eigenschaften, die an der Reihenfolge haengen
 *
 * **Gap-Sicherheit.** Scheitert Schritt 3 im Preflight, war der Zaehler nie im
 * Spiel — und der Entwurf wird wieder weggeraeumt. Es bleibt weder eine Luecke
 * im Nummernkreis noch eine halbfertige Zeile in der Liste.
 *
 * **Referenzielle Ordnung.** `cancelled_by_invoice_id` ist ein Fremdschluessel
 * auf den Storno. Das Original kann also gar nicht vor dem Storno umgelegt
 * werden — die Reihenfolge ist nicht Stil, sondern erzwungen.
 */

export type StornoRef = {
  id: string;
  number: string | null;
};

export type StornoResult =
  | {
      status: "cancelled";
      storno: StornoRef;
      validations: ValidationSummary[];
      /**
       * Befunde aus der Festschreibung des Gegenbelegs (Spec 07, Zustand
       * `incomplete`): Der Storno traegt seine Nummer, aber die Nachpruefung
       * oder die Archivierung hat etwas gemeldet. Der Vorgang ist trotzdem
       * abgeschlossen — beides nachtraeglich zu heilen ist moeglich, den Storno
       * zurueckzunehmen nicht.
       */
      problems?: GateProblem[];
    }
  /** Idempotenzfall: Es gab den Storno schon. Keine zweite Zeile, keine zweite Nummer. */
  | { status: "already_cancelled"; storno: StornoRef }
  | { status: "blocked"; problems: GateProblem[]; validations: ValidationSummary[] };

function blocked(message: string, validations: ValidationSummary[] = []): StornoResult {
  return { status: "blocked", problems: [{ source: "invoice", message }], validations };
}

/**
 * Darf diese Rechnung storniert werden?
 *
 * Als eigene, reine Funktion, weil drei Stellen dieselbe Antwort brauchen: die
 * Detailansicht (zeigt sie den Knopf?), die Vorschauseite (baut sie ueberhaupt
 * einen Gegenbeleg?) und der Route Handler (fuehrt er ihn aus?). Drei
 * Auslegungen derselben Regel waeren drei Gelegenheiten, sie unterschiedlich zu
 * treffen.
 *
 * Der Fall „bereits storniert" ist hier **nicht** erlaubt — fuer den Ablauf ist
 * er der Idempotenzfall und wird in `cancelInvoice` gesondert behandelt.
 */
export function stornoGuard(
  invoice: Tables<"invoices">,
): { ok: true } | { ok: false; message: string } {
  if (invoice.document_type === 384) {
    return {
      ok: false,
      message:
        "Dieser Beleg ist selbst eine Stornorechnung. Ein Storno auf einen Storno ist nicht vorgesehen — eine Korrektur wäre eine neue Rechnung.",
    };
  }

  if (invoice.status === "draft") {
    return {
      ok: false,
      message:
        "Ein Entwurf wird nicht storniert, sondern gelöscht. Er trägt noch keine Nummer und reißt deshalb auch keine Lücke.",
    };
  }

  if (invoice.status === "cancelled") {
    return { ok: false, message: "Diese Rechnung ist bereits storniert." };
  }

  return { ok: true };
}

/**
 * Der Storno-Entwurf zu einer Rechnung — ohne ihn anzulegen.
 *
 * Grundlage sowohl der Vorschau als auch des Vollzugs. Beide bauen denselben
 * Draft aus derselben Funktion; die Vorschau zeigt damit nachweislich das
 * Dokument, das entstehen wird, und nicht eine Naeherung davon.
 */
export function stornoDraftFor(context: Context, reason: string | null): InvoiceDraft {
  return buildStornoDraft({
    original: context.invoice,
    items: context.items,
    // Der Storno wird heute ausgestellt, nicht rueckdatiert: Sein Jahr
    // bestimmt den Zaehler, aus dem er seine Nummer zieht (guidelines 012).
    issueDate: todayIso(),
    reason,
  });
}

/**
 * Vorschau des Gegenbelegs — vollstaendig geprueft, aber ohne Zeile.
 *
 * Laeuft durch `preflightDraft` und damit durch exakt denselben Erzeugungs- und
 * Pruefpfad wie das spaetere Festschreiben (Spec 07). Was hier gruen ist, ist
 * dort gruen.
 */
export async function stornoPreflight(
  context: Context,
  reason: string | null,
): Promise<PreflightResult> {
  const guard = stornoGuard(context.invoice);
  if (!guard.ok) {
    return {
      ok: false,
      documentAvailable: false,
      problems: [{ source: "invoice", message: guard.message }],
      validations: [],
    };
  }

  let draft: InvoiceDraft;
  try {
    draft = stornoDraftFor(context, reason);
  } catch (error: unknown) {
    if (error instanceof StornoBuildError) {
      return {
        ok: false,
        documentAvailable: false,
        problems: [{ source: "invoice", message: error.message }],
        validations: [],
      };
    }
    throw error;
  }

  return preflightDraft(draft, placeholderNumber(context.profile, draft.issueDate));
}

/**
 * Ein bereits vorhandener Gegenbeleg — und ob er wirklich einer ist.
 *
 * `mirrors` ist der Unterschied, den der Review am 07.08.2026 aufgedeckt hat
 * (Befund R1): Dass eine Zeile `cancels_invoice_id` auf diese Rechnung setzt,
 * heisst nur, dass sie sich auf sie *beruft* — nicht, dass sie sie aufhebt.
 */
type ExistingStorno = StornoRef & { mirrors: boolean };

type StornoLookup =
  | { ok: true; storno: ExistingStorno | null }
  | { ok: false; message: string };

/**
 * Sind die Summen die exakte Negation?
 *
 * Mit Decimal und als Summenprobe (`a + b = 0`) statt als Vergleich zweier
 * Vorzeichen: Das kommt ohne den Sonderfall `-0` aus und ohne die Frage, wie
 * PostgREST eine numerische Spalte in JavaScript darstellt. Gerechnet wird
 * nichts — es wird nur festgestellt (`rules/invoicing.md`).
 */
function mirrorsTotals(
  original: Tables<"invoices">,
  candidate: Pick<Tables<"invoices">, "total_net" | "total_tax" | "total_gross">,
): boolean {
  const cancels = (a: number, b: number) => toDecimal(String(a)).plus(toDecimal(String(b))).isZero();

  return (
    cancels(original.total_net, candidate.total_net) &&
    cancels(original.total_tax, candidate.total_tax) &&
    cancels(original.total_gross, candidate.total_gross)
  );
}

/**
 * Den bereits vorhandenen Gegenbeleg einer Rechnung nachschlagen.
 *
 * Ein Lesefehler wird **gemeldet und nicht als „keiner da" gelesen**: Aus dieser
 * Antwort folgt, ob gleich ein zweiter Beleg angelegt wird. Ein verschluckter
 * Fehler waere hier also kein fehlendes Ergebnis, sondern ein Schreibversuch.
 */
async function existingStorno(context: Context): Promise<StornoLookup> {
  const { data, error } = await context.supabase
    .from("invoices")
    .select("id, number, total_net, total_tax, total_gross")
    .eq("organization_id", context.organizationId)
    .eq("cancels_invoice_id", context.invoice.id)
    .neq("status", "draft")
    .maybeSingle();

  if (error) {
    return {
      ok: false,
      message:
        "Es liess sich nicht feststellen, ob zu dieser Rechnung bereits ein Storno-Beleg existiert. Der Vorgang wurde deshalb nicht ausgeführt.",
    };
  }

  return {
    ok: true,
    storno: data
      ? { id: data.id, number: data.number, mirrors: mirrorsTotals(context.invoice, data) }
      : null,
  };
}

/**
 * Einen gescheiterten Storno-Entwurf wieder wegraeumen.
 *
 * Zulaessig, weil er noch `draft` ist: Er traegt keine Nummer, ist nie
 * festgeschrieben worden und faellt damit unter „verworfene Entwuerfe duerfen
 * keine Luecke reissen" (rules/invoicing.md). Ein finalisierter Beleg wuerde
 * hier vom Trigger abgewiesen — genau so soll es sein.
 */
async function discardDraft(context: Context, invoiceId: string): Promise<void> {
  await context.supabase.from("invoice_items").delete().eq("invoice_id", invoiceId);
  await context.supabase
    .from("invoices")
    .delete()
    .eq("id", invoiceId)
    .eq("organization_id", context.organizationId)
    .eq("status", "draft");
}

/**
 * Wie lange ein Storno-Entwurf als „in Arbeit" gilt.
 *
 * Grosszuegig gegenueber dem, was der Vorgang wirklich braucht (drei
 * JVM-Laeufe, im schlechtesten Fall gut eine Minute) — die Zahl entscheidet
 * nicht ueber Korrektheit, sondern darueber, ab wann ein Entwurf sicher
 * niemandem mehr gehoert.
 */
const STALE_DRAFT_MS = 15 * 60 * 1000;

/**
 * Liegengebliebene Storno-Entwuerfe zu diesem Original wegraeumen.
 *
 * Der Aufraeumpfad in `cancelInvoice` deckt jeden Ablauf ab, der zurueckkehrt
 * oder wirft. Was er nicht abdecken kann, ist der abgebrochene Request: Stirbt
 * der Prozess oder bricht der Client waehrend des KoSIT-Laufs ab, bleibt die
 * Zeile stehen — als 384-Entwurf, den `existingStorno` bewusst nicht findet
 * (er filtert Entwuerfe heraus, damit ein gescheiterter Versuch den naechsten
 * nicht blockiert). Ohne diese Stelle sammelten sich solche Zeilen unbegrenzt
 * an und tauchten in der Rechnungsliste unter dem Filter „Storno" auf.
 *
 * Die Altersgrenze ist der Punkt: Ein Entwurf, der gerade erst entstanden ist,
 * kann zu einem parallel laufenden Vorgang gehoeren. Den wegzuraeumen wuerde
 * dem anderen Lauf die Zeile unter dem Festschreiben wegziehen.
 */
async function discardStaleDrafts(context: Context, originalId: string): Promise<void> {
  const cutoff = new Date(Date.now() - STALE_DRAFT_MS).toISOString();

  const { data } = await context.supabase
    .from("invoices")
    .select("id")
    .eq("organization_id", context.organizationId)
    .eq("cancels_invoice_id", originalId)
    .eq("status", "draft")
    .lt("created_at", cutoff);

  for (const row of data ?? []) {
    await discardDraft(context, row.id);
  }
}

/**
 * Der vollstaendige Storno-Vorgang.
 *
 * `context` ist der Kontext der **Originalrechnung**.
 */
export async function cancelInvoice(
  context: Context,
  reason: string | null,
): Promise<StornoResult> {
  const original = context.invoice;

  // --- Idempotenz ----------------------------------------------------------
  // Zuerst, nicht als Sonderfall am Ende: Ein zweiter Aufruf soll den
  // bestehenden Storno melden und auf keinen Fall einen zweiten anlegen.
  if (original.status === "cancelled") {
    const lookup = await existingStorno(context);
    if (!lookup.ok) return blocked(lookup.message);

    // Hier wird `mirrors` bewusst **nicht** ausgewertet: Der Vorgang ist
    // abgeschlossen, das Original steht bereits auf `cancelled`, und es gibt
    // nichts mehr auszufuehren. Ein Altbestand aus der Zeit vor dem Guard
    // (Review 07.08.2026, R1) waere hier nur eine Meldung ohne Handlung — die
    // gehoert in eine Bestandspruefung, nicht in diesen Ablauf.
    return lookup.storno
      ? {
          status: "already_cancelled",
          storno: { id: lookup.storno.id, number: lookup.storno.number },
        }
      : blocked(
          "Diese Rechnung ist storniert, der zugehörige Storno-Beleg ist aber nicht auffindbar.",
        );
  }

  // --- 1: Guards -----------------------------------------------------------
  const guard = stornoGuard(original);
  if (!guard.ok) return blocked(guard.message);

  // Schutz gegen einen zweiten Durchlauf, der den ersten ueberholt hat. Die
  // harte Zusicherung ist der partielle Unique-Index `invoices_cancels_invoice_uq`;
  // diese Abfrage sorgt nur dafuer, dass der Normalfall eine Meldung bekommt
  // statt eines Constraint-Fehlers.
  const lookup = await existingStorno(context);
  if (!lookup.ok) return blocked(lookup.message);

  const alreadyThere = lookup.storno;
  if (alreadyThere && !alreadyThere.mirrors) {
    // Ein festgeschriebener Beleg beruft sich auf diese Rechnung, spiegelt sie
    // aber nicht. Ihn zu adoptieren hiesse, das Original auf ihn umzulegen —
    // unumkehrbar und auf einen Beleg, der die Rechnung gar nicht aufhebt
    // (Review 07.08.2026, Befund R1). Einen zweiten anzulegen geht ebenfalls
    // nicht: `invoices_cancels_invoice_uq` haelt den Platz besetzt.
    //
    // Seit derselben Migration kann dieser Zustand nicht mehr neu entstehen —
    // `assert_storno_mirror` laesst ihn nicht mehr zu. Bestand aus der Zeit
    // davor muss trotzdem benannt werden, statt still verarbeitet zu werden.
    return blocked(
      `Zu dieser Rechnung ist bereits ein Beleg (${alreadyThere.number ?? "ohne Nummer"}) festgeschrieben, der sich auf sie beruft, ihre Beträge aber nicht spiegelt. Der Storno wurde deshalb nicht ausgeführt.`,
    );
  }

  if (alreadyThere) {
    // Der Gegenbeleg ist festgeschrieben, das Original steht aber noch auf
    // `finalized` — sonst haette der Zweig oben schon gegriffen. Es fehlt also
    // genau der Flip, und dieser Aufruf holt ihn nach.
    //
    // Bis zum Review am 06.08.2026 kehrte die Funktion hier mit
    // `already_cancelled` zurueck (Befund B2). Der Kommentar in `finishFlip`
    // sagte das Gegenteil zu, und der Unterschied war nicht theoretisch:
    // Scheitert `cancel_invoice` einmal — ein waehrend des KoSIT-Laufs
    // abgelaufenes Token reicht —, blieb dauerhaft ein ausgestellter
    // Stornobeleg neben einer Rechnung stehen, die sich weiter „festgeschrieben"
    // nannte und weiter zum Stornieren einlud.
    return finishFlip(context, alreadyThere.id, alreadyThere.number ?? "", []);
  }

  // Was von frueheren Anlaeufen liegengeblieben ist, verschwindet hier —
  // nicht erst, wenn jemand es in der Rechnungsliste bemerkt.
  await discardStaleDrafts(context, original.id);

  // --- 2: Entwurf des Gegenbelegs -----------------------------------------
  let draft: InvoiceDraft;
  try {
    draft = stornoDraftFor(context, reason);
  } catch (error: unknown) {
    if (error instanceof StornoBuildError) return blocked(error.message);
    throw error;
  }

  const totals = calculateTotals(draft);

  const { data: inserted, error: insertError } = await context.supabase
    .from("invoices")
    .insert({
      organization_id: context.organizationId,
      status: "draft",
      cancels_invoice_id: original.id,
      // Zeile und Dokument stammen aus **einem** Draft — `invoiceRow` ist
      // dieselbe Projektion, die auch das Formular benutzt.
      ...invoiceRow(draft, totals),
    })
    .select("id")
    .single();

  if (insertError || !inserted) {
    return blocked(
      `Der Storno-Beleg konnte nicht angelegt werden: ${insertError?.message ?? "unbekannter Fehler"}`,
    );
  }

  const { error: itemsError } = await context.supabase
    .from("invoice_items")
    .insert(itemRows(inserted.id, draft, totals));

  if (itemsError) {
    await discardDraft(context, inserted.id);
    return blocked("Die Positionen des Storno-Belegs konnten nicht gespeichert werden.");
  }

  // --- 3: Die 07-Maschinerie, unveraendert ---------------------------------
  // Der Kontext wird frisch geladen statt zusammengesetzt: So laeuft der Storno
  // durch dieselbe RLS-gepruefte Lesestrecke wie jede andere Rechnung, und die
  // Zeile ist nachweislich da, bevor sie festgeschrieben wird.
  let finalized: FinalizeResult;
  try {
    const stornoContext: Context = {
      // `withFingerprint`: Der Gegenbeleg wird ueber dieselbe Maschinerie
      // festgeschrieben wie jede andere Rechnung und braucht deshalb denselben
      // Zustandsnachweis (Spec 07, Befund S5).
      ...(await loadContext(inserted.id, { withFingerprint: true })),
      draftOverride: draft,
    };
    finalized = await finalizeInvoice(stornoContext);
  } catch (error: unknown) {
    // Aufgeraeumt wird nicht nur bei `blocked`, sondern auch, wenn der Ablauf
    // wirft — und der wahrscheinlichste Fall ist genau das: Ist der
    // Validierungs-Container nicht erreichbar, wirft `assertValidatorReady` ein
    // `ValidatorUnavailableError`, das der Route Handler in einen 503
    // uebersetzt. Vor dem Review am 06.08.2026 blieb der Entwurf dann stehen
    // (Befund B4).
    //
    // Sicher ist das, weil bis hierher keine Nummer gezogen sein kann: Der
    // Zaehler laeuft erst in `finalize_invoice`, und jeder Pfad danach kehrt
    // zurueck statt zu werfen. `discardDraft` filtert zusaetzlich auf
    // `status = 'draft'` — eine festgeschriebene Zeile ruehrt es nicht an.
    await discardDraft(context, inserted.id);
    throw error;
  }

  if (finalized.status === "blocked") {
    // Der Preflight hat abgelehnt — es wurde keine Nummer gezogen. Der Entwurf
    // verschwindet wieder, der Zaehler bleibt, wie er war.
    await discardDraft(context, inserted.id);
    return { status: "blocked", problems: finalized.problems, validations: finalized.validations };
  }

  if (finalized.status === "already_finalized") {
    // Kann nur eintreten, wenn zwei Aufrufe sich ueberholt haben. Dann ist der
    // Beleg da und richtig — er muss nur noch am Original vermerkt werden.
    return finishFlip(context, inserted.id, finalized.number, [], finalized.problems);
  }

  // --- 4: Original umlegen -------------------------------------------------
  // Auch bei `incomplete`: Der Gegenbeleg traegt seine Nummer und ist damit
  // ausgestellt. Das Original jetzt *nicht* umzulegen wuerde einen Storno ohne
  // stornierte Rechnung hinterlassen — schlimmer als ein Befund, der benannt
  // wird und sich nachtraeglich beheben laesst.
  return finishFlip(
    context,
    inserted.id,
    finalized.number,
    finalized.validations,
    finalized.status === "incomplete" ? finalized.problems : [],
  );
}

/**
 * Der letzte Schritt: das Original auf `cancelled`.
 *
 * Ausschliesslich ueber `cancel_invoice` — ein direktes UPDATE kommt an der
 * RLS gar nicht vorbei, und der Trigger liesse ohnehin nur genau diese drei
 * Felder zu.
 */
async function finishFlip(
  context: Context,
  stornoId: string,
  stornoNumber: string,
  validations: ValidationSummary[],
  problems: GateProblem[] = [],
): Promise<StornoResult> {
  let token: string;
  try {
    token = gateToken();
  } catch (error: unknown) {
    if (error instanceof GateSecretMissingError) return blocked(error.message, validations);
    throw error;
  }

  const { error } = await context.supabase.rpc("cancel_invoice", {
    p_invoice_id: context.invoice.id,
    p_storno_invoice_id: stornoId,
    // Wie beim Festschreiben: Der Uebergang gehoert dem Serverpfad, nicht der
    // REST-Oberflaeche (Spec 07, Befund S1).
    p_gate_token: token,
  });

  if (error) {
    // Der Storno existiert an dieser Stelle bereits als festgeschriebener
    // Beleg — das wird benannt und nicht verschwiegen. Ein zweiter Aufruf des
    // Vorgangs findet ihn ueber `existingStorno` wieder und holt den Flip nach.
    return blocked(
      `Der Storno-Beleg ${stornoNumber} wurde festgeschrieben, aber die Originalrechnung konnte nicht auf „storniert" gesetzt werden: ${error.message}`,
      validations,
    );
  }

  return {
    status: "cancelled",
    storno: { id: stornoId, number: stornoNumber },
    validations,
    problems: problems.length > 0 ? problems : undefined,
  };
}
