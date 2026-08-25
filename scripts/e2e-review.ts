/**
 * End-to-end-Verifikation des Import-Reviews (Spec 11) gegen die LAUFENDE App.
 *
 *   npx tsx scripts/e2e-review.ts
 *
 * Kein Unit-Test: Es laufen die echten Route Handler, die echte RLS, die echte
 * Signed-URL-Ausstellung und das server-gerenderte Review — mit den Sessions
 * zweier echter Nutzer.
 *
 * Voraussetzung: `npm run dev` laeuft auf Port 3000, die Testnutzer
 * `import-a@example.test` / `import-b@example.test` existieren, und das Profil
 * von A ist ausgefuellt (sonst traegt der Entwurf keinen Verkaeufer).
 *
 * **Was hier NICHT geprueft wird und warum.** Das Bestaetigen selbst ist eine
 * Server Action und laeuft ueber einen Aufruf, dessen Kennung erst der Build
 * vergibt. Ein Skript, das sie sich aus dem Client-Bundle zieht, prueft am Ende
 * seine eigene Bastelei mit. Der Confirm-Weg wird deshalb im Visual
 * Verification Loop **durch die Oberflaeche** ausgeloest und danach in der DB
 * gegengelesen — dort ist er ohnehin aussagekraeftiger, weil das Gate ein
 * Zustand des Formulars ist.
 */

import { readFileSync } from "node:fs";

import { createServerClient } from "@supabase/ssr";

import { loadEnv, requireE2EPassword } from "./load-env";
import { AUTH_COOKIE_OPTIONS } from "@/lib/supabase/cookie-options";
import { ARTIFACT_BUCKET } from "@/lib/invoice/archive";
import { MARKDOWN_TEMPLATE, TEMPLATE_PATH } from "@/lib/import/markdown/template";

loadEnv();

const BASE = process.env.E2E_BASE_URL ?? "http://localhost:3000";
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL!;
const SUPABASE_KEY = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!;
const PASSWORD = requireE2EPassword();

let failures = 0;

function check(label: string, ok: boolean, detail = ""): void {
  if (!ok) failures += 1;
  console.log(`  ${ok ? "OK  " : "ROT "} ${label}${detail ? `  — ${detail}` : ""}`);
}

type SessionClient = ReturnType<typeof createServerClient>;

async function signIn(email: string): Promise<{ cookie: string; supabase: SessionClient }> {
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

  return {
    cookie: [...jar].map(([name, value]) => `${name}=${value}`).join("; "),
    supabase,
  };
}

const utf8 = (text: string): Uint8Array => new TextEncoder().encode(text);

async function upload(
  cookie: string,
  filename: string,
  content: Uint8Array,
  contentType: string,
): Promise<{ status: number; id?: string; fileType?: string }> {
  const form = new FormData();
  form.append("file", new File([content as BlobPart], filename, { type: contentType }));

  const response = await fetch(`${BASE}/api/imports`, {
    method: "POST",
    headers: { cookie },
    body: form,
  });

  const body = (await response.json().catch(() => null)) as
    | { id?: string; fileType?: string }
    | null;

  return { status: response.status, id: body?.id, fileType: body?.fileType };
}

async function advance(cookie: string, jobId: string): Promise<number> {
  const response = await fetch(`${BASE}/api/imports/${jobId}/advance`, {
    method: "POST",
    headers: { cookie },
  });
  return response.status;
}

/** Das Review server-seitig rendern lassen und das HTML zurueckgeben. */
async function reviewPage(
  cookie: string,
  jobId: string,
): Promise<{ status: number; html: string }> {
  const response = await fetch(`${BASE}/import/${jobId}`, {
    headers: { cookie },
    redirect: "manual",
  });

  return { status: response.status, html: await response.text() };
}

type JobRow = {
  id: string;
  status: string;
  file_type: string | null;
  source_path: string | null;
  extraction_result: unknown;
  field_confidence: unknown;
  error_text: string | null;
  invoice_id: string | null;
};

