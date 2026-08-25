import { TriangleAlert } from "lucide-react";

import type { MandatoryFieldProblem } from "@/lib/invoice/mandatory-fields";

/**
 * Die belegseitigen Pflichtangaben nach § 14 UStG im Formular (Spec 13, Task 8).
 *
 * Erscheint nur im Ausgabepfad `pdf_only`. Das ist keine Nachsicht gegenueber
 * der E-Rechnung, sondern Arbeitsteilung: Dort deckt KoSIT dieselben Luecken ab
 * und meldet sie im Preflight mit der genauen Regelnummer. Hier gibt es kein
 * KoSIT — ohne diesen Banner erfuehre der Nutzer von einer fehlenden
 * Empfaenger-PLZ erst beim Finalisieren.
 *
 * Gezeigt wird ausschliesslich, was **in diesem Formular** korrigierbar ist
 * (`source === "invoice"`). Die Verkaeuferseite gehoert dem `ReadinessBanner`
 * darueber — sonst staende dieselbe fehlende Steuernummer zweimal auf der
 * Seite, einmal mit und einmal ohne Weg zur Loesung.
 *
 * Wie der Readiness-Banner **weich**: Der Entwurf bleibt speicherbar. Die harte
 * Sperre ist das Gate (`checkMandatoryFields` in `finalize.ts`) — dieselbe
 * Funktion, dieselbe Liste, nur der spaetere Zeitpunkt.
 */
export function MandatoryFieldsBanner({
  problems,
}: {
  problems: MandatoryFieldProblem[];
}) {
  const own = problems.filter((problem) => problem.source === "invoice");
  if (own.length === 0) return null;

  return (
    <div className="border-final/30 bg-final/10 rounded-lg border px-4 py-3">
      <div className="flex items-start gap-2.5">
        <TriangleAlert className="text-final mt-0.5 size-4 shrink-0" aria-hidden />

        <div className="flex flex-col gap-2 text-sm">
          <p className="font-medium">
            Als sonstige Rechnung fehlen noch Pflichtangaben
          </p>

          <p className="text-muted-foreground">
            Ohne eingebettetes XML prüft kein Validator den Inhalt — beim
            Finalisieren tut es der Pflichtangaben-Check nach § 14 UStG. Er
            beanstandet derzeit{" "}
            {own.length === 1 ? "eine Angabe" : `${own.length} Angaben`}:
          </p>

          <ul className="flex flex-col gap-1">
            {own.map((problem) => (
              <li key={problem.field} className="flex flex-wrap items-baseline gap-x-2">
                <span>{problem.field}</span>
                <span className="text-muted-foreground text-xs">{problem.rule}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}
