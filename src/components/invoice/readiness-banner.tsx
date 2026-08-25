import Link from "next/link";
import { TriangleAlert } from "lucide-react";

import type { ProfileReadiness } from "@/lib/profile/readiness";

/**
 * Readiness-Gate (Spec 05, AK).
 *
 * Bewusst **weich**: Der Entwurf bleibt speicherbar, auch wenn die
 * Verkaeufer-Stammdaten unvollstaendig sind. Die harte Sperre gehoert an das
 * Finalisieren (Spec 07) — das ist der Punkt ohne Rueckweg, und erst dort
 * kostet ein unvollstaendiger Verkaeufer wirklich etwas. Wer mitten in der
 * Arbeit ist, soll nicht erst in die Stammdaten geschickt werden.
 *
 * Die Liste kommt aus `getProfileReadiness` — derselben Funktion, die Spec 07
 * fuer die Sperre benutzt. Anzeige und Sperre koennen deshalb nicht
 * auseinanderlaufen.
 *
 * Seit Spec 13 haengt die Liste am **Ausgabepfad** der Rechnung: Im Pfad
 * `pdf_only` entfallen die CIUS-Kontaktangaben. Das Formular ruft die Funktion
 * deshalb selbst und mit dem aktuell gewaehlten Pfad; diese Komponente
 * bekommt nur noch das Ergebnis.
 */
export function ReadinessBanner({ readiness }: { readiness: ProfileReadiness }) {
  if (readiness.ready) return null;

  return (
    <div className="border-final/30 bg-final/10 rounded-lg border px-4 py-3">
      <div className="flex items-start gap-2.5">
        <TriangleAlert className="text-final mt-0.5 size-4 shrink-0" aria-hidden />

        <div className="flex flex-col gap-2 text-sm">
          <p className="font-medium">
            Die Verkäufer-Stammdaten sind noch nicht vollständig
          </p>

          <p className="text-muted-foreground">
            Der Entwurf lässt sich trotzdem speichern. Zum Finalisieren fehlen
            noch{" "}
            {readiness.missing.length === 1
              ? "eine Angabe"
              : `${readiness.missing.length} Angaben`}
            :
          </p>

          <ul className="text-muted-foreground flex flex-wrap gap-x-1.5 gap-y-1">
            {readiness.missing.map((field, index) => (
              <li key={field.key}>
                <span className="text-foreground">{field.label}</span>
                {index < readiness.missing.length - 1 ? "," : ""}
              </li>
            ))}
          </ul>

          <Link
            href="/stammdaten"
            className="text-primary hover:text-primary/80 focus-visible:ring-ring w-fit rounded-sm underline-offset-4 transition-colors duration-100 hover:underline focus-visible:ring-2 focus-visible:outline-none"
          >
            Stammdaten vervollständigen
          </Link>
        </div>
      </div>
    </div>
  );
}