async function readJob(supabase: SessionClient, jobId: string): Promise<JobRow | null> {
  const { data } = await supabase
    .from("import_jobs")
    .select(
      "id, status, file_type, source_path, extraction_result, field_confidence, error_text, invoice_id",
    )
    .eq("id", jobId)
    .maybeSingle();

  return (data as JobRow | null) ?? null;
}

/**
 * Die Vorlage mit zwei gezielten Abweichungen, die den **Parser** passieren
 * und erst die Regel-Confidence ausloesen.
 *
 * Das ist der ehrlichere Weg zu markierten Feldern als eine hingeschriebene
 * `field_confidence`: Die Markierungen entstehen hier wirklich im Lauf — der
 * Parser liest die Struktur, `ruleConfidence` bewertet die Werte darin.
 *
 *  - `07/08/2026` ist strukturell ein Datum und trotzdem keines, das gelesen
 *    werden darf (7. August oder 8. Juli — das raet niemand) → `not_a_date`.
 *  - Die leere USt-IdNr. ist erlaubt und trotzdem markierungswuerdig, weil ihr
 *    Fehlen eine bewusste Entscheidung sein soll → `missing`.
 */
const MARKDOWN_MARKIERT = MARKDOWN_TEMPLATE.replace(
  "- Rechnungsdatum: 30.07.2026",
  "- Rechnungsdatum: 07/08/2026",
).replace("- USt-IdNr.: DE123456789", "- USt-IdNr.:");

/** Eine Datei, die von der Vorlage abweicht — hier faellt eine Spalte weg. */
const MARKDOWN_KAPUTT = MARKDOWN_TEMPLATE.replace(
  "| Beschreibung | Menge | Einzelpreis | Steuersatz | Einheit |",
  "| Beschreibung | Menge | Preis | Steuersatz | Einheit |",
);

/**
 * Ist der Bestaetigen-Knopf da — und ist er offen oder gesperrt?
 *
 * Getrennt von „nicht gesperrt", weil ein fehlender Knopf sonst als offener
 * Knopf durchginge. Genau das ist beim ersten Lauf passiert: Die Seite zeigte
 * den Fortschrittszustand, es gab ueberhaupt keinen Knopf, und eine Pruefung
 * auf `!disabled` war deshalb gruen, ohne etwas zu belegen.
 */
function confirmButton(html: string): "offen" | "gesperrt" | "fehlt" {
  const match = /<button[^>]*>\s*Import bestätigen/.exec(html);
  if (!match) return "fehlt";

  // Die Klassenliste muss raus, **bevor** auf `disabled` geprueft wird: Der
  // Button traegt `disabled:pointer-events-none disabled:opacity-50` aus dem
  // Design-System. Ein naives `/disabled/` findet diese Klassen und meldet
  // jeden Knopf als gesperrt — im ersten Lauf hat genau das die Pruefung
  // „Knopf ist gesperrt" falsch gruen gemacht.
  const ohneKlassen = match[0].replace(/class="[^"]*"/g, "");
  return /\sdisabled(=|\s|>|$)/.test(ohneKlassen) ? "gesperrt" : "offen";
}

/**
 * Das Markup ohne die RSC-Nutzlast.
 *
 * Die Begruendungs-Kuerzel (`not_a_date`) stehen zu Recht in den Props, die an
 * die Client-Komponente gehen — sie waehlt daraus den Satz aus. Geprueft
 * werden soll, dass sie nicht **sichtbar** werden, und dafuer muessen die
 * `<script>`-Bloecke vorher weg.
 */
function sichtbaresMarkup(html: string): string {
  return html.replace(/<script[\s\S]*?<\/script>/g, "");
}

