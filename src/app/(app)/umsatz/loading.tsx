/**
 * Ladezustand der Umsatz-Ansicht (Spec 12, AK „Ladezustand").
 *
 * Dieselbe Idee wie in der Rechnungsliste: Das Geruest steht sofort an den
 * Stellen, an denen gleich der Inhalt steht. Besonders das Chart braucht das —
 * es hat eine feste Hoehe, und ohne Platzhalter klappte die halbe Seite nach
 * oben, sobald die Daten eintreffen.
 */
export default function Loading() {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <div className="bg-surface-2 h-6 w-32 animate-pulse rounded" />
        <div className="bg-surface-2 h-4 w-96 max-w-full animate-pulse rounded" />
      </div>

      <div className="border-border bg-surface-1 ring-elevated flex items-center gap-3 rounded-xl border px-3 py-2.5">
        <div className="bg-surface-2 h-7 w-64 animate-pulse rounded-md" />
        <div className="bg-surface-2 ml-auto h-4 w-44 animate-pulse rounded" />
      </div>

      <div className="grid gap-3 sm:grid-cols-3">
        {Array.from({ length: 3 }, (_, index) => (
          <div
            key={index}
            className="border-border bg-surface-1 ring-elevated flex flex-col gap-2 rounded-xl border px-4 py-3"
          >
            <div className="bg-surface-2 h-3 w-24 animate-pulse rounded" />
            <div className="bg-surface-2 h-7 w-32 animate-pulse rounded" />
            <div className="bg-surface-2 h-3 w-40 animate-pulse rounded" />
          </div>
        ))}
      </div>

      <div className="border-border bg-surface-1 ring-elevated flex flex-col gap-3 rounded-xl border px-4 py-4">
        <div className="flex items-center justify-between">
          <div className="bg-surface-2 h-4 w-28 animate-pulse rounded" />
          <div className="bg-surface-2 h-3 w-48 animate-pulse rounded" />
        </div>
        <div className="bg-surface-2 h-72 animate-pulse rounded-lg sm:h-80" />
      </div>
    </div>
  );
}
