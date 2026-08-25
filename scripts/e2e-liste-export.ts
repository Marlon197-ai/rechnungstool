/**
 * End-to-end-Verifikation von Liste, Detail und Export (Spec 09) gegen die
 * LAUFENDE App.
 *
 *   npx tsx scripts/e2e-liste-export.ts
 *
 * Kein Unit-Test: Es laufen die echten Route Handler, die echte Finalisierung
 * mit KoSIT und veraPDF, der echte Storage — mit der Session zweier echter
 * Nutzer, also unter scharfer RLS.
 *
 * Der wichtigste Nachweis hier ist die **Byte-Gleichheit**: Was der Download
 * liefert, muss Byte fuer Byte das sein, was im Storage liegt. Die
 * Gegenprobe holt die Datei deshalb unabhaengig von unseren Routen direkt bei
 * Storage — sonst pruefte der Test unsere Route gegen sich selbst.
 *
 * Voraussetzung: `npm run dev` laeuft, und die Testdaten aus der
 * Spec-09-Verifikation existieren (per SQL angelegt, danach entfernt). Das
 * Skript legt keine Nutzer an und raeumt keine auf.
 */

import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import JSZip from "jszip";

import { loadEnv, requireE2EPassword } from "./load-env";

loadEnv();

import { AUTH_COOKIE_OPTIONS } from "@/lib/supabase/cookie-options";

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const SUPABASE_KEY = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;
const PASSWORD = requireE2EPassword();

let failures = 0;

function check(label: string, ok: boolean, detail = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "OK  " : "FEHL"} ${label}${detail ? `  — ${detail}` : ""}`);
}

type Session = { cookie: string; accessToken: string };

/**
 * Anmelden und den Cookie-Kopf bauen, den die App erwartet.
 *
 * Ueber `createServerClient` mit eigenem Cookie-Jar statt ueber ein
 * nachgebautes Format: So schreibt exakt dieselbe Bibliothek in derselben
 * Version die Session, die der Server sie spaeter lesen laesst.
 */
async function signIn(email: string): Promise<Session> {
  const jar = new Map<string, string>();

  const supabase = createServerClient(SUPABASE_URL, SUPABASE_KEY, {
    cookieOptions: AUTH_COOKIE_OPTIONS,
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (list) => list.forEach(({ name, value }) => jar.set(name, value)),
    },
  });

  const { data, error } = await supabase.auth.signInWithPassword({ email, password: PASSWORD });
  if (error || !data.session) throw new Error(`Anmeldung ${email} fehlgeschlagen: ${error?.message}`);

  return {
    cookie: [...jar].map(([name, value]) => `${name}=${value}`).join("; "),
    accessToken: data.session.access_token,
  };
}

/** Storage-Zugriff mit der Session des Nutzers — die RLS gilt unveraendert. */
function storageFor(session: Session) {
  return createClient(SUPABASE_URL, SUPABASE_KEY, {
    global: { headers: { Authorization: `Bearer ${session.accessToken}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  }).storage.from("invoices");
}

async function get(path: string, cookie: string, follow = false) {
  const response = await fetch(`${BASE}${path}`, {
    headers: { cookie },
    redirect: follow ? "follow" : "manual",
  });
  const bytes = new Uint8Array(await response.arrayBuffer());
  return {
    status: response.status,
    contentType: response.headers.get("content-type") ?? "",
    disposition: response.headers.get("content-disposition") ?? "",
    location: response.headers.get("location") ?? "",
    headers: response.headers,
    bytes,
    body: new TextDecoder().decode(bytes),
  };
}

async function postJson(path: string, cookie: string, body: unknown) {
  const response = await fetch(`${BASE}${path}`, {
    method: "POST",
    headers: { cookie, "content-type": "application/json" },
    body: JSON.stringify(body),
    redirect: "manual",
  });
  const bytes = new Uint8Array(await response.arrayBuffer());
  const text = new TextDecoder().decode(bytes);
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    json = null;
  }
  return {
    status: response.status,
    disposition: response.headers.get("content-disposition") ?? "",
    contentType: response.headers.get("content-type") ?? "",
    skipped: response.headers.get("x-export-skipped") ?? "",
    bytes,
    json,
    text,
  };
}

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength) return false;
  return a.every((byte, index) => byte === b[index]);
}

