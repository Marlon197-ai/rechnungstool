/**
 * Ladezustand der Rechnungsliste (Spec 09, AK „Ladezustand").
 *
 * Das Geruest steht sofort — Kopfzeile, Kennzahlen, Toolbar und Zeilenraster
 * an denselben Stellen wie im geladenen Zustand. Ein Spinner in der Mitte
 * wuerde das Layout beim Eintreffen der Daten springen lassen; hier wandert nur
 * der Inhalt in bereits stehende Flaechen.
 *
 * **Warum die Route-Gruppe `(liste)`:** Ein `loading.tsx` umschliesst die
 * eigene `page.tsx` *und alles darunter* mit einer Suspense-Boundary. Laege
 * diese Datei eine Ebene hoeher unter `rechnungen/`, bekaeme auch
 * `rechnungen/[id]` das Listen-Skelett zu sehen — und, schwerer wiegend, die
 * Detailseite wuerde gestreamt: Der HTTP-Kopf ist dann schon raus, wenn
 * `notFound()` greift, und eine fremde Rechnung antwortete mit **200** statt
 * 404. Genau das ist im Verifikationslauf aufgefallen. Die Gruppe aendert die
 * URL nicht und zieht die Boundary auf die Liste zusammen.
 */
export default function Loading() {
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <div className="bg-surface-2 h-6 w-40 animate-pulse rounded" />
        <div className="bg-surface-2 h-4 w-80 animate-pulse rounded" />
      </div>

      <div className="border-border bg-surface-1 ring-elevated flex items-center gap-8 rounded-xl border px-4 py-3">
        <div className="flex flex-col gap-1.5">
          <div className="bg-surface-2 h-3 w-20 animate-pulse rounded" />
          <div className="bg-surface-2 h-5 w-12 animate-pulse rounded" />
        </div>
        <div className="flex flex-col gap-1.5">
          <div className="bg-surface-2 h-3 w-24 animate-pulse rounded" />
          <div className="bg-surface-2 h-5 w-28 animate-pulse rounded" />
        </div>
      </div>

      <div className="border-border bg-surface-1 ring-elevated flex flex-wrap items-center gap-3 rounded-xl border px-3 py-2.5">
        <div className="bg-surface-2 h-8 flex-1 animate-pulse rounded-lg" />
        <div className="bg-surface-2 h-7 w-64 animate-pulse rounded-md" />
        <div className="bg-surface-2 h-7 w-56 animate-pulse rounded-md" />
      </div>

      <div className="border-border bg-surface-1 ring-elevated overflow-hidden rounded-xl border">
        <div className="border-border bg-surface-2 h-9 border-b" />
        <ul className="divide-border divide-y">
          {Array.from({ length: 6 }, (_, index) => (
            <li key={index} className="flex items-center gap-4 px-4 py-3">
              <div className="bg-surface-2 size-4 animate-pulse rounded" />
              <div className="bg-surface-2 h-3 w-20 animate-pulse rounded" />
              <div className="bg-surface-2 h-3 w-28 animate-pulse rounded" />
              <div className="bg-surface-2 h-3 flex-1 animate-pulse rounded" />
              <div className="bg-surface-2 h-3 w-20 animate-pulse rounded" />
              <div className="bg-surface-2 h-3 w-24 animate-pulse rounded" />
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
