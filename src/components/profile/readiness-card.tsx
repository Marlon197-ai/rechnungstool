import { getProfileReadiness, type ReadinessInput } from "@/lib/profile/readiness";

/**
 * Zeigt, ob das Profil fuer eine EN-16931-/XRechnung-Rechnung reicht.
 * Reine Anzeige des gespeicherten Stands — die Bewertung selbst kommt aus
 * getProfileReadiness(), damit 05/07 spaeter dieselbe Aussage treffen.
 *
 * Status als farbiger Punkt + Label (rules/design-system.md), nie als gefuellter
 * Pill. "Bereit" traegt das Messing des Final-Akzents; unvollstaendig bleibt
 * neutral — ein unfertiges Profil ist kein Fehler, nur noch nicht fertig.
 *
 * Gemessen wird am **strengeren** der beiden Ausgabepfade, also an der
 * E-Rechnung (Spec 13): Diese Seite gehoert keinem Beleg und kann den Pfad
 * nicht kennen. Damit die Liste trotzdem nicht mehr fordert, als eine reine
 * PDF-Rechnung braucht, tragen die drei CIUS-Kontaktangaben einen Zusatz.
 */
export function ReadinessCard({ profile }: { profile: ReadinessInput }) {
  const { ready, missing } = getProfileReadiness(profile);

  return (
    <section
      aria-labelledby="readiness-heading"
      className="border-border bg-surface-1 ring-elevated rounded-xl border p-5"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1">
        <div className="flex items-center gap-2">
          <span
            aria-hidden
            className={`size-1.5 rounded-full ${
              ready ? "bg-final" : "bg-muted-foreground"
            }`}
          />
          <h2 id="readiness-heading" className="text-sm font-medium">
            {ready ? "Rechnungsbereit" : "Profil unvollständig"}
          </h2>
        </div>

        <p className="text-muted-foreground text-xs">
          Bezieht sich auf den gespeicherten Stand.
        </p>
      </div>

      <p className="text-muted-foreground mt-1.5 text-sm">
        {ready
          ? "Alle Verkäuferangaben, die eine E-Rechnung verlangt, sind hinterlegt."
          : `${missing.length === 1 ? "Eine Angabe fehlt" : `${missing.length} Angaben fehlen`}, bevor eine Rechnung finalisiert werden kann. Speichern geht trotzdem.`}
      </p>

      {missing.length > 0 && (
        <ul className="mt-4 flex flex-col gap-2">
          {missing.map((field) => (
            <li
              key={field.key}
              className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 text-sm"
            >
              <span
                aria-hidden
                className="bg-muted-foreground/60 relative top-[-2px] size-1 rounded-full"
              />
              <span>{field.label}</span>
              <span className="text-muted-foreground text-xs">
                {field.rule}
              </span>
              {field.scope === "erechnung" && (
                <span className="text-muted-foreground text-xs">
                  · nur für E-Rechnungen
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
