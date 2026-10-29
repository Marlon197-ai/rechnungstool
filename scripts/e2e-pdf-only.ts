/**
 * End-to-end-Verifikation des Ausgabepfads „sonstige Rechnung" (Spec 13)
 * gegen die LAUFENDE App.
 *
 *   FINALIZE_GATE_SECRET=<wert> npm run dev      (in einem zweiten Terminal)
 *   npx tsx scripts/e2e-pdf-only.ts
 *
 * Kein Unit-Test: Es laufen die echten Route Handler, das echte Gate (veraPDF
 * und der Pflichtangaben-Check statt KoSIT), die echte Nummernvergabe und die
 * echte Archivierung — mit der Session eines echten Nutzers, also unter
 * scharfer RLS.
 *
 * Was `scripts/check-pdf-only.ts` an der Erzeugung belegt (anhangloses PDF/A-3b,
 * keine Anhangspur, greifender Pflichtangaben-Check), belegt dieses Skript am
 * **Weg durch die Anwendung**: dass derselbe gap-sichere Ablauf aus Spec 07
 * gilt, dass das Gate nicht weicher geworden ist, und dass am Ende genau ein
 * Artefakt im Archiv liegt.
 *
 * Voraussetzung:
 *  - `npm run dev` laeuft auf Port 3000 **mit** `FINALIZE_GATE_SECRET`,
 *  - die Testnutzer `import-a@example.test` / `import-b@example.test` existieren
 *    (Passwort in `E2E_PASSWORD`, Profil von A rechnungsbereit).
 *
 * Das Skript legt seine Entwuerfe **selbst** an — ueber PostgREST mit der
 * Session des Nutzers, also auf demselben RLS-Weg wie das Formular, und ueber
 * `invoiceRow`/`itemRows`, also mit derselben Projektion. Was blockiert wird,
 * raeumt es am Ende wieder weg; was festgeschrieben wurde, bleibt stehen — eine
 * festgeschriebene Zeile ist unveraenderbar, und das ist der Punkt der Uebung.
 *
 * **Reihenfolge ist Teil der Aussage:** Die drei Faelle, die am Gate scheitern
 * muessen, laufen zuerst. Bekommt der gueltige PDF-only-Beleg danach die
 * unmittelbar naechste Nummer, ist bewiesen, dass keiner von ihnen eine
 * verbrannt hat (Akzeptanzkriterium „Gap-Sicherheit gilt unveraendert").
 */

import { mkdir, writeFile } from "node:fs/promises";

import { createServerClient } from "@supabase/ssr";
import JSZip from "jszip";

import { loadEnv, requireE2EPassword } from "./load-env";
import { AUTH_COOKIE_OPTIONS } from "@/lib/supabase/cookie-options";
import { ARTIFACT_BUCKET } from "@/lib/invoice/archive";
import { sellerFromProfile } from "@/lib/invoice/adapters/form";
import { invoiceDraftSchema, type InvoiceDraft } from "@/lib/invoice/draft/schema";
import { calculateTotals } from "@/lib/invoice/tax/engine";
import { invoiceRow, itemRows } from "@/lib/invoice/rows";

loadEnv();

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const SUPABASE_KEY = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;
const PASSWORD = requireE2EPassword();
const REPORT_DIR = process.env.E2E_REPORT_DIR ?? "out/spec13";

/** Der § 19-Hinweis des Belegs — er wird zum Befreiungsgrund BT-120 (019a). */
const SMALL_BUSINESS_NOTE = "Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.";

/** Merkmale, an denen ein eingebettetes CII im PDF erkennbar waere. */
const ATTACHMENT_MARKERS = ["/EmbeddedFiles", "factur-x.xml", "AFRelationship", "/AF"] as const;

let failures = 0;

