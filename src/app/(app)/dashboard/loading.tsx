/**
 * Ladezustand des Dashboards (Spec 12, AK „Ladezustand").
 *
 * Das Geruest steht an denselben Stellen wie der Inhalt: Kopfzeile mit
 * Primaeraktion, Toolbar, drei Kacheln, Mini-Chart, acht Zeilen. Ein Spinner
 * mittig wuerde die Seite beim Eintreffen der Daten springen lassen.
 */
export default function Loading() {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-start justify-between gap-3">
        <div className="flex flex-col gap-1">
          <div className="bg-surface-2 h-6 w-36 animate-pulse rounded" />
          <div className="bg-surface-2 h-4 w-72 max-w-full animate-pulse rounded" />
        </div>
        <div className="bg-surface-2 h-8 w-32 animate-pulse rounded-lg" />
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

      <div className="border-border bg-surface-1 ring-elevated flex flex-col gap-2 rounded-xl border px-4 py-3">
        <div className="flex items-center justify-between">
          <div className="bg-surface-2 h-4 w-32 animate-pulse rounded" />
          <div className="bg-surface-2 h-3 w-28 animate-pulse rounded" />
        </div>
        <div className="bg-surface-2 h-32 animate-pulse rounded-lg" />
      </div>

      <div className="flex flex-col gap-2">
        <div className="bg-surface-2 h-4 w-36 animate-pulse rounded" />
        <div className="border-border bg-surface-1 ring-elevated divide-border divide-y rounded-xl border">
          {Array.from({ length: 8 }, (_, index) => (
            <div key={index} className="flex items-center gap-4 px-4 py-3">
              <div className="bg-surface-2 h-3 w-20 animate-pulse rounded" />
              <div className="bg-surface-2 h-3 w-24 animate-pulse rounded" />
              <div className="bg-surface-2 h-3 flex-1 animate-pulse rounded" />
              <div className="bg-surface-2 h-3 w-20 animate-pulse rounded" />
              <div className="bg-surface-2 h-3 w-24 animate-pulse rounded" />
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
