/**
 * Ladezustand waehrend des Storno-Preflights (Spec 08, AK „Ladezustand").
 *
 * Der Gegenbeleg wird hier in beiden Formaten erzeugt und von KoSIT und
 * veraPDF geprueft — dieselbe Wartezeit wie beim Finalisieren, aus demselben
 * Grund.
 */
export default function Loading() {
  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-col gap-1">
        <div className="bg-surface-2 h-6 w-56 animate-pulse rounded" />
        <div className="bg-surface-2 h-4 w-96 animate-pulse rounded" />
      </div>

      <div className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="bg-sheet shadow-sheet mx-auto h-[42rem] w-full rounded-lg" />

        <aside className="flex flex-col gap-4">
          <section className="border-border bg-surface-1 ring-elevated rounded-xl border p-4">
            <div className="bg-surface-2 h-4 w-32 animate-pulse rounded" />
            <div className="bg-surface-2 mt-2 h-16 w-full animate-pulse rounded-lg" />
          </section>

          <section className="border-border bg-surface-1 ring-elevated rounded-xl border p-4">
            <h2 className="text-sm font-medium">Normative Prüfung</h2>
            <p className="text-muted-foreground mt-1 text-xs">
              Der Gegenbeleg wird erzeugt und gegen KoSIT und veraPDF geprüft. Das dauert
              einen Moment.
            </p>
            <ul className="mt-3 flex flex-col gap-2">
              {["XRechnung (KoSIT)", "ZUGFeRD-XML (KoSIT)", "ZUGFeRD-PDF (veraPDF, PDF/A-3b)"].map(
                (label) => (
                  <li key={label} className="text-muted-foreground flex items-center gap-2 text-xs">
                    <span className="bg-muted-foreground/40 size-1.5 animate-pulse rounded-full" />
                    {label}
                  </li>
                ),
              )}
            </ul>
          </section>
        </aside>
      </div>
    </div>
  );
}