async function main(): Promise<void> {
  const a = await signIn("import-a@example.test");
  const b = await signIn("import-b@example.test");

  // ========================================================================
  console.log("\n=== 1 — Markdown ohne Markierung: Gate steht sofort offen ===");
  // ========================================================================

  const sauber = await upload(a.cookie, "vorlage.md", utf8(MARKDOWN_TEMPLATE), "text/markdown");
  check("Upload angenommen", sauber.status === 201, `HTTP ${sauber.status}`);
  const sauberId = sauber.id;
  if (!sauberId) throw new Error("kein Job — Abbruch");

  check("advance -> 200", (await advance(a.cookie, sauberId)) === 200);

  const sauberJob = await readJob(a.supabase, sauberId);
  check("Status extracted", sauberJob?.status === "extracted", String(sauberJob?.status));
  check(
    "keine Markierung im deterministischen Pfad",
    Object.keys((sauberJob?.field_confidence ?? {}) as object).length === 0,
    JSON.stringify(sauberJob?.field_confidence),
  );

  const sauberSeite = await reviewPage(a.cookie, sauberId);
  check("Review antwortet 200", sauberSeite.status === 200, `HTTP ${sauberSeite.status}`);
  // Zuerst: Ist ueberhaupt die Split-View da? Ohne diesen Nachweis waeren alle
  // folgenden Pruefungen Aussagen ueber eine Seite, die es nicht gibt.
  check("es ist wirklich die Split-View", sauberSeite.html.includes("Import prüfen"));
  check(
    "Split-View gerendert (Quelle + Formular)",
    sauberSeite.html.includes("vorlage.md") && sauberSeite.html.includes("Import bestätigen"),
  );
  check(
    "Werte aus der Datei stehen im Formular",
    sauberSeite.html.includes('value="Kunden AG"') &&
      sauberSeite.html.includes('value="2026-07-30"'),
  );
  check(
    "Betraege wortgetreu uebernommen",
    sauberSeite.html.includes('value="100.00"') && sauberSeite.html.includes('value="249.50"'),
  );
  check(
    "kein Confirm-Gate, weil nichts markiert ist",
    !sauberSeite.html.includes("markierten Werten geprüft"),
  );
  check(
    "Bestaetigen-Knopf ist vorhanden und offen",
    confirmButton(sauberSeite.html) === "offen",
    confirmButton(sauberSeite.html),
  );

  // ========================================================================
  console.log("\n=== 2 — Markierte Felder sperren das Gate (echte Markierungen) ===");
  // ========================================================================

  const markiert = await upload(
    a.cookie,
    "unsicher.md",
    utf8(MARKDOWN_MARKIERT),
    "text/markdown",
  );
  const markiertId = markiert.id;
  if (!markiertId) throw new Error("kein Job — Abbruch");
  check("advance -> 200", (await advance(a.cookie, markiertId)) === 200);

  const markiertJob = await readJob(a.supabase, markiertId);
  const marks = (markiertJob?.field_confidence ?? {}) as Record<
    string,
    { level: string; reasons: string[] }
  >;

  check("Status extracted", markiertJob?.status === "extracted", String(markiertJob?.status));
  check("zwei Felder markiert", Object.keys(marks).length === 2, Object.keys(marks).join(", "));
  check(
    "unlesbares Datum als not_a_date",
    marks["issueDate"]?.reasons.includes("not_a_date") === true,
    JSON.stringify(marks["issueDate"]),
  );
  check(
    "fehlende USt-IdNr. als missing",
    marks["buyer.vatId"]?.reasons.includes("missing") === true,
    JSON.stringify(marks["buyer.vatId"]),
  );

  const markiertSeite = await reviewPage(a.cookie, markiertId);
  check("Review antwortet 200", markiertSeite.status === 200, `HTTP ${markiertSeite.status}`);
  check(
    "Fortschritt der Pruefung sichtbar",
    markiertSeite.html.includes("0 von 2 markierten Werten geprüft"),
  );
  check(
    "beide offenen Punkte namentlich genannt",
    markiertSeite.html.includes("Rechnungsdatum") && markiertSeite.html.includes("USt-IdNr."),
  );
  check(
    "Begruendung im Klartext, nicht als Kuerzel",
    markiertSeite.html.includes("nicht als Datum lesen") &&
      markiertSeite.html.includes("Im Dokument nicht gefunden"),
    "",
  );
  check(
    "kein rohes Kuerzel im sichtbaren Markup",
    !/not_a_date|pass_mismatch|totals_mismatch/.test(sichtbaresMarkup(markiertSeite.html)),
  );
  check(
    "Bestaetigen-Knopf ist vorhanden und gesperrt",
    confirmButton(markiertSeite.html) === "gesperrt",
    confirmButton(markiertSeite.html),
  );
  check(
    "das unlesbare Datum steht nicht falsch im Feld",
    !markiertSeite.html.includes('value="2026-08-07"') &&
      !markiertSeite.html.includes('value="2026-07-08"'),
  );

  // ========================================================================
  console.log("\n=== 3 — Zwei-Pass-Kandidaten werden beide angeboten ===");
  // ========================================================================

  // Der Zwei-Pass-Diff entsteht nur im PDF-Pfad, und den zieht der Worker
  // (Spec 10, offen). Geprueft wird hier deshalb die **Anzeige**: eine
  // `field_confidence` in genau der Form, die `passMismatch` erzeugt, wird an
  // einen echten Job gehaengt und muss im Review als Auswahl erscheinen.
  // Dass die Form stimmt, haelt `scripts/check-review.ts` fest.
  const { error: seedFehler } = await a.supabase
    .from("import_jobs")
    .update({
      field_confidence: {
        "buyer.name": {
          level: "unsure",
          reasons: ["pass_mismatch"],
          alternative: "Kunden AG (Zweigstelle Nord)",
        },
        "lines.0.unitPrice": {
          level: "unsure",
          reasons: ["pass_mismatch"],
          alternative: "160,00",
        },
      },
    })
    .eq("id", markiertId);

  check("Kandidaten an den Job gehaengt", seedFehler === null, seedFehler?.message ?? "");

  const kandidatenSeite = await reviewPage(a.cookie, markiertId);
  check(
    "zweiter Leseversuch wird angeboten",
    kandidatenSeite.html.includes("2. Leseversuch"),
  );
  check(
    "der abweichende Empfaenger steht zur Wahl",
    kandidatenSeite.html.includes("Kunden AG (Zweigstelle Nord)"),
  );
  check(
    "der abweichende Betrag steht zur Wahl",
    kandidatenSeite.html.includes("160,00"),
  );
  check(
    "der Wert aus Pass 1 steht weiterhin im Feld",
    kandidatenSeite.html.includes('value="Kunden AG"'),
  );
  check(
    "Gate zaehlt jetzt zwei andere offene Punkte",
    kandidatenSeite.html.includes("0 von 2 markierten Werten geprüft"),
  );

  // ========================================================================
  console.log("\n=== 4 — Fehlgeschlagener Import: Klartext und zwei Auswege ===");
  // ========================================================================

  const kaputt = await upload(a.cookie, "abweichung.md", utf8(MARKDOWN_KAPUTT), "text/markdown");
  const kaputtId = kaputt.id;
  if (!kaputtId) throw new Error("kein Job — Abbruch");
  await advance(a.cookie, kaputtId);

  const kaputtJob = await readJob(a.supabase, kaputtId);
  check("Status failed", kaputtJob?.status === "failed", String(kaputtJob?.status));
  check(
    "Fehlertext nennt eine Zeilennummer",
    /Zeile \d+/.test(kaputtJob?.error_text ?? ""),
    kaputtJob?.error_text ?? "",
  );
  check("kein Extraktionsergebnis", kaputtJob?.extraction_result === null);

  const kaputtSeite = await reviewPage(a.cookie, kaputtId);
  check("Review antwortet 200", kaputtSeite.status === 200, `HTTP ${kaputtSeite.status}`);
  check("Fehler im Klartext gezeigt", kaputtSeite.html.includes("Import fehlgeschlagen"));
  check(
    "Zeilennummer steht in der Oberflaeche",
    /Zeile \d+/.test(kaputtSeite.html),
  );
  check("Link auf die Vorlage", kaputtSeite.html.includes(TEMPLATE_PATH));
  check("Ausweg 1: erneut versuchen", kaputtSeite.html.includes("Erneut versuchen"));
  check(
    "Ausweg 2: manuell erfassen",
    kaputtSeite.html.includes("Manuell erfassen") && kaputtSeite.html.includes("/rechnungen/neu"),
  );
  check("kein Formular im Fehlerfall", !kaputtSeite.html.includes("Import bestätigen"));

  // Retry: derselbe Endzustand, kein zweiter Job.
  const vorRetry = (await a.supabase.from("import_jobs").select("id", { count: "exact", head: true }))
    .count;
  await advance(a.cookie, kaputtId);
  const nachRetry = await readJob(a.supabase, kaputtId);
  const jobsNachRetry = (
    await a.supabase.from("import_jobs").select("id", { count: "exact", head: true })
  ).count;

  check("Retry fuehrt zum selben Endzustand", nachRetry?.status === "failed", String(nachRetry?.status));
  check(
    "Retry erzeugt keinen zweiten Job",
    vorRetry === jobsNachRetry,
    `${vorRetry} -> ${jobsNachRetry}`,
  );
  check(
    "Retry erzeugt denselben Fehlertext",
    nachRetry?.error_text === kaputtJob?.error_text,
    nachRetry?.error_text ?? "",
  );

  // ========================================================================
  console.log("\n=== 5 — Import in Arbeit: PDF wartet auf den Worker ===");
  // ========================================================================

  const pdfBytes = new Uint8Array(readFileSync("out/einfach-19.zugferd.pdf"));
  const pdf = await upload(a.cookie, "rechnung.pdf", pdfBytes, "application/pdf");
  const pdfId = pdf.id;
  if (!pdfId) throw new Error("kein PDF-Job — Abbruch");

  check("PDF angenommen", pdf.status === 201 && pdf.fileType === "pdf", String(pdf.fileType));
  check("advance laesst das PDF in Ruhe", (await advance(a.cookie, pdfId)) === 200);

  const pdfJob = await readJob(a.supabase, pdfId);
  check("PDF bleibt uploaded (Worker ist zustaendig)", pdfJob?.status === "uploaded", String(pdfJob?.status));

  const pdfSeite = await reviewPage(a.cookie, pdfId);
  check("Fortschrittszustand statt leerer Flaeche", pdfSeite.html.includes("Import läuft"));
  check(
    "die Stufen sind benannt",
    pdfSeite.html.includes("Wird ausgewertet") && pdfSeite.html.includes("Bereit zur Prüfung"),
  );
  check(
    "erklaert, warum es stehen kann",
    pdfSeite.html.includes("lokalen Extraktions-Worker"),
  );

  // ========================================================================
  console.log("\n=== 6 — Quellanzeige: Canvas statt eingebettetem PDF ===");
  // ========================================================================

  // `rules/security.md`: hochgeladene Dateien werden nie ausgefuehrt und nie
  // inline aus vertrauenswuerdiger Origin gerendert. Das Review darf die
  // Quelle also nicht in ein Element haengen, das der Browser selbst oeffnet.
  const quelleHtml = kandidatenSeite.html;
  // Die URL steht in der RSC-Nutzlast und ist dort escaped — deshalb wird auf
  // `\` und `"` gleichermassen abgeschnitten.
  const signierteUrlImHtml = /https?:\/\/[^"'\\ ]*\/object\/sign\/[^"'\\ ]+/
    .exec(quelleHtml)?.[0]
    ?.replace(/&amp;/g, "&");

  check("signierte Quell-URL wird an den Viewer gereicht", Boolean(signierteUrlImHtml));
  check(
    "kein <embed>/<iframe>/<object> auf die Quelle",
    !/<(embed|iframe|object)\b[^>]*\/object\/sign\//.test(quelleHtml),
  );
  check(
    "pdf.js-Worker liegt als statisches Asset bereit",
    (await fetch(`${BASE}/pdf.worker.min.mjs`)).ok,
  );

  if (signierteUrlImHtml) {
    // Die Signatur entsteht aus A's Session — sie muss fuer A funktionieren.
    const geladen = await fetch(signierteUrlImHtml);
    const inhalt = await geladen.text();
    check("A kann die Quelle ueber die Signatur laden", geladen.ok, `HTTP ${geladen.status}`);
    check(
      "geladen wird die hochgeladene Datei",
      inhalt.includes("## Positionen"),
      `${inhalt.length} Zeichen`,
    );
  }

  // ========================================================================
  console.log("\n=== 7 — RLS: Mandant B kommt an nichts heran ===");
  // ========================================================================

  const fremdeSeite = await reviewPage(b.cookie, markiertId);
  check("B bekommt A's Review nicht", fremdeSeite.status === 404, `HTTP ${fremdeSeite.status}`);

  const { data: bSieht } = await b.supabase.from("import_jobs").select("id");
  const idsVonB = new Set(((bSieht ?? []) as Array<{ id: string }>).map((row) => row.id));
  check(
    "keiner von A's Jobs ist fuer B sichtbar",
    ![sauberId, markiertId, kaputtId, pdfId].some((id) => idsVonB.has(id)),
    `B sieht ${idsVonB.size} eigene Jobs`,
  );

  const pfadVonA = markiertJob?.source_path ?? "";
  const { data: fremdeSignatur, error: signaturFehler } = await b.supabase.storage
    .from(ARTIFACT_BUCKET)
    .createSignedUrl(pfadVonA, 60);

  check(
    "B bekommt keine Signatur auf A's Quelldatei",
    fremdeSignatur === null && signaturFehler !== null,
    signaturFehler?.message ?? "Signatur erteilt — das waere ein Leck",
  );

  const { data: fremderDownload, error: downloadFehler } = await b.supabase.storage
    .from(ARTIFACT_BUCKET)
    .download(pfadVonA);

  check(
    "B kann A's Quelldatei auch nicht direkt laden",
    fremderDownload === null && downloadFehler !== null,
    downloadFehler?.message ?? "Download gelang — das waere ein Leck",
  );

  const ohneSession = await fetch(`${BASE}/import/${markiertId}`, { redirect: "manual" });
  check(
    "ohne Session fuehrt das Review auf den Login",
    ohneSession.status === 307 || ohneSession.status === 302,
    `HTTP ${ohneSession.status} -> ${ohneSession.headers.get("location") ?? ""}`,
  );

  // ========================================================================
  console.log("\n=== 8 — Die Import-Liste zeigt den Live-Status ===");
  // ========================================================================

  const liste = await fetch(`${BASE}/import`, { headers: { cookie: a.cookie } });
  const listeHtml = await liste.text();

  check("Liste antwortet 200", liste.ok, `HTTP ${liste.status}`);
  check("Dropzone vorhanden", listeHtml.includes("Datei hierher ziehen"));
  check("Vorlage verlinkt", listeHtml.includes(TEMPLATE_PATH));
  check(
    "die Zustaende stehen als Label da",
    listeHtml.includes("Bereit zur Prüfung") &&
      listeHtml.includes("Fehlgeschlagen") &&
      listeHtml.includes("Wartet"),
  );
  check("Dateinamen der Jobs sichtbar", listeHtml.includes("unsicher.md"));

  // Die Liste von B darf keinen einzigen dieser Jobs zeigen.
  const listeB = await fetch(`${BASE}/import`, { headers: { cookie: b.cookie } });
  const listeBHtml = await listeB.text();
  check(
    "B's Liste ist leer",
    listeBHtml.includes("Noch nichts importiert") && !listeBHtml.includes("unsicher.md"),
  );

  console.log(`\n=== Ergebnis: ${failures === 0 ? "alle Pruefungen gruen" : `${failures} rot`} ===\n`);
  console.log(`  Jobs fuer den Visual-Loop:`);
  console.log(`    ohne Markierung : ${BASE}/import/${sauberId}`);
  console.log(`    markiert        : ${BASE}/import/${markiertId}`);
  console.log(`    fehlgeschlagen  : ${BASE}/import/${kaputtId}`);
  console.log(`    in Arbeit (PDF) : ${BASE}/import/${pdfId}\n`);
}

main()
  .then(() => {
    process.exitCode = failures === 0 ? 0 : 1;
  })
  .catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
