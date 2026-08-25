import { serializeCii } from "@/lib/invoice/generate/cii/serialize";
import { generateInvoicePdf } from "@/lib/invoice/generate/pdf/build";
import { PDF_ONLY_SPEC_VERSION, PROFILE_CONFIG } from "@/lib/invoice/generate/profiles";
import type { GenerationInput } from "@/lib/invoice/generate/types";

/**
 * Assembler — die oeffentliche Schnittstelle des Generators.
 *
 * Liefert **Bytes**, keine Persistenz: Speichern in Supabase Storage,
 * Download-Buttons und die Formatwahl pro Rechnung gehoeren zu Spec 07/09.
 * Der Generator weiss nicht, was mit seinem Ergebnis passiert — und rechnet
 * nichts (Spec 06, AK).
 */

export type XRechnungResult = {
  profile: "xrechnung_cii";
  specVersion: string;
  fileName: string;
  xml: string;
};

export type ZugferdResult = {
  profile: "zugferd_en16931";
  specVersion: string;
  fileName: string;
  pdf: Uint8Array;
  /** Dasselbe XML, das im PDF steckt — fuer Validierung und Debugging. */
  xml: string;
};

/** Dateinamen ohne Sonderzeichen: die Rechnungsnummer kann ein Praefix mit
 *  Bindestrichen tragen, aber nichts, was ein Dateisystem stoert. */
function safeName(invoiceNumber: string): string {
  return invoiceNumber.replace(/[^A-Za-z0-9._-]/g, "_");
}

export function generateXRechnung(input: GenerationInput): XRechnungResult {
  if (input.profile !== "xrechnung_cii") {
    throw new Error(
      `generateXRechnung erwartet das Profil "xrechnung_cii", bekam "${input.profile}".`,
    );
  }

  return {
    profile: "xrechnung_cii",
    specVersion: PROFILE_CONFIG.xrechnung_cii.specVersion,
    fileName: `${safeName(input.invoiceNumber)}.xml`,
    xml: serializeCii(input),
  };
}

export async function generateZugferd(input: GenerationInput): Promise<ZugferdResult> {
  if (input.profile !== "zugferd_en16931") {
    throw new Error(
      `generateZugferd erwartet das Profil "zugferd_en16931", bekam "${input.profile}".`,
    );
  }

  // Erst das XML, dann das PDF um dasselbe XML herum — nicht zweimal
  // serialisieren. Sonst koennten Anhang und geprueftes Dokument auseinandergehen.
  const xml = serializeCii(input);
  const pdf = await generateInvoicePdf(input, xml);

  return {
    profile: "zugferd_en16931",
    specVersion: PROFILE_CONFIG.zugferd_en16931.specVersion,
    fileName: `${safeName(input.invoiceNumber)}.pdf`,
    pdf,
    xml,
  };
}

export type PdfOnlyResult = {
  specVersion: string;
  fileName: string;
  pdf: Uint8Array;
};

/**
 * Der Ausgabepfad „sonstige Rechnung" (Spec 13, guidelines 019).
 *
 * Dasselbe Blatt wie die ZUGFeRD-Variante, nur ohne Anhang — es entsteht
 * **kein** XML, auch nicht als Nebenprodukt: Ein serialisiertes CII, das
 * niemand einbettet und niemand prueft, waere ein Artefakt ohne Zustaendigen.
 *
 * Das Profil im `input` bleibt `zugferd_en16931`, obwohl kein ZUGFeRD
 * entsteht. Der Grund ist eng: Der Builder liest daraus ausschliesslich die
 * **Erzeugungs**-Anforderungen (`assertProfileRequirements` — Pflichtfelder,
 * zulaessige Zeichen, darstellbare Glyphen), und von den beiden Profilen ist
 * das ZUGFeRD-Profil das, welches nichts E-Rechnungs-Spezifisches verlangt:
 * keine Leitweg-ID, kein Verkaeufer-Kontakt, keine Zahlungsart. Was der Beleg
 * inhaltlich tragen muss, entscheidet fuer diesen Pfad ohnehin nicht das
 * Profil, sondern `checkMandatoryFields` (§ 14 UStG).
 */
export async function generatePdfOnly(input: GenerationInput): Promise<PdfOnlyResult> {
  return {
    specVersion: PDF_ONLY_SPEC_VERSION,
    fileName: `${safeName(input.invoiceNumber)}.pdf`,
    pdf: await generateInvoicePdf(input, null),
  };
}

export { serializeCii };
export { MissingProfileFieldError } from "@/lib/invoice/generate/types";
export type { GenerationInput } from "@/lib/invoice/generate/types";
export { PROFILE_CONFIG, INVOICE_PROFILES } from "@/lib/invoice/generate/profiles";
export type { InvoiceProfile } from "@/lib/invoice/generate/profiles";
