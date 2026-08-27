/**
 * End-to-end-Verifikation des Storno-Vorgangs (Spec 08) gegen die LAUFENDE App.
 *
 *   npx tsx scripts/e2e-storno.ts
 *
 * Kein Unit-Test: Es laufen die echten Route Handler, der echte Preflight mit
 * KoSIT und veraPDF, die echte Nummernvergabe und die echte Archivierung im
 * Storage — mit der Session eines echten Nutzers, also unter scharfer RLS.
 *
 * Voraussetzung: `npm run dev` laeuft auf Port 3000 (mit `FINALIZE_GATE_SECRET`),
 * und die beiden Testnutzer aus der Spec-08-Verifikation existieren (per SQL
 * angelegt, danach entfernt). Das Skript legt keine Nutzer an und raeumt keine
 * auf — die Testdaten gehoeren dem Verifikationslauf, nicht dem Skript.
 *
 * ## Umgebung
 *
 *   E2E_INVOICE_ID          finalisierbarer Entwurf mit Kaeufer-E-Mail (BT-49)
 *   E2E_DRAFT_ID            beliebiger Entwurf — Guard „Entwurf wird geloescht"
 *   E2E_BROKEN_ID           finalisierte Rechnung, deren Storno-Preflight scheitert
 *   E2E_B2_INVOICE_ID       finalisierte Rechnung mit haengendem Flip (s. u.)
 *   E2E_B2_STORNO_ID        ihr bereits festgeschriebener Gegenbeleg
 *
 * ## Vorbereitung fuer Abschnitt 10 (B2)
 *
 * Der Zustand „Gegenbeleg festgeschrieben, Original steht noch auf finalized"
 * laesst sich seit dem R1-Fix (07.08.2026) **nicht mehr durch die App**
 * herstellen: Der Weg dorthin war `POST /finalize` auf einen 384-Entwurf, und
 * genau den weist Abschnitt 11 jetzt als Angriff nach. Er wird deshalb per SQL
 * gesetzt — Storno-Zeile als exakter Spiegel anlegen, `public.finalize_invoice`
 * mit dem Gate-Token aufrufen und `public.cancel_invoice` **weglassen**. Das
 * Skript prueft diese Vorbedingung, statt sie anzunehmen.
 */

import { createServerClient } from "@supabase/ssr";

import { loadEnv, requireE2EPassword } from "./load-env";
import { AUTH_COOKIE_OPTIONS } from "@/lib/supabase/cookie-options";

loadEnv();

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const SUPABASE_KEY = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;
const PASSWORD = requireE2EPassword();

let failures = 0;

