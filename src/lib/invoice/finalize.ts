import { createClient } from "@/lib/supabase/server";
import { getActiveOrg } from "@/lib/tenant/active-org";
import { getProfileReadiness } from "@/lib/profile/readiness";
import { sellerFromProfile } from "@/lib/invoice/adapters/form";
import {
  invoiceDraftSchema,
  type InvoiceDraft,
  type PrecedingInvoice,
} from "@/lib/invoice/draft/schema";
import { calculateTotals, type InvoiceTotals } from "@/lib/invoice/tax/engine";
import { generatePdfOnly, generateXRechnung, generateZugferd } from "@/lib/invoice/generate";
import {
  GeneratorInputError,
  MissingProfileFieldError,
} from "@/lib/invoice/generate/types";
import { PDF_ONLY_SPEC_VERSION, PROFILE_CONFIG } from "@/lib/invoice/generate/profiles";
import { checkMandatoryFields } from "@/lib/invoice/mandatory-fields";
import { placeholderNumber } from "@/lib/invoice/number";
import {
  archiveArtifacts,
  artifactPath,
  artifactReferenceHashes,
  ArtifactMismatchError,
  confirmedArtifactHash,
  confirmMatchingArtifact,
  decideArtifact,
  digest,
  expectedArtifacts,
  logArtifactEvent,
  readArtifact,
  type ArtifactKind,
} from "@/lib/invoice/archive";
import { finalizedToDraft, ReconstructionError } from "@/lib/invoice/reconstruct";
import { gateToken, GateSecretMissingError } from "@/lib/invoice/gate";
import { numeric } from "@/lib/supabase/numeric";
import { checkRateLimit } from "@/lib/rate-limit";
import { assertValidatorReady, getValidator } from "@/lib/validation";
import { ValidatorUnavailableError, type ValidationResult } from "@/lib/validation/types";
import type { Tables } from "@/lib/supabase/types";

/**
 * Der unumkehrbare Schritt (`rules/invoicing.md`, guidelines 007/009).
 *
 * Die Reihenfolge ist der ganze Punkt dieser Datei:
 *
 *   1. **Gate**      Profil rechnungsbereit, mindestens eine Position,
 *                    Profil-Pflichtfelder vollstaendig.
 *   2. **Preflight** Snapshot bilden, Summen neu rechnen, **beide** Formate mit
 *                    einer Platzhalter-Nummer erzeugen und normativ pruefen.
 *   3. **Commit**    Erst jetzt zieht `finalize_invoice` die echte Nummer.
 *   4. **Final**     Beide Formate mit der echten Nummer, nachvalidieren,
 *                    archivieren.
 *
 * Zwischen 2 und 3 liegt die Gap-Sicherheit: Scheitert irgendetwas vor Schritt 3,
 * wurde der Zaehler nie angefasst — es entsteht keine Luecke im Nummernkreis.
 * Deshalb erzeugt der Preflight vollstaendige Dokumente mit einer
 * *format-gueltigen* Platzhalter-Nummer, statt die Pruefung zu verkuerzen: Ein
 * Preflight, der etwas anderes prueft als das, was spaeter entsteht, waere
 * keine Absicherung.
 *
 * ## Was der Review vom 04.08.2026 daran geaendert hat
 *
 * Alle drei Befunde lagen **hinter** Schritt 3, wo die Gap-Sicherheit nicht
 * mehr hilft, weil die Nummer bereits vergeben ist:
 *
 *  - **Es gab keinen Reparaturweg.** Scheiterte Archivierung oder
 *    Nachvalidierung, war die Rechnung festgeschrieben, die Zeile
 *    unveraenderbar und der Artefaktpfad zeigte ins Leere — dauerhaft. Jetzt
 *    stellt ein zweiter Aufruf fehlende Artefakte aus der Zeile + `seller_snapshot`
 *    wieder her (`reconstruct.ts`).
 *  - **Die Nachvalidierung war folgenlos.** Ihr Ergebnis wurde berechnet und
 *    verworfen. Jetzt gibt es dafuer den Zustand `incomplete`: festgeschrieben,
 *    aber mit einem Befund, den der Nutzer sehen muss.
 *  - **Der Zustand „festgeschrieben, aber etwas fehlt" hiess `blocked`.** Das
 *    war die irrefuehrendste Stelle: Die Oberflaeche sagte „Finalisieren nicht
 *    möglich", waehrend die Nummer laengst verbrannt war.
 */

/** Beide Formate entstehen immer gemeinsam — die Zeile haelt deshalb beide Versionen fest. */
export const COMBINED_SPEC_VERSION = [
  PROFILE_CONFIG.zugferd_en16931.specVersion,
  PROFILE_CONFIG.xrechnung_cii.specVersion,
].join("+");

/**
 * Was `invoices.spec_version` festhaelt — abhaengig vom Ausgabepfad (Spec 13).
 *
 * Eine PDF-only-Rechnung traegt kein Format-Profil: Sie folgt keiner
 * EN-16931-Guideline und behauptet auch keine. Die Spalte haelt deshalb die
 * einzige Zusicherung fest, die dieser Beleg wirklich gibt — seine
 * PDF/A-Konformitaetsstufe.
 */
export function specVersionFor(outputMode: string): string {
  return outputMode === "pdf_only" ? PDF_ONLY_SPEC_VERSION : COMBINED_SPEC_VERSION;
}

export type GateProblem = {
  /** Woher die Sperre kommt — die UI gruppiert danach. */
  source: "profile" | "invoice" | "format";
  message: string;
  /** Nur bei `profile`: Link-Ziel auf das fehlende Stammdatenfeld. */
  field?: string;
};