function check(label: string, ok: boolean, detail = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "OK  " : "ROT "} ${label}${detail ? `  — ${detail}` : ""}`);
}

type Session = {
  cookie: string;
  supabase: ReturnType<typeof createServerClient>;
};

/** Anmelden und den Cookie-Kopf bauen, den die App erwartet (wie in 07/08). */
async function signIn(email: string): Promise<Session> {
  const jar = new Map<string, string>();

  const supabase = createServerClient(SUPABASE_URL, SUPABASE_KEY, {
    cookieOptions: AUTH_COOKIE_OPTIONS,
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (list) => list.forEach(({ name, value }) => jar.set(name, value)),
    },
  });

  const { error } = await supabase.auth.signInWithPassword({ email, password: PASSWORD });
  if (error) throw new Error(`Anmeldung ${email} fehlgeschlagen: ${error.message}`);

  return { cookie: [...jar].map(([name, value]) => `${name}=${value}`).join("; "), supabase };
}

type Json = Record<string, unknown>;

async function post(path: string, cookie: string, body?: Json) {
  const response = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify(body ?? {}),
    redirect: "manual",
  });

  const buffer = new Uint8Array(await response.arrayBuffer());
  const text = new TextDecoder().decode(buffer);
  let json: Json | null = null;
  try {
    json = JSON.parse(text) as Json;
  } catch {
    json = null;
  }
  return { status: response.status, json, text, bytes: buffer };
}

async function get(path: string, cookie: string, follow = false) {
  const response = await fetch(`${BASE}${path}`, {
    headers: { cookie },
    redirect: follow ? "follow" : "manual",
  });
  const buffer = new Uint8Array(await response.arrayBuffer());
  return {
    status: response.status,
    contentType: response.headers.get("content-type") ?? "",
    bytes: buffer,
    body: new TextDecoder().decode(buffer),
  };
}

const isPdf = (bytes: Uint8Array) => new TextDecoder().decode(bytes.slice(0, 5)) === "%PDF-";

/**
 * PDF-Bytes als Text, um nach Strukturmerkmalen zu suchen.
 *
 * Latin-1 statt UTF-8, aus demselben Grund wie in `check-pdf-only.ts`: Der
 * Bytestrom enthaelt Fontdaten, die keine gueltige UTF-8-Sequenz sind, und ein
 * ersetztes Zeichen koennte ein gesuchtes Muster zerstoeren.
 */
const asLatin1 = (bytes: Uint8Array) => new TextDecoder("latin1").decode(bytes);

type GateProblem = { source?: string; message?: string };
type ValidationSummary = { label?: string; valid?: boolean; engine?: string; report?: string };

type FinalizeResponse = {
  status?: string;
  number?: string;
  pdfPath?: string;
  xmlPath?: string | null;
  repaired?: string[];
  problems?: GateProblem[];
  validations?: ValidationSummary[];
};

type StornoResponse = {
  status?: string;
  storno?: { id?: string; number?: string };
  problems?: GateProblem[];
  validations?: ValidationSummary[];
};

async function dumpReports(prefix: string, validations: ValidationSummary[]): Promise<void> {
  await mkdir(REPORT_DIR, { recursive: true });
  for (const [index, validation] of validations.entries()) {
    await writeFile(
      `${REPORT_DIR}/${prefix}-${index}-${validation.engine}.txt`,
      validation.report ?? "",
      "utf8",
    );
  }
}

/** Die Meldungen eines geblockten Laufs als eine Zeile. */
const messagesOf = (json: FinalizeResponse | null) =>
  json?.problems?.map((problem) => problem.message ?? "").join(" | ") ?? "";

async function main(): Promise<void> {
  const emailA = process.env.E2E_EMAIL_A ?? "import-a@example.test";
  const emailB = process.env.E2E_EMAIL_B ?? "import-b@example.test";

  const a = await signIn(emailA);
  const b = await signIn(emailB);
  console.log(`Angemeldet: ${emailA} / ${emailB}`);

  const { data: membership } = await a.supabase
    .from("memberships")
    .select("organization_id")
    .limit(1)
    .single();
  const organizationId = (membership as { organization_id?: string } | null)?.organization_id;
  if (!organizationId) throw new Error("Kein Mandant fuer den Testnutzer gefunden.");

  const { data: profileRow } = await a.supabase
    .from("profiles")
    .select("*")
    .eq("organization_id", organizationId)
    .single();
  if (!profileRow) throw new Error("Zu diesem Mandanten existiert kein Profil.");
  // Der Client wird ohne `Database`-Generic erzeugt (wie in den anderen
  // e2e-Skripten); die Zeile kommt deshalb untypisiert an.
  const seller = sellerFromProfile(profileRow as Parameters<typeof sellerFromProfile>[0]);
  console.log(`Mandant:    ${organizationId}\n`);

  // ==========================================================================
  // 0 — Entwuerfe anlegen
  // ==========================================================================
  // Alle fuenf entstehen aus **einem** Bauplan; die Faelle unterscheiden sich
  // nur in dem einen Feld, um das es jeweils geht. Ein zweiter Satz Fixtures
  // waere ein zweiter Satz Wahrheiten.
  const baseDraft = (overrides: Partial<InvoiceDraft> = {}): InvoiceDraft =>
    invoiceDraftSchema.parse({
      documentType: 380,
      currency: "EUR",
      issueDate: new Date().toISOString().slice(0, 10),
      serviceDate: null,
      buyerReference: null,
      notes: null,
      precedingInvoice: null,
      seller,
      buyer: {
        name: "Privatkunde Meyer",
        addressLine1: "Wiesenweg 4",
        addressLine2: null,
        postalCode: "34117",
        city: "Kassel",
        countryCode: "DE",
        vatId: null,
        email: "meyer@example.test",
      },
      lines: [
        {
          description: "Beratungsleistung Spec 13",
          quantity: "2",
          unitPrice: "100.00",
          taxRate: "19",
          taxCategory: "S",
          unitCode: "C62",
        },
      ],
      smallBusiness: { active: false, note: null },
      outputMode: "pdf_only",
      ...overrides,
    });

  /** Kleinunternehmer-Variante: 0 %, Kategorie `E`, Grund aus dem Hinweistext. */
  const smallBusinessDraft = (note: string | null): InvoiceDraft =>
    baseDraft({
      lines: [
        {
          description: "Beratungsleistung ohne USt",
          quantity: "2",
          unitPrice: "100.00",
          taxRate: "0",
          taxCategory: "E",
          unitCode: "C62",
        },
      ],
      smallBusiness: { active: true, note },
    });

  async function insertDraft(label: string, draft: InvoiceDraft): Promise<string> {
    const totals = calculateTotals(draft);
    const { data, error } = await a.supabase
      .from("invoices")
      .insert({ organization_id: organizationId, status: "draft", ...invoiceRow(draft, totals) })
      .select("id")
      .single();
    if (error || !data) throw new Error(`Entwurf "${label}" nicht angelegt: ${error?.message}`);

    const id = (data as { id: string }).id;
    const { error: itemsError } = await a.supabase
      .from("invoice_items")
      .insert(itemRows(id, draft, totals));
    if (itemsError) throw new Error(`Positionen "${label}" nicht angelegt: ${itemsError.message}`);
    return id;
  }

  console.log("0 — Entwuerfe");
  const pdfOkId = await insertDraft("pdf-only gueltig", baseDraft());
  // Nur die Strasse fehlt: EN 16931 verlangt sie nicht (BT-50 ist optional),
  // § 14 UStG schon. Fehlten auch PLZ oder Ort, braeche bereits die
  // Profilpruefung des Generators ab, und der Pflichtangaben-Check — der Ersatz
  // fuer KoSIT, um den es hier geht — liefe gar nicht erst.
  const pdfIncompleteId = await insertDraft(
    "pdf-only ohne Strasse des Empfaengers",
    baseDraft({
      buyer: {
        name: "Privatkunde Meyer",
        addressLine1: null,
        addressLine2: null,
        postalCode: "34117",
        city: "Kassel",
        countryCode: "DE",
        vatId: null,
        email: "meyer@example.test",
      },
    }),
  );
  const kleinId = await insertDraft("kleinunternehmer + pdf-only", smallBusinessDraft(SMALL_BUSINESS_NOTE));
  const kleinOhneHinweisId = await insertDraft(
    "kleinunternehmer ohne Hinweistext",
    smallBusinessDraft(null),
  );
  // Der Gegenbeleg zum Bypass-Test: E-Rechnung ohne Kaeufer-E-Mail (BT-49) —
  // der Fall, an dem KoSIT nachweislich haengenbleibt (Spec 07). Die Leitweg-ID
  // (BT-10) ist gesetzt, sonst braeche schon die Profilpruefung des Generators
  // ab und KoSIT kaeme nie an die Reihe.
  const erechnungKaputtId = await insertDraft(
    "e-rechnung ohne BT-49",
    baseDraft({
      outputMode: "erechnung",
      buyerReference: "04011000-12345-34",
      buyer: {
        name: "Kunden AG",
        addressLine1: "Hauptstraße 1",
        addressLine2: null,
        postalCode: "60311",
        city: "Frankfurt",
        countryCode: "DE",
        vatId: null,
        email: null,
      },
    }),
  );
  check("Fuenf Entwuerfe angelegt", true, `${pdfOkId.slice(0, 8)} …`);

  // Stand des Nummernkreises **vor** allen Versuchen. `invoice_counters` ist
  // fuer `authenticated` gesperrt (Spec 01), also wird er aus den vergebenen
  // Nummern abgeleitet — die Groesse, um die es geht: Eine Luecke waere hier
  // sichtbar.
  const { data: existing } = await a.supabase
    .from("invoices")
    .select("number")
    .not("number", "is", null);
  const numbered = (existing ?? []) as Array<{ number: string | null }>;
  const lastCounter = numbered.reduce((max: number, row) => {
    const match = /-(\d{4})$/.exec(row.number ?? "");
    return match ? Math.max(max, Number(match[1])) : max;
  }, 0);
  const nextNumber = (offset: number) => String(lastCounter + offset).padStart(4, "0");
  console.log(`  (Nummernkreis steht bei ${String(lastCounter).padStart(4, "0")})`);

  // Umsatzstand vor dem Lauf — Abschnitt 9 prueft die Differenz.
  const year = new Date().getFullYear();
  const { data: revenueBefore } = await a.supabase.rpc("revenue_totals", {
    p_org: organizationId,
    p_from: `${year}-01-01`,
    p_to: `${year}-12-31`,
  });
  const beforeTotals = (revenueBefore ?? [])[0] as
    | { invoice_count?: number; net?: number }
    | undefined;

  // ==========================================================================
  // 1 — Das Gate greift: fehlende Pflichtangabe nach § 14 UStG
  // ==========================================================================
  console.log("\n1 — Pflichtangaben-Check (Ersatz fuer KoSIT im PDF-Pfad)");
  const incomplete = await post(`/api/invoices/${pdfIncompleteId}/finalize`, a.cookie);
  const incompleteJson = incomplete.json as FinalizeResponse;
  check("HTTP 422", incomplete.status === 422, `HTTP ${incomplete.status}`);
  check("status blocked", incompleteJson?.status === "blocked", String(incompleteJson?.status));
  const incompleteMessages = messagesOf(incompleteJson);
  check(
    "Pflichtangaben-Check meldet die Strasse",
    (incompleteJson?.validations ?? []).some((v) => v.engine === "pflichtangaben" && v.valid === false) &&
      /Straße des Empfängers/.test(incompleteMessages),
    incompleteMessages.slice(0, 300),
  );

  // ==========================================================================
  // 2 — Kleinunternehmer ohne Hinweistext blockiert
  // ==========================================================================
  console.log("\n2 — § 19-Beleg ohne Befreiungsgrund");
  const noNote = await post(`/api/invoices/${kleinOhneHinweisId}/finalize`, a.cookie);
  const noNoteJson = noNote.json as FinalizeResponse;
  check("HTTP 422", noNote.status === 422, `HTTP ${noNote.status}`);
  check("status blocked", noNoteJson?.status === "blocked", String(noNoteJson?.status));
  check(
    "Befreiungsgrund als Ursache benannt",
    /Steuerbefreiung|§ 19|Hinweis/i.test(messagesOf(noNoteJson)),
    messagesOf(noNoteJson).slice(0, 300),
  );

  // ==========================================================================
  // 3 — Kein stiller Bypass: das KoSIT-Gate steht unveraendert
  // ==========================================================================
  // Der Nachweis, dass Spec 13 das bestehende Gate nicht aufgeweicht hat: Ein
  // E-Rechnungs-Entwurf ohne BT-49 muss weiterhin an KoSIT scheitern — nicht am
  // Pflichtangaben-Check, der diese Angabe gar nicht kennt.
  console.log("\n3 — E-Rechnungs-Gate unveraendert");
  const bypass = await post(`/api/invoices/${erechnungKaputtId}/finalize`, a.cookie);
  const bypassJson = bypass.json as FinalizeResponse;
  check("HTTP 422", bypass.status === 422, `HTTP ${bypass.status}`);
  // Am Werkzeug festgemacht, nicht am Wortlaut: Die Meldung einer vorgelagerten
  // Pruefung kann dieselben Stichworte tragen, ohne dass KoSIT je lief.
  check(
    "KoSIT weist ab",
    (bypassJson?.validations ?? []).some((v) => v.engine === "kosit" && v.valid === false),
    messagesOf(bypassJson).slice(0, 300),
  );
  if (bypassJson?.validations?.length) await dumpReports("bypass", bypassJson.validations);

  // ==========================================================================
  // 4 — Happy Path: PDF-only festschreiben
  // ==========================================================================
  console.log("\n4 — PDF-only festschreiben");
  const finalized = await post(`/api/invoices/${pdfOkId}/finalize`, a.cookie);
  const finalizedJson = finalized.json as FinalizeResponse;
  check("HTTP 200", finalized.status === 200, `HTTP ${finalized.status}`);
  check(
    "status finalized",
    finalizedJson?.status === "finalized",
    `${finalizedJson?.status} ${messagesOf(finalizedJson)}`,
  );
  // Die unmittelbar naechste Nummer beweist zugleich, dass keiner der drei
  // abgewiesenen Versuche eine verbrannt hat.
  check(
    "Nummer ohne Luecke",
    (finalizedJson?.number ?? "").endsWith(`-${nextNumber(1)}`),
    `${finalizedJson?.number} (erwartet …-${nextNumber(1)})`,
  );
  check(
    "Kein XML-Pfad",
    !finalizedJson?.xmlPath,
    `pdf=${finalizedJson?.pdfPath} xml=${String(finalizedJson?.xmlPath)}`,
  );

  if (finalizedJson?.status !== "finalized") {
    console.log(
      "\nABBRUCH: Ohne festgeschriebene PDF-only-Rechnung pruefen die folgenden" +
        "\nAbschnitte etwas anderes als ihr Name sagt. Bei fehlendem" +
        "\nFINALIZE_GATE_SECRET ist das kein Befund, sondern der beabsichtigte" +
        "\nFail-closed-Zustand.",
    );
    process.exit(1);
  }

  console.log("\n  Gate des PDF-Pfads:");
  const engines = (finalizedJson?.validations ?? []).map((v) => v.engine ?? "");
  for (const validation of finalizedJson?.validations ?? []) {
    console.log(
      `    ${validation.valid ? "GÜLTIG" : "FEHLER"} ${String(validation.label).padEnd(34)} ${validation.engine}`,
    );
    if (!validation.valid) failures += 1;
  }
  await dumpReports("pdf-only", finalizedJson?.validations ?? []);
  check("veraPDF gelaufen", engines.includes("verapdf"), engines.join(", "));
  check("Pflichtangaben-Check gelaufen", engines.includes("pflichtangaben"), engines.join(", "));
  check("KoSIT nicht gelaufen", !engines.includes("kosit"), engines.join(", "));

  // ==========================================================================
  // 5 — Archiv: genau eine Datei, und im PDF steckt nichts
  // ==========================================================================
  console.log("\n5 — Archiv");
  const { data: objects, error: listError } = await a.supabase.storage
    .from(ARTIFACT_BUCKET)
    .list(`${organizationId}/${pdfOkId}`);
  const names = ((objects ?? []) as Array<{ name: string }>).map((object) => object.name);
  check(
    "Genau ein Artefakt im Storage",
    names.length === 1 && names[0].endsWith(".pdf"),
    listError?.message ?? names.join(", "),
  );

  const pdf = await get(`/api/invoices/${pdfOkId}/download?format=zugferd`, a.cookie, true);
  check(
    "PDF abrufbar",
    pdf.status === 200 && isPdf(pdf.bytes),
    `HTTP ${pdf.status} ${pdf.bytes.byteLength} B`,
  );
  const pdfText = asLatin1(pdf.bytes);
  for (const marker of ATTACHMENT_MARKERS) {
    check(`PDF ohne ${marker}`, !pdfText.includes(marker));
  }

  const xml = await get(`/api/invoices/${pdfOkId}/download?format=xrechnung`, a.cookie);
  check(
    "XML-Download sagt, dass es kein XML gibt",
    xml.status === 404 && /ohne XML/i.test(xml.body),
    `HTTP ${xml.status} ${xml.body.slice(0, 160)}`,
  );

  const foreign = await get(`/api/invoices/${pdfOkId}/download?format=zugferd`, b.cookie);
  check("Fremder Mandant bekommt nichts", foreign.status !== 200 && foreign.status !== 307,
    `HTTP ${foreign.status}`);

  // ==========================================================================
  // 6 — Kombination Kleinunternehmer + PDF-only
  // ==========================================================================
  console.log("\n6 — Kleinunternehmer und pdf_only zusammen");
  const klein = await post(`/api/invoices/${kleinId}/finalize`, a.cookie);
  const kleinJson = klein.json as FinalizeResponse;
  check("HTTP 200", klein.status === 200, `HTTP ${klein.status}`);
  check(
    "status finalized",
    kleinJson?.status === "finalized",
    `${kleinJson?.status} ${messagesOf(kleinJson)}`,
  );
  check(
    "Nummer folgt luckenlos",
    (kleinJson?.number ?? "").endsWith(`-${nextNumber(2)}`),
    `${kleinJson?.number} (erwartet …-${nextNumber(2)})`,
  );
  for (const validation of kleinJson?.validations ?? []) {
    console.log(
      `    ${validation.valid ? "GÜLTIG" : "FEHLER"} ${String(validation.label).padEnd(34)} ${validation.engine}`,
    );
    if (!validation.valid) failures += 1;
  }
  await dumpReports("kleinunternehmer", kleinJson?.validations ?? []);

  const { data: kleinRow } = await a.supabase
    .from("invoices")
    .select("total_net, total_tax, total_gross, tax_breakdown, artifact_xml_path, output_mode")
    .eq("id", kleinId)
    .single();
  const kleinData = kleinRow as {
    total_net: number;
    total_tax: number;
    total_gross: number;
    tax_breakdown: Array<{ taxCategory?: string; exemptionReason?: string | null }>;
    artifact_xml_path: string | null;
    output_mode: string;
  } | null;
  check("Steuer 0,00", Number(kleinData?.total_tax) === 0, String(kleinData?.total_tax));
  check(
    "Brutto = Netto",
    Number(kleinData?.total_gross) === Number(kleinData?.total_net),
    `${kleinData?.total_gross} / ${kleinData?.total_net}`,
  );
  check(
    "Eine Steuergruppe mit Kategorie E",
    (kleinData?.tax_breakdown ?? []).length === 1 &&
      kleinData?.tax_breakdown[0]?.taxCategory === "E",
    JSON.stringify(kleinData?.tax_breakdown ?? []),
  );
  check(
    "Befreiungsgrund aus dem Hinweistext",
    kleinData?.tax_breakdown[0]?.exemptionReason === SMALL_BUSINESS_NOTE,
    String(kleinData?.tax_breakdown[0]?.exemptionReason),
  );
  check("Kein XML archiviert", kleinData?.artifact_xml_path === null,
    String(kleinData?.artifact_xml_path));

  // ==========================================================================
  // 7 — Storno erbt den Ausgabepfad
  // ==========================================================================
  console.log("\n7 — Storno einer PDF-only-Rechnung");
  const storno = await post(`/api/invoices/${pdfOkId}/storno`, a.cookie, {
    reason: "Verifikationslauf Spec 13 — Leistung nicht erbracht.",
  });
  const stornoJson = storno.json as StornoResponse;
  check("HTTP 200", storno.status === 200, `HTTP ${storno.status}`);
  check(
    "status cancelled",
    stornoJson?.status === "cancelled",
    `${stornoJson?.status} ${stornoJson?.problems?.map((p) => p.message).join(" | ") ?? ""}`,
  );
  check(
    "Eigene Nummer, luckenlos",
    (stornoJson?.storno?.number ?? "").endsWith(`-${nextNumber(3)}`),
    `${stornoJson?.storno?.number} (erwartet …-${nextNumber(3)})`,
  );
  for (const validation of stornoJson?.validations ?? []) {
    console.log(
      `    ${validation.valid ? "GÜLTIG" : "FEHLER"} ${String(validation.label).padEnd(34)} ${validation.engine}`,
    );
    if (!validation.valid) failures += 1;
  }
  await dumpReports("storno", stornoJson?.validations ?? []);

  const stornoId = stornoJson?.storno?.id ?? "";
  const { data: stornoRow } = await a.supabase
    .from("invoices")
    .select("output_mode, artifact_xml_path, total_net, total_gross, document_type")
    .eq("id", stornoId)
    .single();
  const stornoData = stornoRow as {
    output_mode: string;
    artifact_xml_path: string | null;
    total_net: number;
    total_gross: number;
    document_type: number;
  } | null;
  check("Gegenbeleg ist pdf_only", stornoData?.output_mode === "pdf_only",
    String(stornoData?.output_mode));
  check("Gegenbeleg ohne XML", stornoData?.artifact_xml_path === null,
    String(stornoData?.artifact_xml_path));
  check("Betraege negiert", Number(stornoData?.total_gross) === -238, String(stornoData?.total_gross));
  check("Belegart 384", Number(stornoData?.document_type) === 384, String(stornoData?.document_type));

  const { data: originalRow } = await a.supabase
    .from("invoices")
    .select("status")
    .eq("id", pdfOkId)
    .single();
  check("Original cancelled", (originalRow as { status?: string } | null)?.status === "cancelled",
    String((originalRow as { status?: string } | null)?.status));

  // ==========================================================================
  // 8 — Liste, Detailansicht und Sammel-Download
  // ==========================================================================
  console.log("\n8 — Liste, Detail, ZIP");
  const list = await get("/rechnungen", a.cookie);
  check(
    "PDF-only-Rechnung steht in der Liste",
    list.status === 200 && list.body.includes(kleinJson?.number ?? "\0"),
    `HTTP ${list.status}`,
  );

  const detail = await get(`/rechnungen/${kleinId}`, a.cookie);
  check(
    "Detailansicht kennzeichnet „ohne XML“",
    detail.status === 200 && /kein XML/i.test(detail.body),
    `HTTP ${detail.status}`,
  );
  check(
    "Kein XRechnung-Download angeboten",
    !detail.body.includes("format=xrechnung"),
    detail.body.includes("format=xrechnung") ? "toter Knopf im Markup" : "",
  );

  const zip = await post("/api/invoices/export", a.cookie, { ids: [kleinId] });
  check("ZIP kommt an", zip.status === 200, `HTTP ${zip.status}`);
  if (zip.status === 200) {
    const archive = await JSZip.loadAsync(zip.bytes);
    const entries = Object.keys(archive.files);
    check(
      "ZIP enthaelt nur das PDF",
      entries.length === 1 && entries[0].endsWith(".pdf"),
      entries.join(", "),
    );
  }

  // ==========================================================================
  // 9 — Umsatz: keine Sonderbehandlung (guidelines 018)
  // ==========================================================================
  console.log("\n9 — Umsatz");
  const { data: revenueAfter } = await a.supabase.rpc("revenue_totals", {
    p_org: organizationId,
    p_from: `${year}-01-01`,
    p_to: `${year}-12-31`,
  });
  const afterTotals = (revenueAfter ?? [])[0] as
    | { invoice_count?: number; net?: number }
    | undefined;
  // Drei neue Belege (PDF-only, Kleinunternehmer, Storno), netto +200: Das
  // 19-%-Paar hebt sich auf, der § 19-Beleg bleibt.
  check(
    "Drei Belege mehr",
    Number(afterTotals?.invoice_count) - Number(beforeTotals?.invoice_count) === 3,
    `${beforeTotals?.invoice_count} -> ${afterTotals?.invoice_count}`,
  );
  check(
    "Netto +200",
    Number(afterTotals?.net) - Number(beforeTotals?.net) === 200,
    `${beforeTotals?.net} -> ${afterTotals?.net}`,
  );

  // ==========================================================================
  // 10 — Unveraenderbarkeit des Ausgabepfads ueber PostgREST
  // ==========================================================================
  console.log("\n10 — Unveraenderbarkeit");
  // Wie in 07: Eine Fehlermeldung ist hier **nicht** das erwartete Ergebnis.
  // `invoice_update` traegt `USING (… status = 'draft')`, die festgeschriebene
  // Zeile passt auf keine Policy — PostgREST aendert null Zeilen und meldet
  // nichts. Geprueft wird die Wirkung, plus der Inhalt danach.
  const { data: touched, error: touchError } = await a.supabase
    .from("invoices")
    .update({ output_mode: "erechnung" })
    .eq("id", kleinId)
    .select("id");
  check(
    "UPDATE aendert keine Zeile",
    (touched ?? []).length === 0,
    touchError?.message ?? `${(touched ?? []).length} Zeile(n)`,
  );

  const { data: stillPdfOnly } = await a.supabase
    .from("invoices")
    .select("output_mode")
    .eq("id", kleinId)
    .single();
  check(
    "Ausgabepfad unveraendert",
    (stillPdfOnly as { output_mode?: string } | null)?.output_mode === "pdf_only",
    String((stillPdfOnly as { output_mode?: string } | null)?.output_mode),
  );

  // ==========================================================================
  // Aufraeumen: nur die Entwuerfe, die am Gate haengengeblieben sind
  // ==========================================================================
  for (const id of [pdfIncompleteId, kleinOhneHinweisId, erechnungKaputtId]) {
    await a.supabase.from("invoice_items").delete().eq("invoice_id", id);
    await a.supabase.from("invoices").delete().eq("id", id).eq("status", "draft");
  }

  console.log(
    `\nSPEC-13-E2E ${failures === 0 ? "GRÜN" : `ROT: ${failures} Abweichung(en)`}` +
      `\nPDF-only:        ${finalizedJson?.number} (${pdfOkId})` +
      `\nKleinunternehmer: ${kleinJson?.number} (${kleinId})` +
      `\nStorno:          ${stornoJson?.storno?.number} (${stornoId})` +
      `\nBerichte:        ${REPORT_DIR}`,
  );
  if (failures > 0) process.exit(1);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack : error);
  process.exit(1);
});
