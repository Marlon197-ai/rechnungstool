import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

import type { InvoiceProfile } from "@/lib/invoice/generate/profiles";
import {
  EXPECTED_SCENARIO,
  ValidatorUnavailableError,
  type ValidationResult,
  type Validator,
} from "@/lib/validation/types";

const run = promisify(execFile);

/**
 * Prueft ueber die lokal installierten Werkzeuge (`tools/bin/`).
 *
 * Derselbe Werkzeugsatz und dieselben Aufrufe wie in `tools/validate.sh`, mit
 * dem Spec 06 verifiziert wurde — nur aus Node heraus statt aus der Shell.
 * Dadurch prueft der Finalisierungs-Flow nachweislich mit demselben Massstab,
 * gegen den die Fixtures gruen sind.
 */

const BIN = resolve(process.env.VALIDATOR_LOCAL_DIR ?? "tools/bin");

/**
 * Bevorzugt das mitgelieferte JDK, faellt sonst auf `java` vom PATH zurueck.
 *
 * Auf dem Entwicklungsrechner liegt ein portables Temurin 21 unter `tools/bin`
 * (auf diesem Rechner ist das System-Java eine 8er und damit unbrauchbar). In
 * CI und im Container stellt dagegen die Umgebung das JDK — dort gibt es kein
 * `tools/bin/jdk-…`, aber ein passendes `java`.
 */
const BUNDLED_JAVA = join(
  BIN,
  "jdk-21.0.11+10",
  "bin",
  process.platform === "win32" ? "java.exe" : "java",
);
const JAVA = existsSync(BUNDLED_JAVA) ? BUNDLED_JAVA : (process.env.JAVA_BIN ?? "java");
const KOSIT_JAR = join(BIN, "kosit", "validator-1.6.2-standalone.jar");
const KOSIT_CFG = join(BIN, "kosit", "config");
const VERAPDF_HOME = join(BIN, "verapdf");

/**
 * veraPDF wird ueber die JVM-Klasse aufgerufen, nicht ueber `verapdf.bat`.
 *
 * Zwei Gruende, beide praktisch: Das Startskript ist eine `.bat` und braeuchte
 * eine Shell (mit den entsprechenden Quoting-Problemen bei Pfaden mit
 * Leerzeichen — der Projektpfad hat eins). Und es startet `java` vom PATH; hier
 * ist das ein Java 8, mit dem veraPDF nicht laeuft. Der Klassenpfad ist derselbe,
 * den die `.bat` zusammenbaut.
 */
const VERAPDF_CLASSPATH = [join(VERAPDF_HOME, "etc"), join(VERAPDF_HOME, "bin", "*")].join(
  process.platform === "win32" ? ";" : ":",
);
const VERAPDF_MAIN = "org.verapdf.apps.GreenfieldCliWrapper";

/** Ein haengender Validator darf den Request nicht ewig blockieren. */
const TIMEOUT_MS = 120_000;

function firstMatch(haystack: string, pattern: RegExp): string | undefined {
  return pattern.exec(haystack)?.[1];
}

/**
 * Fehlermeldungen aus dem KoSIT-Report.
 *
 * Der Report fuehrt Schematron-Verstoesse als `<rep:message level="error">`.
 * Warnungen bleiben aussen vor: Sie machen ein Dokument nicht ungueltig, und
 * eine Fehlerliste, die Warnungen mitzaehlt, waere im UI irrefuehrend.
 */
function kositErrors(report: string): string[] {
  const errors: string[] = [];
  const re = /<rep:message[^>]*level="error"[^>]*>([\s\S]*?)<\/rep:message>/g;

  for (let m = re.exec(report); m !== null; m = re.exec(report)) {
    const text = m[1].replace(/<[^>]*>/g, "").trim();
    if (text) errors.push(text);
  }
  return errors;
}

export class LocalProcessValidator implements Validator {
  readonly kind = "local" as const;

  async health(): Promise<{ ok: boolean; detail: string }> {
    // `java` vom PATH laesst sich nicht ueber `existsSync` pruefen — dass es
    // laeuft, zeigt sich beim ersten Aufruf. Geprueft wird hier deshalb nur,
    // was als Datei vorliegen muss.
    const missing = [
      ...(JAVA === BUNDLED_JAVA ? [[JAVA, "JRE"] as const] : []),
      [KOSIT_JAR, "KoSIT-Validator"] as const,
      [join(KOSIT_CFG, "scenarios.xml"), "KoSIT-Konfiguration"] as const,
      [join(VERAPDF_HOME, "bin"), "veraPDF"] as const,
    ].filter(([path]) => !existsSync(path));

    if (missing.length > 0) {
      return {
        ok: false,
        detail: `Nicht gefunden: ${missing
          .map(([path, label]) => `${label} (${path})`)
          .join(", ")}. tools/setup-validators.sh ausführen.`,
      };
    }
    return { ok: true, detail: `Lokale Prüfwerkzeuge unter ${BIN}` };
  }

  async validateXml(xml: string, profile: InvoiceProfile): Promise<ValidationResult> {
    const { ok, detail } = await this.health();
    if (!ok) throw new ValidatorUnavailableError(detail);

    return this.runKosit(xml, EXPECTED_SCENARIO[profile]);
  }