export type ValidationSummary = {
  label: string;
  valid: boolean;
  /**
   * `pflichtangaben` ist kein Validierungswerkzeug, sondern die zweite Haelfte
   * des Gates fuer `pdf_only` (Spec 13): Was KoSIT fuer die E-Rechnung ist, sind
   * veraPDF und der § 14-Check zusammen fuer das PDF. Er steht in derselben
   * Liste, weil er dieselbe Rolle hat — die Oberflaeche soll nicht zwei
   * Sorten „Pruefung" unterscheiden muessen.
   */
  engine: ValidationResult["engine"] | "pflichtangaben";
  errors: string[];
  /** Der ungekuerzte Rohbericht — `rules/verification.md` verlangt die Ausgabe. */
  report: string;
};

export type PreflightResult =
  | { ok: true; documentAvailable: true; totals: InvoiceTotals; validations: ValidationSummary[] }
  | {
      ok: false;
      /**
       * Konnte ueberhaupt ein Dokument erzeugt werden?
       *
       * Der Unterschied ist fuer die Vorschau wesentlich: Ein Dokument, das
       * erzeugt wurde und die Pruefung nicht besteht, kann und soll angezeigt
       * werden. Fehlt dagegen eine Pflichtangabe, gibt es nichts anzuzeigen —
       * und dann muss die Oberflaeche das sagen, statt eine leere Buehne oder
       * einen Browser-Fallback zu zeigen.
       */
      documentAvailable: boolean;
      problems: GateProblem[];
      validations: ValidationSummary[];
    };

export type FinalizeResult =
  /** `xmlPath` ist `null`, wo keines entsteht (`pdf_only`, Spec 13). */
  | { status: "finalized"; number: string; pdfPath: string; xmlPath: string | null; validations: ValidationSummary[] }
  /**
   * Die Nummer ist vergeben, die Zeile ist unveraenderbar — und danach ist
   * etwas schiefgegangen: Nachvalidierung, Archivierung oder beides.
   *
   * Ein eigener Zustand und ausdruecklich **nicht** `blocked`. Der Unterschied
   * ist fuer den Nutzer der wichtigste im ganzen Ablauf: Bei `blocked` ist
   * nichts passiert und er kann korrigieren; hier ist der Beleg in der Welt und
   * eine Korrektur geht nur noch ueber Storno. Das darf keine Oberflaeche
   * verwischen.
   */
  | {
      status: "incomplete";
      number: string;
      pdfPath: string;
      xmlPath: string | null;
      problems: GateProblem[];
      validations: ValidationSummary[];
    }
  | {
      status: "already_finalized";
      number: string;
      pdfPath: string | null;
      xmlPath: string | null;
      /** Welche Artefakte dieser Aufruf nachtraeglich wiederhergestellt hat. */
      repaired: ArtifactKind[];
      problems: GateProblem[];
    }
  | { status: "blocked"; problems: GateProblem[]; validations: ValidationSummary[] };

export type Context = {
  supabase: Awaited<ReturnType<typeof createClient>>;
  organizationId: string;
  profile: Tables<"profiles">;
  invoice: Tables<"invoices">;
  items: Tables<"invoice_items">[];
  /**
   * Fingerabdruck des belegrelevanten Zustands, **bevor** Zeile und Positionen
   * gelesen wurden (Review 04.08.2026, Befund S5).
   *
   * Die Reihenfolge ist der Punkt: Wird der Abdruck *vor* dem Lesen genommen,
   * dann faellt jede Aenderung, die zwischen Abdruck und Dokument passiert,
   * beim Festschreiben auf — und zwar in die sichere Richtung. Ein Abbruch auf
   * einer Aenderung, die es nicht gab, ist eine zumutbare Wiederholung; ein
   * Durchlassen einer Aenderung, die es gab, waere ein Dokument, das dauerhaft
   * nicht zu seiner Zeile passt.
   *
   * Nur die beiden Pfade, die tatsaechlich festschreiben, holen ihn — fuer
   * Vorschau und Preflight waere es ein Rundlauf ohne Zweck.
   */
  fingerprint?: string;
  /**
   * Spec 08: Beim Storno steht der Draft bereits fest, statt aus der Zeile
   * abgeleitet zu werden.
   *
   * Der Grund ist nicht Bequemlichkeit: Ein Storno traegt drei Dinge, die in
   * der Zeile allein nicht stehen — den **Verkaeufer-Snapshot des Originals**
   * (nicht das heutige Profil), den Kleinunternehmer-Zustand **von damals** und
   * die Vorgaengerreferenz BT-25. Wuerde `storedToDraft` das rekonstruieren
   * muessen, braeuchte diese reine Funktion einen zweiten DB-Zugriff.
   *
   * Die Zeile und der Draft koennen trotzdem nicht auseinanderlaufen: Die
   * Storno-Orchestrierung legt die Zeile *aus diesem Draft* an (`invoiceRow` /
   * `itemRows` aus `actions.ts`), er ist also die Quelle beider Seiten.
   */
  draftOverride?: InvoiceDraft;
};

/** Der Draft, der fuer diese Rechnung gilt — uebergeben oder aus der Zeile. */
function contextDraft(context: Context): InvoiceDraft {
  return (
    context.draftOverride ??
    storedToDraft(context.invoice, context.items, context.profile)
  );
}

export class FinalizeContextError extends Error {}

export type LoadContextOptions = {
  /**
   * Fingerabdruck mitholen. Nur fuer Aufrufer, die anschliessend
   * `finalizeInvoice` aufrufen — er kostet einen zusaetzlichen Rundlauf.
   */
  withFingerprint?: boolean;
};

