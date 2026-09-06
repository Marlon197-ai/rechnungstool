/**
 * HTTP-Wrapper um KoSIT, veraPDF und Mustang (guidelines 009).
 *
 * Bewusst ohne Abhaengigkeiten: Der Dienst ist ein interner Prozessstarter, und
 * jede Bibliothek hier waere zusaetzliche Angriffsflaeche in einem Container,
 * der fremde Dokumente entgegennimmt.
 *
 * Die Antwortform ist identisch mit `src/lib/validation/types.ts`
 * (`{ valid, report, errors, scenario }`) — der HTTP- und der lokale Adapter
 * sind gegeneinander austauschbar.
 *
 * ACHTUNG: unverifiziert (siehe Dockerfile) — kein Docker-Daemon auf dem
 * Entwicklungsrechner. Verifikation gehoert zu Spec 16.
 */

import { execFile } from "node:child_process";
import { createHash, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

const TOOLS = process.env.TOOLS ?? "/opt/tools";
const PORT = Number(process.env.PORT ?? 8080);
const TOKEN = process.env.VALIDATOR_TOKEN?.trim() || null;

/**
 * Ohne Token startet der Dienst nicht (Review 04.08.2026, Befund S7).
 *
 * Vorher lief er in dem Fall ohne jede Authentifizierung und vermerkte das nur
 * in einer Logzeile. Die Netz-Isolation gehoert zum Deployment (Spec 16) — bis
 * dahin waere der Auslieferungszustand „offen, sofern jemand daran denkt"
 * gewesen. Ein Dienst, der fremde Dokumente entgegennimmt und JVMs startet,
 * darf diesen Default nicht haben.
 *
 * Die Ausnahme ist ausdruecklich und muss getippt werden — fuer den Lauf gegen
 * `tools/bin` auf dem Entwicklungsrechner, wo der Dienst an localhost haengt.
 */
const ALLOW_ANONYMOUS = process.env.VALIDATOR_ALLOW_ANONYMOUS === "1";

if (!TOKEN && !ALLOW_ANONYMOUS) {
  console.error(
    "VALIDATOR_TOKEN ist nicht gesetzt. Der Validierungs-Dienst startet nicht ohne Authentifizierung.\n" +
      "Für einen bewusst offenen lokalen Lauf: VALIDATOR_ALLOW_ANONYMOUS=1 setzen.",
  );
  process.exit(78); // EX_CONFIG
}

/**
 * Alle Werkzeugpfade sind ueberschreibbar.
 *
 * Im Image gilt das Standard-Layout unter /opt/tools. Die Ueberschreibungen
 * gibt es, damit derselbe Dienst auf dem Entwicklungsrechner gegen `tools/bin/`
 * laufen kann — nur so laesst sich der Vertrag zwischen diesem Dienst und
 * `HttpContainerValidator` pruefen, solange kein Docker-Daemon da ist.
 */
const JAVA = process.env.JAVA_BIN ?? "java";
const KOSIT_JAR = process.env.KOSIT_JAR ?? join(TOOLS, "kosit", "validator.jar");
const KOSIT_CFG = process.env.KOSIT_CFG ?? join(TOOLS, "kosit", "config");
const VERAPDF_HOME = process.env.VERAPDF_HOME ?? join(TOOLS, "verapdf");
const VERAPDF_CLASSPATH = [join(VERAPDF_HOME, "etc"), join(VERAPDF_HOME, "bin", "*")].join(
  process.platform === "win32" ? ";" : ":",
);
const MUSTANG_JAR = process.env.MUSTANG_JAR ?? join(TOOLS, "mustang", "Mustang-CLI.jar");

const TIMEOUT_MS = 120_000;
/** Gegen Speicher-Erschoepfung durch uebergrosse Uploads. */
const MAX_BODY = 32 * 1024 * 1024;

/**
 * Wie viele Pruefungen gleichzeitig laufen duerfen (Review Spec 16, V2).
 *
 * Jede Pruefung startet eine JVM, die bis zu zwei Minuten laufen und ein
 * 32-MB-Dokument im Speicher halten darf. Ohne Obergrenze entscheidet die
 * Zahl gleichzeitiger Anfragen darueber, ob die Maschine noch Speicher hat —
 * und der Container stirbt genau dann, wenn am meisten los ist. Ein toter
 * Container blockiert per Entwurf jede Finalisierung (guidelines 009, kein
 * Bypass), deshalb ist ein ehrliches „gerade ausgelastet" die bessere Antwort
 * als ein OOM.
 *
 * Zwei ist die Vorgabe fuer die kleinste sinnvolle Maschine; wer groesser
 * faehrt, hebt sie ueber die Umgebung an.
 */
const MAX_CONCURRENT = Math.max(1, Number(process.env.VALIDATOR_MAX_CONCURRENT ?? 2));
let running = 0;

/**
 * Vergleich in konstanter Zeit (Review Spec 16, V1).
 *
 * Vorher stand hier `!==` auf dem Header — ein Zeichenkettenvergleich, der
 * beim ersten Unterschied abbricht und damit ueber die Antwortzeit verraet,
 * wie viele Zeichen gestimmt haben. Ueber ein Netz ist das schwer
 * auszunutzen, aber dieses Token ist die **einzige** Schutzschicht eines
 * oeffentlich erreichbaren Dienstes.
 *
 * Verglichen werden die SHA-256-Abdruecke, nicht die Werte selbst: So sind
 * beide Seiten immer gleich lang, und auch die Laenge des mitgeschickten
 * Headers verraet nichts.
 */
const EXPECTED_AUTH_DIGEST = TOKEN
  ? createHash("sha256").update(`Bearer ${TOKEN}`, "utf8").digest()
  : null;

function authorized(header) {
  if (!EXPECTED_AUTH_DIGEST) return true;
  if (typeof header !== "string") return false;

  const actual = createHash("sha256").update(header, "utf8").digest();
  return timingSafeEqual(actual, EXPECTED_AUTH_DIGEST);
}

const EXPECTED_SCENARIO = {
  xrechnung_cii: "EN16931 XRechnung (CII)",
  zugferd_en16931: "EN16931 (CII)",
};

/**
 * Das erwartete Szenario zu einem Profil — oder nichts (Review Spec 16, V3).
 *
 * `EXPECTED_SCENARIO[profile]` mit einer fremden Zeichenkette trifft auch
 * `__proto__` oder `constructor` und liefert dann ein Objekt statt `undefined`.
 * Das war fail-closed (der Beleg galt als ungueltig), aber die Meldung wurde
 * unsinnig: „erwartet war [object Object]".
 */
function expectedScenarioFor(profile) {
  return typeof profile === "string" && Object.hasOwn(EXPECTED_SCENARIO, profile)
    ? EXPECTED_SCENARIO[profile]
    : undefined;
}

function kositErrors(report) {
  const errors = [];
  const re = /<rep:message[^>]*level="error"[^>]*>([\s\S]*?)<\/rep:message>/g;
  for (let m = re.exec(report); m !== null; m = re.exec(report)) {
    const text = m[1].replace(/<[^>]*>/g, "").trim();
    if (text) errors.push(text);
  }
  return errors;
}

async function validateXml(xml, profile) {
  const dir = await mkdtemp(join(tmpdir(), "kosit-"));
  try {
    const input = join(dir, "document.xml");
    const reports = join(dir, "reports");
    await writeFile(input, xml, "utf-8");

    // Exit-Code != 0 heisst auch "Dokument ungueltig" — massgeblich ist, ob ein
    // Bericht entstanden ist.
    await run(
      JAVA,
      ["-jar", KOSIT_JAR, "-s", join(KOSIT_CFG, "scenarios.xml"), "-r", KOSIT_CFG, "-o", reports, input],
      { timeout: TIMEOUT_MS, maxBuffer: MAX_BODY },
    ).catch(() => undefined);

    const reportPath = join(reports, "document-report.xml");
    if (!existsSync(reportPath)) {
      return { status: 503, body: { error: "KoSIT hat keinen Bericht erzeugt." } };
    }

    const report = await readFile(reportPath, "utf-8");
    const valid = /valid="([a-z]+)"/.exec(report)?.[1] === "true";
    const scenario = /<s:name>([^<]*)<\/s:name>/.exec(report)?.[1];

    const expected = expectedScenarioFor(profile);
    if (valid && expected && scenario && scenario !== expected) {
      return {
        status: 200,
        body: {
          valid: false,
          report,
          scenario,
          errors: [`Geprüft wurde das Szenario „${scenario}", erwartet war „${expected}".`],
        },
      };
    }

    return { status: 200, body: { valid, report, scenario, errors: kositErrors(report) } };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function validatePdf(bytes) {
  const dir = await mkdtemp(join(tmpdir(), "verapdf-"));
  try {
    const input = join(dir, "document.pdf");
    await writeFile(input, bytes);

    let stdout;
    try {
      const result = await run(
        JAVA,
        [
          "-classpath", VERAPDF_CLASSPATH,
          "-Dfile.encoding=UTF8",
          "-XX:+IgnoreUnrecognizedVMOptions",
          `-Dapp.home=${VERAPDF_HOME}`,
          "--add-exports=java.base/sun.security.pkcs=ALL-UNNAMED",
          "org.verapdf.apps.GreenfieldCliWrapper",
          "-f", "3b", "--format", "text", input,
        ],
        { timeout: TIMEOUT_MS, maxBuffer: MAX_BODY },
      );
      stdout = result.stdout;
    } catch (error) {
      if (typeof error?.stdout !== "string" || error.stdout.trim() === "") {
        // Der Grund gehoert ins Container-Log, nicht in die Antwort (Review
        // Spec 16, V4): Node-Fehlertexte tragen Programmpfade und die
        // vollstaendige Kommandozeile, und die Antwort geht weiter in die
        // Logs der Anwendung. Dokumentinhalte stehen hier nicht — der Body
        // wird nirgends protokolliert.
        console.error("veraPDF lieferte keinen Bericht:", error?.message ?? error);
        return { status: 503, body: { error: "veraPDF lieferte keinen Bericht." } };
      }
      stdout = error.stdout;
    }

    const report = stdout.trim();
    const valid = /^PASS\b/m.test(report);
    return {
      status: 200,
      body: {
        valid,
        report,
        errors: valid ? [] : report.split("\n").map((l) => l.trim()).filter((l) => l && !l.startsWith("PASS")),
      },
    };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/** Ergaenzende ZUGFeRD-Gesamtpruefung (Profil + Einbettung im Zusammenhang). */
async function validateZugferd(bytes) {
  const dir = await mkdtemp(join(tmpdir(), "mustang-"));
  try {
    const input = join(dir, "document.pdf");
    await writeFile(input, bytes);

    let stdout = "";
    try {
      const result = await run(
        JAVA,
        ["-jar", MUSTANG_JAR, "--action", "validate", "--source", input],
        { timeout: TIMEOUT_MS, maxBuffer: MAX_BODY },
      );
      stdout = result.stdout;
    } catch (error) {
      stdout = typeof error?.stdout === "string" ? error.stdout : String(error?.message ?? error);
    }

    // Mustang meldet das Gesamturteil als <summary status="valid"|"invalid">.
    const valid = /status="valid"/.test(stdout);
    return { status: 200, body: { valid, report: stdout, errors: valid ? [] : [stdout.slice(0, 2000)] } };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error("Anfrage zu gross"));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function send(res, status, body, extraHeaders = {}) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { "content-type": "application/json; charset=utf-8", ...extraHeaders });
  res.end(payload);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);

  // Token-Pruefung vor allem anderen — ausser fuer /health, damit
  // Orchestrierer den Dienst ohne Secret beobachten koennen.
  if (url.pathname !== "/health" && !authorized(req.headers.authorization)) {
    send(res, 401, { error: "Nicht autorisiert." });
    return;
  }

  try {
    if (req.method === "GET" && url.pathname === "/health") {
      // KoSIT und veraPDF sind das Gate — fehlt eines, ist der Dienst nicht
      // einsatzbereit. Mustang prueft ergaenzend (`/validate/zugferd`) und
      // wird vom Finalisierungs-Flow nicht gebraucht; sein Fehlen macht den
      // Dienst also nicht unbrauchbar, wird aber gemeldet.
      const missing = [
        [KOSIT_JAR, "KoSIT"],
        [join(KOSIT_CFG, "scenarios.xml"), "KoSIT-Konfiguration"],
        [join(VERAPDF_HOME, "bin"), "veraPDF"],
      ].filter(([p]) => !existsSync(p)).map(([, label]) => label);

      const degraded = existsSync(MUSTANG_JAR) ? [] : ["Mustang"];

      send(res, missing.length === 0 ? 200 : 503, {
        ok: missing.length === 0,
        missing,
        degraded,
      });
      return;
    }

    if (req.method === "POST" && url.pathname.startsWith("/validate/")) {
      // Die Grenze greift **vor** dem Lesen des Bodys: Wer abgewiesen wird,
      // soll nicht erst 32 MB durch den Speicher schicken (Review Spec 16, V2).
      if (running >= MAX_CONCURRENT) {
        send(
          res,
          503,
          { error: "Der Prüfdienst ist ausgelastet. Bitte erneut versuchen." },
          { "retry-after": "5" },
        );
        return;
      }

      running += 1;
      try {
        if (url.pathname === "/validate/xml") {
          const body = await readBody(req);
          const { status, body: payload } = await validateXml(
            body.toString("utf-8"),
            url.searchParams.get("profile") ?? "",
          );
          send(res, status, payload);
          return;
        }

        if (url.pathname === "/validate/pdf") {
          const { status, body: payload } = await validatePdf(await readBody(req));
          send(res, status, payload);
          return;
        }

        if (url.pathname === "/validate/zugferd") {
          const { status, body: payload } = await validateZugferd(await readBody(req));
          send(res, status, payload);
          return;
        }
      } finally {
        running -= 1;
      }
    }

    send(res, 404, { error: "Unbekannter Endpunkt." });
  } catch (error) {
    // Keine Dokumentinhalte in die Antwort und nicht ins Log — der Body ist
    // eine fremde Rechnung (rules/security.md). Seit dem Review zu Spec 16
    // (V4) bleibt auch der Node-Fehlertext drinnen: Er nennt Pfade und
    // Kommandozeilen, und die Antwort wandert weiter in die Logs der
    // Anwendung. Fuer die Fehlersuche steht er im Container-Log.
    console.error("Prüfung fehlgeschlagen:", error?.message ?? error);
    send(res, 500, { error: "Prüfung fehlgeschlagen." });
  }
});

server.listen(PORT, () => {
  console.log(
    `Validierungs-Dienst auf Port ${PORT}${
      TOKEN ? " (Token aktiv)" : " (OHNE TOKEN — ausdrücklich erlaubt über VALIDATOR_ALLOW_ANONYMOUS)"
    }`,
  );
});