  /**
   * Eingangsbeleg (Spec 18): KoSIT waehlt das Szenario selbst, es gibt kein
   * erwartetes. Geprueft wird nur, ob die KoSIT-Werkzeuge da sind — veraPDF
   * braucht dieser Weg nicht, und ein fehlendes veraPDF darf die Pruefung
   * eingehender XML nicht als „nicht verfuegbar" melden.
   */
  async validateIncomingXml(xml: string): Promise<ValidationResult> {
    const missing = [KOSIT_JAR, join(KOSIT_CFG, "scenarios.xml")].filter((path) => !existsSync(path));
    if (missing.length > 0) {
      throw new ValidatorUnavailableError(
        `Nicht gefunden: ${missing.join(", ")}. tools/setup-validators.sh ausführen.`,
      );
    }

    return this.runKosit(xml, undefined);
  }

  private async runKosit(xml: string, expected: string | undefined): Promise<ValidationResult> {
    const dir = await mkdtemp(join(tmpdir(), "kosit-"));

    try {
      // Fester Dateiname: KoSIT leitet den Reportnamen daraus ab.
      const input = join(dir, "document.xml");
      const reports = join(dir, "reports");
      await writeFile(input, xml, "utf-8");

      // stdin bewusst auf "ignore": Der Validator ruft
      // FileInputStream.available() auf stdin auf, um Pipe-Betrieb zu erkennen.
      // Ein offener, aber leerer Kanal wuerde als zusaetzliches (leeres)
      // Dokument verarbeitet — siehe tools/validate.sh.
      //
      // Ein Exit-Code != 0 heisst hier **nicht** "Werkzeug kaputt": KoSIT
      // signalisiert damit auch ein ungueltiges Dokument. Ob geprueft werden
      // konnte, entscheidet allein, ob ein Bericht entstanden ist.
      await run(
        JAVA,
        ["-jar", KOSIT_JAR, "-s", join(KOSIT_CFG, "scenarios.xml"), "-r", KOSIT_CFG, "-o", reports, input],
        { timeout: TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024, stdio: ["ignore", "pipe", "pipe"] } as never,
      ).catch(() => undefined);

      const reportPath = join(reports, "document-report.xml");
      if (!existsSync(reportPath)) {
        throw new ValidatorUnavailableError(
          "KoSIT-Validator hat keinen Bericht erzeugt — das Dokument wurde nicht geprüft.",
        );
      }

      const report = await readFile(reportPath, "utf-8");

      const valid = firstMatch(report, /valid="([a-z]+)"/) === "true";
      const scenario = firstMatch(report, /<s:name>([^<]*)<\/s:name>/);
      const errors = kositErrors(report);

      // Ein gueltiges Dokument, das im falschen Szenario geprueft wurde, ist
      // nicht das, was der Aufrufer wollte: dann haette z. B. eine XRechnung
      // nur die EN-16931-Regeln gesehen, nicht die BR-DE-*.
      if (valid && expected && scenario && scenario !== expected) {
        return {
          valid: false,
          engine: "kosit",
          report,
          scenario,
          errors: [
            `Geprüft wurde das Szenario „${scenario}", erwartet war „${expected}". ` +
              `Das Dokument wurde damit nicht gegen die Regeln des gewählten Profils geprüft.`,
          ],
        };
      }

      return { valid, engine: "kosit", report, errors, scenario };
    } catch (error: unknown) {
      if (error instanceof ValidatorUnavailableError) throw error;
      throw new ValidatorUnavailableError(
        `KoSIT-Validator nicht ausführbar: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  async validatePdfA(pdf: Uint8Array): Promise<ValidationResult> {
    const { ok, detail } = await this.health();
    if (!ok) throw new ValidatorUnavailableError(detail);

    const dir = await mkdtemp(join(tmpdir(), "verapdf-"));

    try {
      const input = join(dir, "document.pdf");
      await writeFile(input, pdf);

      // veraPDF meldet Verstoesse ueber den Exit-Code (!= 0 = nicht konform).
      // `execFile` wirft dann — der Bericht steht trotzdem auf stdout und ist
      // genau das, was hier gebraucht wird. Wie bei KoSIT gilt: ein Exit-Code
      // ist kein Werkzeugfehler, solange eine Ausgabe entstanden ist.
      let stdout: string;
      try {
        const result = await run(
          JAVA,
          [
            "-classpath",
            VERAPDF_CLASSPATH,
            "-Dfile.encoding=UTF8",
            "-XX:+IgnoreUnrecognizedVMOptions",
            `-Dapp.home=${VERAPDF_HOME}`,
            "--add-exports=java.base/sun.security.pkcs=ALL-UNNAMED",
            VERAPDF_MAIN,
            "-f",
            "3b",
            "--format",
            "text",
            input,
          ],
          { timeout: TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 },
        );
        stdout = result.stdout;
      } catch (error: unknown) {
        const withOutput = error as { stdout?: string };
        if (typeof withOutput.stdout !== "string" || withOutput.stdout.trim() === "") {
          throw new ValidatorUnavailableError(
            `veraPDF lieferte keinen Bericht: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        stdout = withOutput.stdout;
      }

      const report = stdout.trim();
      const valid = /^PASS\b/m.test(report);

      return {
        valid,
        engine: "verapdf",
        report,
        errors: valid
          ? []
          : report
              .split("\n")
              .map((line) => line.trim())
              .filter((line) => line !== "" && !line.startsWith("PASS")),
      };
    } catch (error: unknown) {
      if (error instanceof ValidatorUnavailableError) throw error;
      throw new ValidatorUnavailableError(
        `veraPDF nicht ausführbar: ${error instanceof Error ? error.message : String(error)}`,
      );
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }
}