/** Authentifizierung, Mandant, Profil und Rechnung in einem Schritt. */
export async function loadContext(
  invoiceId: string,
  options: LoadContextOptions = {},
): Promise<Context> {
  const supabase = await createClient();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new FinalizeContextError("Nicht angemeldet.");

  const activeOrg = await getActiveOrg();
  if (!activeOrg) throw new FinalizeContextError("Kein Mandant aktiv.");

  // **Vor** den Lesezugriffen auf Zeile und Positionen, nicht danach — siehe
  // `Context.fingerprint`.
  let fingerprint: string | undefined;
  if (options.withFingerprint) {
    const { data, error } = await supabase.rpc("invoice_fingerprint", {
      p_invoice_id: invoiceId,
    });
    if (error || !data) {
      throw new FinalizeContextError("Diese Rechnung existiert nicht.");
    }
    fingerprint = data;
  }

  const { data: profile } = await supabase
    .from("profiles")
    .select("*")
    .eq("organization_id", activeOrg.id)
    .maybeSingle();
  if (!profile) throw new FinalizeContextError("Zu diesem Mandanten existiert kein Profil.");

  // Zusaetzlich zur RLS explizit auf den Mandanten gefiltert (Defense in Depth).
  const { data: invoice } = await supabase
    .from("invoices")
    .select("*")
    .eq("id", invoiceId)
    .eq("organization_id", activeOrg.id)
    .maybeSingle();
  if (!invoice) throw new FinalizeContextError("Diese Rechnung existiert nicht.");

  const { data: items } = await supabase
    .from("invoice_items")
    .select("*")
    .eq("invoice_id", invoiceId)
    .order("position", { ascending: true });

  return {
    supabase,
    organizationId: activeOrg.id,
    profile,
    invoice,
    items: items ?? [],
    fingerprint,
  };
}

/**
 * Gespeicherte Zeile + Profil -> `InvoiceDraft`.
 *
 * Die Positionen kommen aus der Datenbank, **nicht** aus dem Profil neu
 * abgeleitet: Steuerkategorie und Satz stehen an der gespeicherten Position und
 * sind damit das, was der Nutzer gespeichert hat. Der Verkaeufer dagegen wird
 * live aus dem Profil gelesen — genau dieser Stand wird beim Finalisieren
 * eingefroren.
 *
 * Fuer eine **bereits** festgeschriebene Rechnung ist das der falsche Weg: Dort
 * gilt der eingefrorene Snapshot, nicht das heutige Profil. Dafuer gibt es
 * `finalizedToDraft` (`reconstruct.ts`).
 */
export function storedToDraft(
  invoice: Tables<"invoices">,
  items: Tables<"invoice_items">[],
  profile: Tables<"profiles">,
): InvoiceDraft {
  return invoiceDraftSchema.parse({
    documentType: invoice.document_type,
    currency: invoice.currency,
    issueDate: invoice.issue_date,
    serviceDate: invoice.service_date,
    buyerReference: invoice.buyer_reference,
    notes: invoice.notes,
    // BT-25 entsteht nur im Storno-Pfad, und der geht ueber `draftOverride`
    // (siehe `Context`) — nicht durch diese Funktion.
    precedingInvoice: null,
    seller: sellerFromProfile(profile),
    buyer: {
      name: invoice.buyer_name ?? "",
      addressLine1: invoice.buyer_address_line1,
      addressLine2: invoice.buyer_address_line2,
      postalCode: invoice.buyer_postal_code,
      city: invoice.buyer_city,
      countryCode: invoice.buyer_country_code,
      vatId: invoice.buyer_vat_id,
      email: invoice.buyer_email,
    },
    lines: items.map((item) => ({
      description: item.description,
      // `numeric` kommt als JS-number aus PostgREST. Der Wert wird nur in einen
      // String ueberfuehrt, nicht gerechnet — gerechnet wird ausschliesslich in
      // der Decimal-Engine.
      quantity: String(item.quantity),
      unitPrice: String(item.unit_price),
      taxRate: String(item.tax_rate),
      taxCategory: item.tax_category,
      unitCode: item.unit_code,
    })),
    // Aus der **Zeile**, nicht aus dem Profil: Ob fuer diesen Beleg § 19 galt,
    // hat der Entwurf beim Speichern festgehalten. Ein Blick ins heutige Profil
    // gab dem Beleg sonst eine andere Steuerlage als seinen eigenen Positionen —
    // in der einen Richtung ein Bruch von BR-E-10 im KoSIT-Gate, in der anderen
    // ein stiller USt-Ausweis auf einer § 19-Rechnung (Review 03.08.2026).
    smallBusiness: {
      active: invoice.is_small_business,
      note: invoice.is_small_business ? invoice.small_business_note : null,
    },
    // Aus der Zeile, wie der Kleinunternehmer-Zustand auch: Der Ausgabepfad ist
    // eine Eigenschaft dieses Belegs (Spec 13).
    outputMode: invoice.output_mode,
  });
}

/**
 * Die Platzhalter-Nummer liegt in `number.ts` — das Formular braucht sie
 * ebenfalls und darf diese Datei nicht importieren (Spec 13). Hier steht nur
 * die Weiterreichung, damit die bestehenden Aufrufer eine Adresse behalten.
 */
export { placeholderNumber };

/** Schritt 1 — alles, was ohne Dokumenterzeugung entschieden werden kann. */
export function runGate(context: Context): GateProblem[] {
  const problems: GateProblem[] = [];

  // Die Stammdatenpruefung gilt dem Verkaeufer, der tatsaechlich ins Dokument
  // geht. Beim Storno ist das der eingefrorene Snapshot des Originals, nicht
  // das heutige Profil — ein seither geleertes Profil darf einen Storno nicht
  // blockieren. Die Vollstaendigkeit des Snapshots prueft
  // `assertProfileRequirements` im Generator und meldet sie als `format`.
  //
  // Der Ausgabepfad kommt aus der **Zeile**, nicht aus dem Profil (Spec 13):
  // Im Pfad `pdf_only` entfallen die drei CIUS-Kontaktangaben, weil kein XML
  // entsteht, das BR-DE-5/6/7 je durchliefe. Alles Uebrige bleibt gefordert —
  // der Ersatz fuer KoSIT ist `checkMandatoryFields` weiter unten, nicht eine
  // gelockerte Stammdatenpruefung.
  if (!context.draftOverride) {
    const readiness = getProfileReadiness(context.profile, context.invoice.output_mode);
    for (const missing of readiness.missing) {
      problems.push({
        source: "profile",
        field: missing.key,
        message: `${missing.label} fehlt in den Stammdaten (${missing.rule}).`,
      });
    }
  }

  if (context.items.length === 0) {
    problems.push({ source: "invoice", message: "Die Rechnung hat keine Position." });
  }

  if (!context.invoice.buyer_name?.trim()) {
    problems.push({ source: "invoice", message: "Der Rechnungsempfänger fehlt." });
  }

  return problems;
}