/**
 * HTML -> sichtbarer Text.
 *
 * Eine Kennzahl steht im Markup zwischen Tags („3" und „Rechnungen" liegen in
 * verschachtelten Spans). Gegen das rohe HTML zu pruefen hiesse, gegen die
 * Klassennamen zu pruefen — dieser Test soll aber festhalten, was der Nutzer
 * liest, nicht wie es ausgezeichnet ist.
 */
function visibleText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;|&#160;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

async function main(): Promise<void> {
  const emailA = process.env.E2E_EMAIL_A ?? "liste-a@rechnungstool.test";
  const emailB = process.env.E2E_EMAIL_B ?? "liste-b@rechnungstool.test";

  const d1 = process.env.E2E_D1!;
  const d2 = process.env.E2E_D2!;
  const draftId = process.env.E2E_DRAFT!;
  const foreignId = process.env.E2E_FOREIGN!;

  if (!d1 || !d2 || !draftId || !foreignId) {
    throw new Error("E2E_D1 / E2E_D2 / E2E_DRAFT / E2E_FOREIGN fehlen.");
  }

  const a = await signIn(emailA);
  const b = await signIn(emailB);
  console.log(`Angemeldet: ${emailA} / ${emailB}\n`);

  // ==========================================================================
  // 1 — Bestand herstellen: zwei Rechnungen festschreiben, eine stornieren
  // ==========================================================================
  console.log("1 — Bestand über die echten Routen herstellen");

  const fin1 = await postJson(`/api/invoices/${d1}/finalize`, a.cookie, {});
  check("Rechnung 1 finalisiert", fin1.status === 200, `HTTP ${fin1.status} ${fin1.text.slice(0, 200)}`);
  const number1 = String(fin1.json?.number ?? "");
  check("Nummer 1", number1 === "RE-2026-0001", number1);

  const fin2 = await postJson(`/api/invoices/${d2}/finalize`, a.cookie, {});
  check("Rechnung 2 finalisiert", fin2.status === 200, `HTTP ${fin2.status}`);
  const number2 = String(fin2.json?.number ?? "");
  check("Nummer 2", number2 === "RE-2026-0002", number2);

  const storno = await postJson(`/api/invoices/${d2}/storno`, a.cookie, { reason: "Testlauf 09" });
  check("Storno erzeugt", storno.status === 200, `HTTP ${storno.status}`);
  const stornoRow = storno.json?.storno as { id?: string; number?: string } | undefined;
  const stornoId = String(stornoRow?.id ?? "");
  const number3 = String(stornoRow?.number ?? "");
  check("Nummer Gegenbeleg", number3 === "RE-2026-0003", number3);

  // Ohne Bestand ist alles Folgende bedeutungslos: Ein leerer Nummernstring
  // steckt in jedem HTML, und die Liste waere scheinbar gruen. Lieber hier
  // abbrechen als falsche Zuversicht ausgeben.
  if (!number1 || !number2 || !number3 || !stornoId) {
    throw new Error("Bestand konnte nicht hergestellt werden — Abbruch vor den Folgeprüfungen.");
  }

  // ==========================================================================
  // 2 — Die Liste: alle Zustände, Default laufendes Jahr
  // ==========================================================================
  console.log("\n2 — Liste");

  const list = await get("/rechnungen", a.cookie);
  check("Seite rendert", list.status === 200, `HTTP ${list.status}`);
  check("Rechnung 1 gelistet", list.body.includes(number1));
  check("Rechnung 2 gelistet (storniert)", list.body.includes(number2));
  check("Gegenbeleg gelistet", list.body.includes(number3));
  check("Entwurf gelistet", list.body.includes("Entwurf AG"));
  check(
    "Vorjahr nicht gelistet (Default = laufendes Jahr)",
    !list.body.includes("Vorjahr AG"),
  );
  check("alle vier Status-Labels sichtbar", ["Entwurf", "Final", "Storniert", "Stornorechnung"].every((label) => list.body.includes(label)));

  // Kennzahlen (018): drei nicht-Entwürfe, und das Storno-Paar hebt sich auf —
  // 1190 + 595 − 595 = 1190 brutto. Der Entwurf über 357 € zählt nicht mit,
  // der Vorjahres-Entwurf liegt außerhalb des Zeitraums.
  const listText = visibleText(list.body);
  check("Kennzahl: 3 ausgestellte Rechnungen", listText.includes("Ausgestellt 3 Rechnungen"), listText.slice(listText.indexOf("Ausgestellt"), listText.indexOf("Ausgestellt") + 70));
  check("Kennzahl: Bruttosumme 1.190,00 €", listText.includes("Bruttosumme 1.190,00"));
  check("Storno-Paar hebt sich auf (nicht 1.785,00)", !listText.includes("Bruttosumme 1.785,00"));
  check("Entwurf zählt nicht mit (nicht 1.547,00)", !listText.includes("Bruttosumme 1.547,00"));
  check("Entwürfe ausdrücklich ausgenommen", listText.includes("ohne Entwürfe"));
  check("Zeitraum sichtbar", listText.includes("01.01.2026 – 31.12.2026"));

  // ==========================================================================
  // 3 — Filter
  // ==========================================================================
  console.log("\n3 — Filter");

  const onlyDrafts = await get("/rechnungen?status=draft", a.cookie);
  check("Status-Chip Entwurf: Entwurf da", onlyDrafts.body.includes("Entwurf AG"));
  check("Status-Chip Entwurf: Rechnung 1 weg", !onlyDrafts.body.includes(number1));

  const onlyStorno = await get("/rechnungen?status=storno", a.cookie);
  check("Status-Chip Storno: Gegenbeleg da", onlyStorno.body.includes(number3));
  check("Status-Chip Storno: Rechnung 1 weg", !onlyStorno.body.includes(number1));

  const search = await get("/rechnungen?q=Muster", a.cookie);
  check("Suche nach Empfänger trifft", search.body.includes(number2) && search.body.includes(number3));
  check("Suche nach Empfänger schließt aus", !search.body.includes("Kunden AG"));

  const searchNumber = await get(`/rechnungen?q=${encodeURIComponent(number1)}`, a.cookie);
  check("Suche nach Nummer trifft", searchNumber.body.includes(number1));
  check("Suche nach Nummer schließt aus", !searchNumber.body.includes(number3));

  const wildcard = await get("/rechnungen?q=%25", a.cookie);
  check(
    "Suche nach „%“ trifft nichts (Maskierung)",
    wildcard.body.includes("Keine Rechnung im aktiven Filter"),
  );

  const july10 = await get("/rechnungen?range=custom&from=2026-07-10&to=2026-07-10", a.cookie);
  check("Zeitraum 10.07.: Rechnung 1 da", july10.body.includes(number1));
  check("Zeitraum 10.07.: Gegenbeleg weg", !july10.body.includes(number3));

  const lastYear = await get("/rechnungen?range=custom&from=2025-01-01&to=2025-12-31", a.cookie);
  check("Zeitraum 2025: nur der Vorjahres-Entwurf", lastYear.body.includes("Vorjahr AG"));

  const emptyFilter = await get("/rechnungen?range=custom&from=2024-01-01&to=2024-12-31", a.cookie);
  check(
    "leeres Filterergebnis zeigt seinen eigenen Zustand",
    emptyFilter.body.includes("Keine Rechnung im aktiven Filter"),
  );

  // ==========================================================================
  // 4 — Routing: Entwurf → Editor, finalisiert → Detail
  // ==========================================================================
  console.log("\n4 — Routing und Detailansicht");

  const draftPage = await get(`/rechnungen/${draftId}`, a.cookie);
  check("Entwurf öffnet den Editor", draftPage.body.includes("Entwurf bearbeiten"));

  const detail = await get(`/rechnungen/${d1}`, a.cookie);
  check("finalisiert öffnet die Detailansicht", detail.body.includes("unveränderbar"));
  check("Nummer sichtbar", detail.body.includes(number1));
  check("Käufer sichtbar", detail.body.includes("Kunden AG"));
  check("Verkäufer-Snapshot sichtbar", detail.body.includes("Lieferant GmbH"));
  check("Summen sichtbar", detail.body.includes("1.000,00") && detail.body.includes("190,00"));
  check("tax_breakdown je Gruppe", detail.body.includes("Steueraufschlüsselung"));
  check("Downloads angeboten", detail.body.includes("Herunterladen"));
  check("Stornieren angeboten", detail.body.includes("Stornieren"));

  const cancelled = await get(`/rechnungen/${d2}`, a.cookie);
  check("storniertes Original verlinkt den Gegenbeleg", cancelled.body.includes(number3));
  check("kein Stornieren mehr angeboten", !cancelled.body.includes(">Stornieren<"));

  const stornoDetail = await get(`/rechnungen/${stornoId}`, a.cookie);
  check("Gegenbeleg verlinkt das Original", stornoDetail.body.includes(number2));
  check("Gegenbeleg zeigt negativen Betrag", stornoDetail.body.includes("-595,00"));

  // ==========================================================================
  // 5 — Einzel-Download: byte-identisch mit dem Archiv
  // ==========================================================================
  console.log("\n5 — Einzel-Download");

  const storage = storageFor(a);

  const paths = {
    pdf: `${process.env.E2E_ORG_A}/${d1}/zugferd.pdf`,
    xml: `${process.env.E2E_ORG_A}/${d1}/xrechnung.xml`,
  };

  const archivedPdf = await storage.download(paths.pdf);
  const archivedXml = await storage.download(paths.xml);
  check("Archiv-PDF direkt bei Storage lesbar", archivedPdf.data !== null, archivedPdf.error?.message ?? "");
  check("Archiv-XML direkt bei Storage lesbar", archivedXml.data !== null, archivedXml.error?.message ?? "");

  const referencePdf = new Uint8Array(await archivedPdf.data!.arrayBuffer());
  const referenceXml = new Uint8Array(await archivedXml.data!.arrayBuffer());

  const pdfRedirect = await get(`/api/invoices/${d1}/download?format=zugferd`, a.cookie);
  check("PDF-Download leitet weiter", pdfRedirect.status === 307, `HTTP ${pdfRedirect.status}`);
  check(
    "signierte URL, kein öffentlicher Pfad",
    pdfRedirect.location.includes("/object/sign/") && pdfRedirect.location.includes("token="),
  );
  check(
    "Dateiname aus der Rechnungsnummer",
    decodeURIComponent(pdfRedirect.location).includes(`${number1}.pdf`),
    decodeURIComponent(pdfRedirect.location).split("?")[1]?.slice(0, 120) ?? "",
  );

  const pdfDownload = await get(`/api/invoices/${d1}/download?format=zugferd`, a.cookie, true);
  check("PDF ausgeliefert", pdfDownload.status === 200, `HTTP ${pdfDownload.status}`);
  check("PDF byte-identisch mit dem Archiv", sameBytes(pdfDownload.bytes, referencePdf), `${pdfDownload.bytes.byteLength} B`);
  check("als Download ausgeliefert", pdfDownload.disposition.includes("attachment"), pdfDownload.disposition.slice(0, 90));

  const xmlDownload = await get(`/api/invoices/${d1}/download?format=xrechnung`, a.cookie, true);
  check("XML ausgeliefert", xmlDownload.status === 200, `HTTP ${xmlDownload.status}`);
  check("XML byte-identisch mit dem Archiv", sameBytes(xmlDownload.bytes, referenceXml), `${xmlDownload.bytes.byteLength} B`);

  const draftDownload = await get(`/api/invoices/${draftId}/download?format=zugferd`, a.cookie);
  check("Entwurf hat kein Artefakt", draftDownload.status === 404, `HTTP ${draftDownload.status}`);

  // ==========================================================================
  // 6 — Sammel-ZIP
  // ==========================================================================
  console.log("\n6 — Sammel-ZIP");

  const zipResponse = await postJson("/api/invoices/export", a.cookie, { ids: [d1, d2, stornoId] });
  check("ZIP geliefert", zipResponse.status === 200, `HTTP ${zipResponse.status} ${zipResponse.text.slice(0, 160)}`);
  check("als Archiv deklariert", zipResponse.contentType === "application/zip", zipResponse.contentType);
  check("Dateiname gesetzt", /filename="rechnungen-\d{4}-\d{2}-\d{2}\.zip"/.test(zipResponse.disposition), zipResponse.disposition);
  check("nichts übersprungen", zipResponse.skipped === "0", zipResponse.skipped);

  const zip = await JSZip.loadAsync(zipResponse.bytes);
  const names = Object.keys(zip.files).sort();
  check(
    "je Rechnung beide Formate",
    names.length === 6 &&
      [number1, number2, number3].every(
        (number) => names.includes(`${number}.pdf`) && names.includes(`${number}.xml`),
      ),
    names.join(", "),
  );

  const zipPdf = new Uint8Array(await zip.file(`${number1}.pdf`)!.async("uint8array"));
  const zipXml = new Uint8Array(await zip.file(`${number1}.xml`)!.async("uint8array"));
  check("PDF im ZIP byte-identisch mit dem Archiv", sameBytes(zipPdf, referencePdf), `${zipPdf.byteLength} B`);
  check("XML im ZIP byte-identisch mit dem Archiv", sameBytes(zipXml, referenceXml), `${zipXml.byteLength} B`);
  check("PDF im ZIP ist ein PDF", new TextDecoder().decode(zipPdf.slice(0, 5)) === "%PDF-");
  check(
    "XML im ZIP ist die XRechnung",
    new TextDecoder().decode(zipXml).includes("CrossIndustryInvoice"),
  );

  const zipDraftOnly = await postJson("/api/invoices/export", a.cookie, { ids: [draftId] });
  check("Entwurf allein ergibt kein Archiv", zipDraftOnly.status === 404, `HTTP ${zipDraftOnly.status}`);

  const zipMixed = await postJson("/api/invoices/export", a.cookie, { ids: [d1, draftId] });
  check("Entwurf in gemischter Auswahl wird ausgelassen", zipMixed.status === 200, `HTTP ${zipMixed.status}`);
  const mixedNames = Object.keys((await JSZip.loadAsync(zipMixed.bytes)).files).sort();
  check("nur die finalisierte im Archiv", mixedNames.join(",") === `${number1}.pdf,${number1}.xml`, mixedNames.join(", "));

  const zipEmpty = await postJson("/api/invoices/export", a.cookie, { ids: [] });
  check("leere Auswahl abgewiesen", zipEmpty.status === 422, `HTTP ${zipEmpty.status}`);

  const zipGarbage = await postJson("/api/invoices/export", a.cookie, { ids: ["nicht-uuid"] });
  check("Nicht-UUID abgewiesen (kein 22P02)", zipGarbage.status === 422, `HTTP ${zipGarbage.status}`);

  // ==========================================================================
  // 7 — RLS: der zweite Mandant
  // ==========================================================================
  console.log("\n7 — Mandantentrennung");

  const listB = await get("/rechnungen", b.cookie);
  check("B sieht seine eigene Zeile", listB.body.includes("B-Kunde AG"));
  check("B sieht keine Rechnung von A", !listB.body.includes(number1) && !listB.body.includes(number3));
  check("B sieht keine Kennzahl von A", !listB.body.includes("1.190,00"));

  const detailB = await get(`/rechnungen/${d1}`, b.cookie);
  check("B kommt nicht an die Detailansicht von A", detailB.status === 404, `HTTP ${detailB.status}`);

  const downloadB = await get(`/api/invoices/${d1}/download?format=zugferd`, b.cookie);
  check("B bekommt keine signierte URL auf A", downloadB.status === 404, `HTTP ${downloadB.status}`);

  const zipB = await postJson("/api/invoices/export", b.cookie, { ids: [d1, d2, stornoId] });
  check("B bekommt kein Archiv von A", zipB.status === 404, `HTTP ${zipB.status}`);

  const storageB = storageFor(b);
  const stolen = await storageB.download(paths.pdf);
  check("B kommt auch direkt bei Storage nicht heran", stolen.data === null, stolen.error?.message ?? "");

  const anonDownload = await fetch(`${BASE}/api/invoices/${d1}/download?format=zugferd`, {
    redirect: "manual",
  });
  check("ohne Session kein Download", anonDownload.status !== 307, `HTTP ${anonDownload.status}`);

  // ==========================================================================
  console.log(`\n=== Ergebnis: ${failures === 0 ? "alle Prüfungen grün" : `${failures} FEHLGESCHLAGEN`} ===\n`);
  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