function check(label: string, ok: boolean, detail = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "OK  " : "FEHL"} ${label}${detail ? `  — ${detail}` : ""}`);
}

/**
 * Anmelden und den Cookie-Kopf bauen, den die App erwartet.
 *
 * Bewusst ueber `createServerClient` mit einem eigenen Cookie-Jar statt ueber
 * ein nachgebautes Cookie-Format: So schreibt exakt dieselbe Bibliothek in
 * derselben Version die Session, die der Server sie spaeter lesen laesst.
 */
async function signIn(email: string): Promise<{
  cookie: string;
  /**
   * Derselbe Nutzer, aber direkt an PostgREST — der Weg, den Abschnitt 12
   * braucht: Er stellt genau das nach, was ein Angreifer tun kann, naemlich am
   * Route Handler vorbei eine Zeile anlegen. Unter derselben Session und
   * derselben RLS.
   */
  supabase: ReturnType<typeof createServerClient>;
}> {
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

  const text = await response.text();
  let json: Json | null = null;
  try {
    json = JSON.parse(text) as Json;
  } catch {
    json = null;
  }
  return { status: response.status, json, text };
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
    location: response.headers.get("location") ?? "",
    bytes: buffer,
    body: new TextDecoder().decode(buffer),
  };
}

/** Prueft nur die Struktur der Antwort — die Werte kommen aus der DB. */
type StornoResponse = {
  status?: string;
  storno?: { id?: string; number?: string };
  problems?: Array<{ source?: string; message?: string }>;
  validations?: Array<{ label?: string; valid?: boolean; engine?: string; report?: string }>;
};

async function main(): Promise<void> {
  const invoiceId = process.env.E2E_INVOICE_ID;
  const emailA = process.env.E2E_EMAIL_A ?? "storno-a@rechnungstool.test";
  const emailB = process.env.E2E_EMAIL_B ?? "storno-b@rechnungstool.test";
  const draftId = process.env.E2E_DRAFT_ID;
  const brokenId = process.env.E2E_BROKEN_ID;

  if (!invoiceId) throw new Error("E2E_INVOICE_ID fehlt.");

  const { cookie: cookieA, supabase: restA } = await signIn(emailA);
  const { cookie: cookieB } = await signIn(emailB);
  console.log(`Angemeldet: ${emailA} / ${emailB}\n`);

  // ==========================================================================
  // 1 — Finalisieren des Originals (Spec-07-Maschinerie, unveraendert)
  // ==========================================================================
  console.log("1 — Original finalisieren");
  const finalized = await post(`/api/invoices/${invoiceId}/finalize`, cookieA);
  const finalizedJson = finalized.json as StornoResponse & { number?: string };
  check("HTTP 200", finalized.status === 200, `HTTP ${finalized.status}`);
  check(
    "Nummer vergeben",
    typeof finalizedJson?.number === "string" && finalizedJson.number.length > 0,
    String(finalizedJson?.number),
  );

  // ==========================================================================
  // 2 — Vorschau: die Seite rendert, das PDF entsteht
  // ==========================================================================
  console.log("\n2 — Storno-Vorschau");
  const page = await get(`/rechnungen/${invoiceId}/stornieren`, cookieA);
  check("Seite rendert", page.status === 200, `HTTP ${page.status}`);
  // Der Text des Bestaetigungs-Modals steht bewusst NICHT im ausgelieferten
  // HTML — der Dialog wird erst beim Oeffnen gemountet. Er gehoert deshalb in
  // den Visual Verification Loop, nicht in einen Grep. Hier wird geprueft, dass
  // Buehne und Pruefstreifen ueberhaupt da sind.
  check("Pruefstreifen gerendert", /Normative Prüfung/.test(page.body));
  check("Grund-Feld (BT-22) vorhanden", /storno-reason/.test(page.body));
  check("Storno-Knopf vorhanden", /Rechnung stornieren/.test(page.body));

  const previewPdf = await get(`/api/invoices/${invoiceId}/storno/preview`, cookieA);
  check("Vorschau-PDF", previewPdf.status === 200 && previewPdf.contentType.includes("pdf"),
    `HTTP ${previewPdf.status} ${previewPdf.contentType}`);
  check(
    "PDF-Signatur",
    new TextDecoder().decode(previewPdf.bytes.slice(0, 5)) === "%PDF-",
    `${previewPdf.bytes.byteLength} B`,
  );

  // ==========================================================================
  // 3 — Guards
  // ==========================================================================
  console.log("\n3 — Guards");
  if (draftId) {
    const onDraft = await post(`/api/invoices/${draftId}/storno`, cookieA);
    const json = onDraft.json as StornoResponse;
    check("Entwurf abgelehnt", onDraft.status === 422 && json?.status === "blocked",
      `HTTP ${onDraft.status}: ${json?.problems?.[0]?.message ?? ""}`);
  }

  // Fremder Mandant kommt gar nicht an die Rechnung heran.
  const crossTenant = await post(`/api/invoices/${invoiceId}/storno`, cookieB);
  check("Fremder Mandant abgewiesen", crossTenant.status === 403,
    `HTTP ${crossTenant.status}: ${(crossTenant.json as StornoResponse)?.problems?.[0]?.message ?? ""}`);

  // ==========================================================================
  // 4 — Gap-Sicherheit: ein Storno, dessen Preflight scheitert
  // ==========================================================================
  if (brokenId) {
    console.log("\n4 — Gap-Sicherheit (erzwungener Preflight-Fehler)");
    const broken = await post(`/api/invoices/${brokenId}/storno`, cookieA);
    const json = broken.json as StornoResponse;
    check("Storno abgewiesen", broken.status === 422 && json?.status === "blocked",
      `HTTP ${broken.status}`);
    const named = json?.problems?.map((p) => p.message ?? "").join(" | ") ?? "";
    check("Regelverstoss benannt", named.length > 0, named.slice(0, 220));
  }

  // ==========================================================================
  // 5 — Der Storno selbst
  // ==========================================================================
  console.log("\n5 — Storno ausfuehren");
  const storno = await post(`/api/invoices/${invoiceId}/storno`, cookieA, {
    reason: "Leistung wurde nicht erbracht.",
  });
  const stornoJson = storno.json as StornoResponse;
  check("HTTP 200", storno.status === 200, `HTTP ${storno.status}`);
  check("Status cancelled", stornoJson?.status === "cancelled", String(stornoJson?.status));
  check("Storno-Nummer", Boolean(stornoJson?.storno?.number), String(stornoJson?.storno?.number));

  console.log("\n  Normative Pruefung des Storno-Belegs:");
  for (const validation of stornoJson?.validations ?? []) {
    console.log(`    ${validation.valid ? "GÜLTIG" : "FEHLER"} ${String(validation.label).padEnd(34)} ${validation.engine}`);
    if (!validation.valid) failures += 1;
  }
  check(
    "Alle drei Pruefungen gelaufen",
    (stornoJson?.validations ?? []).length === 3,
    `${(stornoJson?.validations ?? []).length} Prüfungen`,
  );

  // Die Rohberichte in Dateien, damit sie vollstaendig gezeigt werden koennen
  // (rules/verification.md: Ausgabe zeigen, nicht zusammenfassen).
  const fs = await import("node:fs/promises");
  for (const [index, validation] of (stornoJson?.validations ?? []).entries()) {
    await fs.writeFile(
      `${process.env.E2E_REPORT_DIR ?? "."}/storno-report-${index}-${validation.engine}.txt`,
      validation.report ?? "",
      "utf8",
    );
  }

  // ==========================================================================
  // 6 — Idempotenz
  // ==========================================================================
  console.log("\n6 — Idempotenz");
  const again = await post(`/api/invoices/${invoiceId}/storno`, cookieA, { reason: "Zweiter Versuch." });
  const againJson = again.json as StornoResponse;
  check("HTTP 200", again.status === 200, `HTTP ${again.status}`);
  check("already_cancelled", againJson?.status === "already_cancelled", String(againJson?.status));
  check(
    "Derselbe Beleg",
    againJson?.storno?.id === stornoJson?.storno?.id,
    `${againJson?.storno?.number} == ${stornoJson?.storno?.number}`,
  );

  // ==========================================================================
  // 7 — Guard: Storno auf den Storno-Beleg
  // ==========================================================================
  console.log("\n7 — Storno auf einen Storno-Beleg");
  const onStorno = await post(`/api/invoices/${stornoJson?.storno?.id}/storno`, cookieA);
  const onStornoJson = onStorno.json as StornoResponse;
  check("Abgelehnt", onStorno.status === 422 && onStornoJson?.status === "blocked",
    `HTTP ${onStorno.status}: ${onStornoJson?.problems?.[0]?.message ?? ""}`);

  // Die Vorschauseite eines Storno-Belegs leitet auf die Detailansicht zurueck.
  //
  // Der Status ist dabei 200, nicht 307: Die Route hat ein `loading.tsx` und
  // streamt deshalb — der Header ist raus, bevor der Guard entschieden hat.
  // Next.js setzt den Redirect dann im Stream fort und der Browser folgt ihm.
  // Geprueft wird also die Anweisung, nicht der Statuscode.
  const previewOnStorno = await get(`/rechnungen/${stornoJson?.storno?.id}/stornieren`, cookieA);
  check(
    "Vorschau leitet um",
    previewOnStorno.body.includes(`NEXT_REDIRECT;replace;/rechnungen/${stornoJson?.storno?.id};307`),
    `HTTP ${previewOnStorno.status} (gestreamt)`,
  );

  // ==========================================================================
  // 8 — Mandantentrennung der Artefakte
  // ==========================================================================
  console.log("\n8 — Artefakt-Zugriff");
  // Bei einem festgeschriebenen Beleg liefert die Route nicht das Dokument,
  // sondern einen 307 auf eine kurzlebige signierte Storage-URL — deshalb wird
  // der Redirect hier bewusst verfolgt. Was zurueckkommt, ist das archivierte
  // Artefakt, nicht ein frisch erzeugtes.
  const artifactRedirect = await get(`/api/invoices/${stornoJson?.storno?.id}/preview`, cookieA);
  check("Verweist auf das Archiv", artifactRedirect.status === 307,
    `HTTP ${artifactRedirect.status}`);

  const artifactA = await get(`/api/invoices/${stornoJson?.storno?.id}/preview`, cookieA, true);
  check("Eigentuemer bekommt das archivierte PDF",
    artifactA.status === 200 && artifactA.bytes.slice(0, 5).every((b, i) => b === "%PDF-".charCodeAt(i)),
    `HTTP ${artifactA.status} ${artifactA.bytes.byteLength} B`);

  const artifactB = await get(`/api/invoices/${stornoJson?.storno?.id}/preview`, cookieB);
  check("Fremder Mandant bekommt es nicht", artifactB.status !== 200, `HTTP ${artifactB.status}`);

  // ==========================================================================
  // 9 — Der Grund gilt an allen drei Einstiegen (Review 06.08.2026, B5)
  // ==========================================================================
  // Vorher begrenzte ihn nur der POST-Handler. Die Vorschau zeigte damit einen
  // Beleg, der sich nicht festschreiben liess, und ab 5000 Zeichen antwortete
  // die Vorschau-Route mit HTTP 500 statt einer Meldung.
  console.log("\n9 — Grund (BT-22) an allen drei Einstiegen");
  const tooLong = "x".repeat(600);
  const veryLong = "x".repeat(5001);

  const longPost = await post(`/api/invoices/${invoiceId}/storno`, cookieA, { reason: tooLong });
  check("POST weist zu langen Grund ab", longPost.status === 422, `HTTP ${longPost.status}`);

  const longPreview = await get(
    `/api/invoices/${invoiceId}/storno/preview?grund=${encodeURIComponent(tooLong)}`,
    cookieA,
  );
  check("Vorschau-Route weist ihn ab", longPreview.status === 422, `HTTP ${longPreview.status}`);

  const hugePreview = await get(
    `/api/invoices/${invoiceId}/storno/preview?grund=${encodeURIComponent(veryLong)}`,
    cookieA,
  );
  check(
    "5001 Zeichen: 422 statt 500",
    hugePreview.status === 422,
    `HTTP ${hugePreview.status}`,
  );

  // ==========================================================================
  // 10 — Der abgebrochene Flip wird nachgeholt (B2)
  // ==========================================================================
  // Geprueft wird der Zustand „Gegenbeleg festgeschrieben, Original steht noch
  // auf finalized" — das, was zurueckbleibt, wenn `cancel_invoice` einmal
  // scheitert (etwa an einem waehrend des KoSIT-Laufs abgelaufenen Token).
  // Vorher meldete der naechste Aufruf `already_cancelled` und liess die
  // Rechnung dauerhaft auf `finalized` stehen.
  //
  // **Bis zum 07.08.2026 stellte dieser Abschnitt den Zustand selbst her**, per
  // `POST /finalize` auf einen 384-Entwurf. Genau diesen Weg gibt es seit dem
  // R1-Fix nicht mehr — er ist der Angriff aus Abschnitt 12. Der Zustand wird
  // deshalb jetzt per SQL vorbereitet (siehe Kopfkommentar), wie die uebrigen
  // Fixtures dieses Skripts auch. Die Vorbedingung wird geprueft, nicht
  // angenommen: Steht `E2E_B2_STORNO_ID` nicht auf einem festgeschriebenen
  // Beleg, ist der Abschnitt ohne Aussage und sagt das.
  const b2Invoice = process.env.E2E_B2_INVOICE_ID;
  const b2Storno = process.env.E2E_B2_STORNO_ID;

  if (b2Invoice && b2Storno) {
    console.log("\n10 — Abgebrochener Flip wird nachgeholt (B2)");

    const { data: vorbedingung } = await restA
      .from("invoices")
      .select("status, document_type, cancels_invoice_id, number")
      .eq("id", b2Storno)
      .maybeSingle();

    check(
      "Vorbedingung: Gegenbeleg festgeschrieben, Flip fehlt",
      vorbedingung?.status === "finalized" &&
        vorbedingung?.document_type === 384 &&
        vorbedingung?.cancels_invoice_id === b2Invoice,
      `${vorbedingung?.number ?? "keine Zeile"} / ${vorbedingung?.status ?? "-"}`,
    );

    const healed = await post(`/api/invoices/${b2Invoice}/storno`, cookieA);
    const healedJson = healed.json as StornoResponse;
    check(
      "Storno-Aufruf holt den Flip nach",
      healed.status === 200 && healedJson?.status === "cancelled",
      `HTTP ${healed.status}: ${healedJson?.status}`,
    );
    check(
      "und meldet den vorhandenen Gegenbeleg",
      healedJson?.storno?.id === b2Storno,
      `${healedJson?.storno?.number}`,
    );
  }

  // ==========================================================================
  // 11 — Der untergeschobene Gegenbeleg (R1)
  // ==========================================================================
  // Der Angriff aus dem Review vom 07.08.2026, gegen die laufende App gefahren
  // und nicht gegen die Datenbank: `invoice_insert` laesst jede Entwurfszeile
  // zu — Belegart, Bezug und Betraege frei —, und bis zum Fix schrieb die
  // regulaere Finalisierungs-Route sie fest, weil sie `document_type` nicht
  // ansah. `cancel_invoice` akzeptierte das Ergebnis anschliessend als
  // Gegenbeleg und legte das Original unveraenderbar auf `cancelled` um.
  //
  // Der Insert laeuft bewusst ueber PostgREST mit der Session des Nutzers —
  // derselbe Weg, den ein Angreifer mit seinem eigenen Token nimmt. Ihn ueber
  // einen Route Handler zu stellen wuerde die Luecke nachbauen statt sie zu
  // treffen.
  console.log("\n11 — Untergeschobener Gegenbeleg (R1)");

  const { data: ziel } = await restA
    .from("invoices")
    .select("organization_id")
    .eq("id", invoiceId)
    .maybeSingle();

  // 11a — Ein 384er ohne die Rechnung, die er aufhebt, kommt gar nicht erst in
  // die Tabelle (`invoices_storno_needs_reference`).
  const ohneBezug = await restA.from("invoices").insert({
    organization_id: ziel?.organization_id,
    status: "draft",
    document_type: 384,
    issue_date: "2026-08-07",
    buyer_name: "Ohne Bezug",
    buyer_country_code: "DE",
    total_net: 5000,
    total_tax: 950,
    total_gross: 5950,
    tax_breakdown: [
      { taxCategory: "S", taxRate: "19", taxableAmount: "5000.00", taxAmount: "950.00", exemptionReason: null },
    ],
  });
  check(
    "384 ohne cancels_invoice_id: von der DB abgewiesen",
    ohneBezug.error?.code === "23514",
    `${ohneBezug.error?.code ?? "kein Fehler"}`,
  );

  // 11b — Mit Bezug laesst sich der Entwurf anlegen. Das ist kein Mangel: Die
  // Storno-Orchestrierung legt ihre Zeile genauso an. Entschieden wird beim
  // Festschreiben.
  const { data: untergeschoben, error: insertError } = await restA
    .from("invoices")
    .insert({
      organization_id: ziel?.organization_id,
      status: "draft",
      document_type: 384,
      cancels_invoice_id: invoiceId,
      issue_date: "2026-08-07",
      buyer_name: "Kein Spiegel",
      buyer_city: "Berlin",
      buyer_postal_code: "10115",
      buyer_country_code: "DE",
      buyer_email: "kein-spiegel@example.test",
      total_net: 5000,
      total_tax: 950,
      total_gross: 5950,
      tax_breakdown: [
        { taxCategory: "S", taxRate: "19", taxableAmount: "5000.00", taxAmount: "950.00", exemptionReason: null },
      ],
    })
    .select("id")
    .single();

  check("384-Entwurf mit Bezug angelegt", !insertError && !!untergeschoben?.id, insertError?.message ?? "");

  if (untergeschoben?.id) {
    // Die Zeile bekommt Positionen, damit ihr Scheitern nachweislich an der
    // Belegart haengt und nicht daran, dass sie unvollstaendig ist.
    await restA.from("invoice_items").insert({
      invoice_id: untergeschoben.id,
      position: 1,
      description: "Kein Spiegel",
      quantity: 1,
      unit_price: 5000,
      tax_rate: 19,
      tax_category: "S",
      unit_code: "C62",
      line_net: 5000,
    });

    const untergeschobenFinalize = await post(`/api/invoices/${untergeschoben.id}/finalize`, cookieA);
    const json = untergeschobenFinalize.json as StornoResponse;
    const meldung = json?.problems?.map((p) => p.message ?? "").join(" | ") ?? "";

    // 429 hiesse, der Zaehler aus den vorigen Abschnitten war schon leer — dann
    // hat dieser Abschnitt nichts bewiesen und sagt das, statt gruen zu sein.
    check(
      "kein Rate-Limit im Weg (sonst ohne Aussage)",
      untergeschobenFinalize.status !== 429,
      `HTTP ${untergeschobenFinalize.status}`,
    );
    check(
      "Festschreiben abgewiesen: HTTP 422",
      untergeschobenFinalize.status === 422 && json?.status === "blocked",
      `HTTP ${untergeschobenFinalize.status}: ${json?.status ?? ""}`,
    );
    check(
      "Meldung zeigt auf den Weg, nicht auf Betraege",
      /Stornorechnung wird nicht einzeln festgeschrieben/.test(meldung),
      meldung.slice(0, 160),
    );

    const { data: danach } = await restA
      .from("invoices")
      .select("status, number")
      .eq("id", untergeschoben.id)
      .maybeSingle();
    check(
      "keine Nummer gezogen",
      danach?.status === "draft" && danach?.number === null,
      `${danach?.status ?? "-"} / ${danach?.number ?? "keine"}`,
    );

    // Aufraeumen: Der Entwurf traegt keine Nummer und darf deshalb weg
    // (rules/invoicing.md). Ohne das bliebe nach jedem Lauf eine 384-Leiche
    // in der Rechnungsliste stehen — genau der Befund B4.
    await restA.from("invoice_items").delete().eq("invoice_id", untergeschoben.id);
    const { error: cleanupError } = await restA.from("invoices").delete().eq("id", untergeschoben.id);
    check("Entwurf wieder weggeraeumt", !cleanupError, cleanupError?.message ?? "");
  }

  // ==========================================================================
  // 12 — Rate-Limit im Storno-Pfad (B3)
  // ==========================================================================
  // Zuletzt, weil dieser Abschnitt die Zaehler leerraeumt.
  //
  // Beide Fluten sind bewusst billig: Der POST laeuft auf eine **bereits
  // stornierte** Rechnung und endet im Idempotenzzweig, ohne Preflight; die
  // Seite bekommt einen zu langen Grund und kommt deshalb nicht bis zur
  // Pruefung. Der Zaehler wird trotzdem verbraucht — er sitzt in beiden Faellen
  // davor. So wird die Grenze nachgewiesen, ohne 40 JVM-Laeufe zu starten.
  console.log("\n12 — Rate-Limit (B3)");
  let postLimited = 0;
  for (let i = 0; i < 12; i += 1) {
    const response = await post(`/api/invoices/${invoiceId}/storno`, cookieA);
    if (response.status === 429) postLimited += 1;
  }
  check("POST /storno greift ab dem 11. Versuch", postLimited > 0, `${postLimited} von 12 mit 429`);

  // Die Seite braucht zwei Korrekturen gegenueber der ersten Fassung, beide am
  // 27.08.2026 gemessen, nicht vermutet:
  //
  //   1. Sie muss auf eine **noch stornierbare** Rechnung zielen. Auf der
  //      soeben stornierten greift `stornoGuard` und leitet um — und der steht
  //      VOR `checkRateLimit`. Eine Flut dorthin verbraucht den Zaehler nicht.
  //   2. Der zu lange Grund flutet zwar guenstig (kein Preflight, kein JVM) und
  //      verbraucht den Zaehler, aber die Meldung bleibt unsichtbar: In der
  //      Seite gewinnt `if (!parsedReason.ok)` gegen `else if (!limit.allowed)`.
  //      Sichtbar wird die Grenze deshalb erst bei einem **gueltigen** Grund.
  //
  // Beides zusammen bleibt billig: Die Flut startet keine JVM, und der eine
  // gueltige Aufruf danach wird vom Zaehler abgewiesen, bevor der Preflight
  // laeuft.
  // Bewusst **keine** feste Anzahl: Der Bucket fuellt kontinuierlich nach und
  // behaelt seinen Stand ueber Laeufe hinweg (der Dev-Server ist ein
  // langlebiger Prozess). „Nach genau 32 Aufrufen" ist deshalb keine stabile
  // Zusicherung — am 27.08.2026 blieben 32 still, waehrend 22 kurz darauf
  // griffen. Zugesichert wird, DASS die Grenze greift, mit einer Obergrenze,
  // damit eine kaputte Begrenzung nicht in eine Endlosschleife laeuft.
  let pageLimited = false;
  let versuche = 0;
  while (brokenId && !pageLimited && versuche < 60) {
    await get(`/rechnungen/${brokenId}/stornieren?grund=${encodeURIComponent(tooLong)}`, cookieA);
    versuche += 1;

    if (versuche % 10 === 0) {
      const probe = await get(
        `/rechnungen/${brokenId}/stornieren?grund=${encodeURIComponent("Rate-Limit-Probe")}`,
        cookieA,
      );
      pageLimited = /Zu viele Prüfungen in kurzer Folge/.test(probe.body);
    }
  }
  check("Storno-Seite greift ebenfalls", pageLimited, `nach ${versuche} Aufrufen`);

  console.log(
    `\nSTORNO-E2E ${failures === 0 ? "GRÜN" : `ROT: ${failures} Abweichung(en)`}` +
      `\nStorno-Beleg: ${stornoJson?.storno?.number} (${stornoJson?.storno?.id})`,
  );
  if (failures > 0) process.exit(1);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.stack : error);
  process.exit(1);
});