type BuiltArtifacts = {
  draft: InvoiceDraft;
  totals: InvoiceTotals;
  invoiceNumber: string;
  pdf: Uint8Array;
  /**
   * `null` im Ausgabepfad `pdf_only` (Spec 13) — und zwar an **beiden**
   * Stellen: Es wird kein XML eingebettet und keines serialisiert. Ein
   * erzeugtes CII, das niemand einbettet, niemand prueft und niemand
   * archiviert, waere ein Artefakt ohne Zustaendigen.
   */
  zugferdXml: string | null;
  xrechnungXml: string | null;
};

/**
 * Die Dokumente zu einer gegebenen Nummer erzeugen.
 *
 * Die Summen entstehen hier **neu** aus den gespeicherten Positionen — der
 * Generator bekommt sie, er rechnet nicht (Spec 06). Ein `total_*`-Wert aus der
 * Zeile wird nicht uebernommen; damit kann eine manipulierte Zeile keine
 * abweichende Summe ins Dokument bringen.
 *
 * `draft.outputMode` entscheidet, **was** entsteht (Spec 13): beide Formate
 * oder nur das Blatt. Die Verzweigung sitzt hier und an genau einer weiteren
 * Stelle (`validateAll`) — Nummernvergabe, Gap-Sicherheit, Snapshot und
 * Archivierung darunter sind fuer beide Pfade derselbe Code.
 */
async function buildArtifacts(
  draft: InvoiceDraft,
  invoiceNumber: string,
): Promise<BuiltArtifacts | GateProblem[]> {
  const totals = calculateTotals(draft);

  try {
    if (draft.outputMode === "pdf_only") {
      const result = await generatePdfOnly({
        draft,
        totals,
        invoiceNumber,
        // Siehe `generatePdfOnly`: Das Profil steuert hier ausschliesslich die
        // Erzeugungs-Anforderungen, nicht das Ausgabeformat.
        profile: "zugferd_en16931",
      });

      return {
        draft,
        totals,
        invoiceNumber,
        pdf: result.pdf,
        zugferdXml: null,
        xrechnungXml: null,
      };
    }

    const xrechnung = generateXRechnung({
      draft,
      totals,
      invoiceNumber,
      profile: "xrechnung_cii",
    });
    const zugferd = await generateZugferd({
      draft,
      totals,
      invoiceNumber,
      profile: "zugferd_en16931",
    });

    return {
      draft,
      totals,
      invoiceNumber,
      pdf: zugferd.pdf,
      zugferdXml: zugferd.xml,
      xrechnungXml: xrechnung.xml,
    };
  } catch (error: unknown) {
    // Fehlende Pflichtangabe: Die Meldung ergaenzt "fehlt", weil `problems` hier
    // nur den Feldnamen traegt.
    if (error instanceof MissingProfileFieldError) {
      return error.missing.map((field) => ({
        source: "format" as const,
        message: `${field} fehlt — ohne diese Angabe entsteht kein gültiges Dokument.`,
      }));
    }

    // Unzulaessige oder nicht darstellbare Zeichen (Review 03.08.2026). Diese
    // Meldungen sind bereits vollstaendige Saetze und nennen Feld und Zeichen —
    // sie werden unveraendert durchgereicht, statt sie in eine Schablone zu
    // pressen, die hier nicht passt.
    if (error instanceof GeneratorInputError) {
      return error.problems.map((problem) => ({
        source: "format" as const,
        message: problem,
      }));
    }

    throw error;
  }
}

/**
 * Das Gate. Reihenfolge ist stabil, damit die UI sie stabil anzeigt.
 *
 * **Zwei Pfade, kein Bypass** (`rules/invoicing.md`, guidelines 019):
 *
 *  - `erechnung` — KoSIT ueber beide XML-Fassungen, veraPDF ueber das PDF.
 *  - `pdf_only`  — veraPDF ueber das PDF **und** der Pflichtangaben-Check nach
 *    § 14 UStG. KoSIT entfaellt hier nicht aus Nachsicht, sondern weil es nichts
 *    zu pruefen gibt: Ein PDF ohne XML kann KoSIT gar nicht lesen. An seine
 *    Stelle tritt die einzige Pruefung, die den *Inhalt* dieses Belegs beurteilt.
 *
 * Beide Zweige koennen scheitern, beide werfen bei nicht erreichbarem Werkzeug,
 * und keiner von beiden hat einen Zweig, der ohne Pruefung `valid` meldet.
 */
async function validateAll(artifacts: BuiltArtifacts): Promise<ValidationSummary[]> {
  const validator = getValidator();
  await assertValidatorReady(validator);

  if (artifacts.zugferdXml === null || artifacts.xrechnungXml === null) {
    const pdf = await validator.validatePdfA(artifacts.pdf);

    return [
      { label: "Rechnung (veraPDF, PDF/A-3b)", ...summarize(pdf) },
      mandatoryFieldSummary(artifacts),
    ];
  }

  const xrechnung = await validator.validateXml(artifacts.xrechnungXml, "xrechnung_cii");
  const zugferdXml = await validator.validateXml(artifacts.zugferdXml, "zugferd_en16931");
  const pdf = await validator.validatePdfA(artifacts.pdf);

  return [
    { label: "XRechnung (KoSIT)", ...summarize(xrechnung) },
    { label: "ZUGFeRD-XML (KoSIT)", ...summarize(zugferdXml) },
    { label: "ZUGFeRD-PDF (veraPDF, PDF/A-3b)", ...summarize(pdf) },
  ];
}

/**
 * Der Pflichtangaben-Check als Pruefergebnis.
 *
 * Er sieht aus wie ein Validatorlauf, weil er einer ist — nur ohne JVM. Sein
 * „Rohbericht" ist die Liste selbst: Fuer den Nutzer ist die Feldliste die
 * Ausgabe, es gibt kein Werkzeugprotokoll dahinter, das sie erklaeren muesste.
 */
function mandatoryFieldSummary(artifacts: BuiltArtifacts): ValidationSummary {
  const problems = checkMandatoryFields(artifacts.draft, artifacts.totals, artifacts.invoiceNumber);
  const errors = problems.map((problem) => `${problem.field} fehlt (${problem.rule}).`);

  return {
    label: "Pflichtangaben (§ 14 UStG)",
    valid: problems.length === 0,
    engine: "pflichtangaben",
    errors,
    report:
      problems.length === 0
        ? "Alle Pflichtangaben nach § 14 Abs. 4 UStG sind vorhanden."
        : errors.join("\n"),
  };
}

function summarize(result: ValidationResult): Omit<ValidationSummary, "label"> {
  return {
    valid: result.valid,
    engine: result.engine,
    errors: result.errors,
    report: result.report,
  };
}

/** Fehlerhafte Pruefungen in Meldungen, die ein Mensch lesen kann. */
function validationProblems(validations: ValidationSummary[]): GateProblem[] {
  return validations
    .filter((v) => !v.valid)
    .flatMap((v) =>
      (v.errors.length > 0 ? v.errors : ["Prüfung fehlgeschlagen."]).map((message) => ({
        // Eine fehlende Pflichtangabe ist kein Formatproblem: Das Dokument ist
        // technisch einwandfrei, es sagt nur nicht alles, was es sagen muss.
        // Die Oberflaeche gruppiert danach, und „Format" schickte den Nutzer an
        // der Ursache vorbei.
        source: v.engine === "pflichtangaben" ? ("invoice" as const) : ("format" as const),
        message: `${v.label}: ${message}`,
      })),
    );
}

/**
 * Schritt 1 + 2 ohne Schritt 3 — fuer die Vorschau.
 *
 * Genau derselbe Code, den `finalizeInvoice` benutzt. Waere es eine zweite
 * Implementierung, koennte die Vorschau gruen zeigen und das Finalisieren
 * trotzdem scheitern.
 */
export async function runPreflight(context: Context): Promise<PreflightResult> {
  const gateProblems = runGate(context);
  if (gateProblems.length > 0) {
    return { ok: false, documentAvailable: false, problems: gateProblems, validations: [] };
  }

  return preflightDraft(
    contextDraft(context),
    placeholderNumber(context.profile, context.invoice.issue_date),
  );
}

/**
 * Preflight auf einem Draft, zu dem es noch keine Zeile gibt.
 *
 * Das braucht die **Storno-Vorschau** (Spec 08): Sie zeigt den Gegenbeleg,
 * bevor irgendetwas angelegt wurde. Wuerde sie dafuer erst einen Entwurf
 * schreiben, haette ein Abbruch eine verwaiste Zeile hinterlassen — und ein
 * eigener Pruefpfad waere eine zweite Wahrheit neben `runPreflight`.
 *
 * Es ist derselbe Code: Erzeugung, Validierung und Ergebnisform kommen aus
 * denselben Funktionen, die auch das Finalisieren durchlaeuft.
 */
export async function preflightDraft(
  draft: InvoiceDraft,
  invoiceNumber: string,
): Promise<PreflightResult> {
  const built = await buildArtifacts(draft, invoiceNumber);
  if (Array.isArray(built)) {
    return { ok: false, documentAvailable: false, problems: built, validations: [] };
  }

  const validations = await validateAll(built);
  const problems = validationProblems(validations);

  if (problems.length > 0) {
    return {
      ok: false,
      // Das Dokument existiert — es haelt nur die Regeln nicht ein. Der Nutzer
      // soll genau das sehen koennen.
      documentAvailable: true,
      validations,
      problems,
    };
  }

  return { ok: true, documentAvailable: true, totals: built.totals, validations };
}

/** Das erzeugte Vorschau-PDF — dasselbe Dokument, das der Preflight geprueft hat. */
export async function buildPreviewPdf(context: Context): Promise<Uint8Array | GateProblem[]> {
  return buildDraftPdf(
    contextDraft(context),
    placeholderNumber(context.profile, context.invoice.issue_date),
  );
}

/** Wie `buildPreviewPdf`, aber fuer einen Draft ohne Zeile (Storno-Vorschau). */
export async function buildDraftPdf(
  draft: InvoiceDraft,
  invoiceNumber: string,
): Promise<Uint8Array | GateProblem[]> {
  const built = await buildArtifacts(draft, invoiceNumber);
  return Array.isArray(built) ? built : built.pdf;
}

/**
 * BT-25/BT-26 einer Storno-Zeile nachschlagen.
 *
 * Das einzige Draft-Feld, das nicht auf der eigenen Zeile steht — es haengt an
 * `cancels_invoice_id`. Fuer eine regulaere Rechnung ist die Antwort `null`.
 */
async function precedingRef(context: Context): Promise<PrecedingInvoice | null> {
  const precedingId = context.invoice.cancels_invoice_id;
  if (!precedingId) return null;

  const { data } = await context.supabase
    .from("invoices")
    .select("number, issue_date")
    .eq("id", precedingId)
    .eq("organization_id", context.organizationId)
    .maybeSingle();

  return data?.number ? { number: data.number, issueDate: data.issue_date } : null;
}

/**
 * Fehlende Artefakte einer festgeschriebenen Rechnung wiederherstellen.
 *
 * Der Grund, warum es das gibt: Zwischen `finalize_invoice` und der
 * Archivierung liegt ein Fenster, in dem die Nummer schon vergeben ist. Faellt
 * dort der Storage aus, war die Rechnung bis zum Review vom 04.08.2026
 * dauerhaft beschaedigt — die Zeile unveraenderbar, `artifact_pdf_path` auf ein
 * Objekt, das es nie gab, und `preview` wie `download` antworteten fuer immer
 * mit 404.
 *
 * Reparieren kann man das nur, weil die Erzeugung deterministisch ist: Aus der
 * unveraenderbaren Zeile und ihrem `seller_snapshot` entsteht byte-genau
 * dasselbe Dokument wie damals. Genau diese Zusage steht als Akzeptanzkriterium
 * in Spec 07 — sie war bis hierher nur nie eingeloest.
 */
async function repairArtifacts(
  context: Context,
): Promise<{ repaired: ArtifactKind[]; problems: GateProblem[] }> {
  const { invoice } = context;

  // Spec 13: Bei `pdf_only` gibt es keinen XML-Pfad, und sein Fehlen ist kein
  // Defekt — deshalb wird er nur dort verlangt, wo er entstehen musste.
  const kinds = expectedArtifacts(invoice.output_mode);
  const xmlPathRequired = kinds.includes("xrechnung_xml");

  if (
    !invoice.number ||
    !invoice.artifact_pdf_path ||
    (xmlPathRequired && !invoice.artifact_xml_path)
  ) {
    // Ohne Nummer oder Pfadreferenz ist die Zeile nicht durch diesen Ablauf
    // festgeschrieben worden. Die Spalten sind unveraenderbar, also laesst sich
    // das hier nicht heilen — und dann wird es benannt, nicht kaschiert.
    return {
      repaired: [],
      problems: [
        {
          source: "invoice",
          message:
            "Zu dieser Rechnung sind keine Artefakt-Referenzen hinterlegt. Sie wurde nicht über den regulären Ablauf festgeschrieben und lässt sich nicht nachträglich vervollständigen.",
        },
      ],
    };
  }

  // Review A-M1: nicht nur „liegt etwas da?", sondern „liegt die Rechnung
  // da?" — Existenz **und** Pruefsumme. Vorher galt eine Faelschung, die nach
  // einem gescheiterten Upload im Fenster abgelegt wurde, still als
  // vollstaendiges Archiv.
  const checks = await ensureArtifacts(context, kinds);
  return {
    repaired: checks.filter((check) => check.ok && check.state === "repaired").map((check) => check.kind),
    problems: checks.flatMap((check) => (check.ok ? [] : [{ source: "invoice" as const, message: check.message }])),
  };
}

export type ArtifactCheck =
  | { ok: true; kind: ArtifactKind; sha256: string; state: "confirmed" | "repaired" }
  | { ok: false; kind: ArtifactKind; message: string };

const LEGACY_MISMATCH_MESSAGE =
  "Das archivierte Dokument weicht von einer Neuerzeugung ab. Es stammt aus der Zeit vor der Prüfsummen-Bestätigung " +
  "und wird nicht automatisch ersetzt, damit kein Original verloren geht. Es wird bis zur Klärung nicht ausgeliefert.";

/**
 * Review A-M1: Liegt im Archiv nachweislich die Rechnung? Erst dann darf
 * ausgeliefert werden (Download, Vorschau, Mail-Anhang, ZIP-Export).
 *
 * 1. Bestaetigte Pruefsumme vorhanden → fertig (das Objekt ist danach weder
 *    ersetz- noch loeschbar).
 * 2. Objekt passt zu einer Reservierung des Servers → bestaetigen.
 * 3. Sonst deterministisch neu erzeugen (Nutzerentscheidung 23.11.2026):
 *    fehlend oder untergeschoben → ablegen bzw. ersetzen und bestaetigen;
 *    Altbestand mit Abweichung → sperren, nie ersetzen.
 */
export async function ensureArtifact(context: Context, kind: ArtifactKind): Promise<ArtifactCheck> {
  const [check] = await ensureArtifacts(context, [kind]);
  return check;
}

async function ensureArtifacts(context: Context, kinds: readonly ArtifactKind[]): Promise<ArtifactCheck[]> {
  const { invoice, supabase, organizationId } = context;

  // Hoechstens eine Neuerzeugung je Aufruf — sie baut PDF und XML zugleich.
  let built: Promise<BuiltArtifacts | GateProblem[]> | null = null;
  const build = async () => {
    built ??= precedingRef(context).then((preceding) =>
      buildArtifacts(finalizedToDraft(invoice, context.items, preceding), invoice.number ?? ""),
    );
    return built;
  };

  const results: ArtifactCheck[] = [];
  for (const kind of kinds) {
    const path = kind === "zugferd_pdf" ? invoice.artifact_pdf_path : invoice.artifact_xml_path;
    if (invoice.status === "draft" || !invoice.number || !path) {
      results.push({ ok: false, kind, message: "Zu dieser Rechnung ist kein archiviertes Dokument vorhanden." });
      continue;
    }

    try {
      const confirmed = await confirmedArtifactHash(supabase, invoice.id, kind);
      if (confirmed) {
        results.push({ ok: true, kind, sha256: confirmed, state: "confirmed" });
        continue;
      }

      const stored = await readArtifact(supabase, path);
      const storedHash = stored ? digest(stored) : null;
      const refs = await artifactReferenceHashes(supabase, invoice.id, kind);

      const first = decideArtifact({ storedHash, refs });
      if (first.action === "confirm") {
        await confirmMatchingArtifact(supabase, organizationId, invoice.id, kind, first.sha256);
        results.push({ ok: true, kind, sha256: first.sha256, state: "confirmed" });
        continue;
      }

      // Die Neuerzeugung kostet (PDF-Bau, Validatoren) und laeuft auch aus
      // GET-Routen; sie zaehlt deshalb gegen dasselbe Limit wie die Vorschau.
      const limit = await checkRateLimit("preview");
      if (!limit.allowed) {
        results.push({
          ok: false,
          kind,
          message: `Zu viele Prüfungen in kurzer Folge. Bitte in ${limit.retryAfterSeconds} Sekunden erneut versuchen.`,
        });
        continue;
      }

      const artifacts = await build();
      if (Array.isArray(artifacts)) {
        results.push({ ok: false, kind, message: artifacts.map((problem) => problem.message).join(" ") });
        continue;
      }
      const bytes =
        kind === "zugferd_pdf"
          ? artifacts.pdf
          : artifacts.xrechnungXml === null
            ? null
            : new TextEncoder().encode(artifacts.xrechnungXml);
      if (!bytes) {
        results.push({ ok: false, kind, message: "Zu dieser Rechnung gehört kein XML." });
        continue;
      }

      const second = decideArtifact({ storedHash, refs, regeneratedHash: digest(bytes) });
      if (second.action === "block_legacy") {
        logArtifactEvent({ code: "artifact_legacy_mismatch", organizationId, invoiceId: invoice.id, kind });
        results.push({ ok: false, kind, message: LEGACY_MISMATCH_MESSAGE });
        continue;
      }

      const [archived] = await archiveArtifacts({
        supabase,
        organizationId,
        invoiceId: invoice.id,
        pdf: artifacts.pdf,
        xml: artifacts.xrechnungXml,
        kinds: [kind],
      });
      results.push({
        ok: true,
        kind,
        sha256: archived.sha256,
        state: archived.state === "verified" ? "confirmed" : "repaired",
      });
    } catch (error: unknown) {
      if (!(error instanceof ArtifactMismatchError)) {
        logArtifactEvent({ code: "artifact_integrity_failed", organizationId, invoiceId: invoice.id, kind });
      }
      results.push({
        ok: false,
        kind,
        message:
          error instanceof ReconstructionError || error instanceof ArtifactMismatchError
            ? error.message
            : `Das archivierte Dokument ließ sich nicht prüfen: ${
                error instanceof Error ? error.message : "unbekannter Fehler"
              }`,
      });
    }
  }
  return results;
}

/**
 * Der vollstaendige Flow.
 *
 * Idempotent: Auf einer bereits finalisierten Rechnung entsteht keine zweite
 * Nummer und kein zweites Dokument. Anders als bis zum 04.08.2026 ist der
 * zweite Aufruf aber kein reines No-op mehr — er stellt her, was beim ersten
 * Mal nicht angekommen ist.
 */
export async function finalizeInvoice(context: Context): Promise<FinalizeResult> {
  // --- Idempotenz + Reparatur ----------------------------------------------
  if (context.invoice.status === "finalized") {
    const { repaired, problems } = await repairArtifacts(context);
    return {
      status: "already_finalized",
      number: context.invoice.number ?? "",
      pdfPath: context.invoice.artifact_pdf_path,
      xmlPath: context.invoice.artifact_xml_path,
      repaired,
      problems,
    };
  }

  if (context.invoice.status === "cancelled") {
    return {
      status: "blocked",
      validations: [],
      problems: [{ source: "invoice", message: "Diese Rechnung ist storniert." }],
    };
  }

  // --- Belegart -------------------------------------------------------------
  // Ein Gegenbeleg entsteht ausschliesslich im Storno-Ablauf, und der gibt sich
  // ueber `draftOverride` zu erkennen (siehe `Context`). Steht hier eine
  // 384-Zeile ohne ihn, ist sie an der Orchestrierung vorbei angelegt worden —
  // `invoice_insert` laesst jede Entwurfszeile zu, `document_type` und
  // `cancels_invoice_id` eingeschlossen.
  //
  // Bis zum Review am 07.08.2026 fehlte diese Pruefung (Befund R1). Sie war der
  // Zugang zum eigentlichen Schaden: Ein so festgeschriebener 384er wurde von
  // `cancel_invoice` als Gegenbeleg akzeptiert, und das Original ging
  // unveraenderbar auf `cancelled`, ohne dass je ein Spiegelbeleg entstand.
  //
  // Die Datenbank weist denselben Fall inzwischen ebenfalls ab
  // (`assert_storno_mirror`). Hier steht er trotzdem, weil die Meldung dort auf
  // Betraege zeigt und nicht auf den Weg — der Nutzer soll lesen, was er tun
  // soll, nicht was rechnerisch nicht aufging.
  //
  // Der Zweig sitzt **nach** der Idempotenz oben: Ein bereits festgeschriebener
  // Storno-Beleg muss sich weiterhin reparieren lassen (Spec 07, Befund S3).
  if (context.invoice.document_type === 384 && !context.draftOverride) {
    return {
      status: "blocked",
      validations: [],
      problems: [
        {
          source: "invoice",
          message:
            "Eine Stornorechnung wird nicht einzeln festgeschrieben, sondern entsteht im Storno-Vorgang der Rechnung, die sie aufhebt.",
        },
      ],
    };
  }

  // --- 1 + 2: Gate und Preflight -------------------------------------------
  const preflight = await runPreflight(context);
  if (!preflight.ok) {
    return { status: "blocked", problems: preflight.problems, validations: preflight.validations };
  }

  // --- 3: Commit ------------------------------------------------------------
  // Snapshot und Referenzen gehen **mit** in den Aufruf: Nach dem Umlegen auf
  // `finalized` laesst der Immutability-Trigger keinen weiteren Schreibzugriff
  // mehr zu (siehe Migration `finalize_invoice_with_snapshot`).
  const draft = contextDraft(context);
  const pdfPath = artifactPath(context.organizationId, context.invoice.id, "zugferd_pdf");
  // Spec 13: `pdf_only` archiviert genau eine Datei. Die Spalte bleibt leer und
  // ist danach unveraenderbar — ein Pfad auf ein Objekt, das nie entsteht, waere
  // dauerhaft ein 404 auf einen Beleg, den es gibt.
  const xmlPath = expectedArtifacts(draft.outputMode).includes("xrechnung_xml")
    ? artifactPath(context.organizationId, context.invoice.id, "xrechnung_xml")
    : null;

  if (!context.fingerprint) {
    // Ein Aufrufer, der den Kontext ohne Fingerabdruck geladen hat, darf nicht
    // festschreiben — sonst waere die TOCTOU-Sperre eine Option statt einer
    // Regel.
    return {
      status: "blocked",
      validations: preflight.validations,
      problems: [
        {
          source: "invoice",
          message:
            "Der Zustandsnachweis für das Festschreiben fehlt. Bitte die Seite neu laden und erneut prüfen.",
        },
      ],
    };
  }

  let token: string;
  try {
    token = gateToken();
  } catch (error: unknown) {
    if (error instanceof GateSecretMissingError) {
      return {
        status: "blocked",
        validations: preflight.validations,
        problems: [{ source: "invoice", message: error.message }],
      };
    }
    throw error;
  }

  // Die Summen gehen **mit** in den Aufruf. Bis zum Review am 03.08.2026 tat das
  // niemand: Die Zeile behielt die Werte, die beim Speichern des Entwurfs
  // hineingeschrieben wurden, und der Beleg entstand aus der Neuberechnung des
  // Preflights. Wer die Betragsspalten direkt ueber PostgREST setzte, bekam so
  // eine festgeschriebene — und damit unveraenderbare — Zeile, die dem eigenen
  // Dokument widersprach. `finalize_invoice` rechnet die Werte ausserdem
  // unabhaengig aus den Positionen nach und weist die Nummernvergabe ab, wenn
  // sie nicht zusammenpassen.
  const { data: number, error } = await context.supabase.rpc("finalize_invoice", {
    p_invoice_id: context.invoice.id,
    p_gate_token: token,
    p_fingerprint: context.fingerprint,
    p_seller_snapshot: draft.seller,
    p_spec_version: specVersionFor(draft.outputMode),
    p_artifact_pdf_path: pdfPath,
    // Weggelassen statt `null` uebergeben: Die generierten Typen fuehren den
    // Parameter als optional (er hat in SQL den Default `null`), und das
    // Weglassen trifft genau denselben Wert. Ein aufgezwungenes `null` waere
    // ein Cast an einer Stelle, an der die Signatur bereits das Richtige sagt.
    p_artifact_xml_path: xmlPath ?? undefined,
    p_total_net: numeric(preflight.totals.taxBasisTotal),
    p_total_tax: numeric(preflight.totals.taxTotal),
    p_total_gross: numeric(preflight.totals.grandTotal),
    p_tax_breakdown: preflight.totals.groups,
  });

  if (error || !number) {
    return {
      status: "blocked",
      validations: preflight.validations,
      problems: [
        {
          source: "invoice",
          message: `Die Rechnungsnummer konnte nicht vergeben werden: ${error?.message ?? "unbekannter Fehler"}`,
        },
      ],
    };
  }

  // --- 4: Finale Artefakte mit der echten Nummer ---------------------------
  // Ab hier ist nichts mehr rueckgaengig zu machen. Jeder Fehlerpfad in diesem
  // Abschnitt endet deshalb in `incomplete` — nie in `blocked`, denn die Nummer
  // ist vergeben.
  const built = await buildArtifacts(draft, number);
  if (Array.isArray(built)) {
    return {
      status: "incomplete",
      number,
      pdfPath,
      xmlPath,
      problems: built,
      validations: preflight.validations,
    };
  }

  const problems: GateProblem[] = [];
  let finalValidations: ValidationSummary[] = [];

  try {
    finalValidations = await validateAll(built);
    problems.push(...validationProblems(finalValidations));
  } catch (error: unknown) {
    if (!(error instanceof ValidatorUnavailableError)) throw error;
    // Nicht geprueft ist nicht ungueltig — aber nach dem Commit hilft das
    // niemandem mehr, es muss sichtbar sein.
    problems.push({
      source: "format",
      message: `Die Nachprüfung des festgeschriebenen Dokuments konnte nicht durchgeführt werden: ${error.message}`,
    });
  }

  // Archiviert wird **auch dann**, wenn die Nachpruefung etwas gefunden hat.
  // Die Zeile verweist bereits auf diese Pfade und ist unveraenderbar; ein
  // zurueckgehaltenes Dokument waere ein dauerhaftes 404 auf einem Beleg, den
  // es gibt. Der Befund gehoert in die Antwort, nicht in ein fehlendes Objekt.
  try {
    await archiveArtifacts({
      supabase: context.supabase,
      organizationId: context.organizationId,
      invoiceId: context.invoice.id,
      pdf: built.pdf,
      xml: built.xrechnungXml,
    });
  } catch (error: unknown) {
    // Der Punkt hinter der Ursache ist kein Schoenheitsfehler: Ohne ihn laufen
    // die beiden Saetze im Panel ineinander („… policy Ein erneuter Aufruf …"),
    // und die Handlungsanweisung liest sich als Teil der Fehlermeldung. Im
    // Visual Verification Loop am 05.08.2026 gesehen, nicht im Code.
    const cause = error instanceof Error ? error.message.trim() : "unbekannter Fehler";
    problems.push({
      source: "invoice",
      message:
        `Die Rechnung wurde unter der Nummer ${number} festgeschrieben, aber die Archivierung ist gescheitert: ` +
        `${cause}${/[.!?]$/.test(cause) ? "" : "."} ` +
        "Ein erneuter Aufruf des Festschreibens holt die fehlenden Dokumente nach.",
    });
  }

  if (problems.length > 0) {
    return { status: "incomplete", number, pdfPath, xmlPath, problems, validations: finalValidations };
  }

  return { status: "finalized", number, pdfPath, xmlPath, validations: finalValidations };
}

export { ValidatorUnavailableError };
