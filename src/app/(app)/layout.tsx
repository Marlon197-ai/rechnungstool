import { redirect } from "next/navigation";
import { Receipt } from "lucide-react";
import { getSessionUser } from "@/lib/auth/session";
import { getPendingDeletion } from "@/lib/account/deletion";
import { resolveActiveOrg } from "@/lib/tenant/active-org";
import { NavLinks } from "@/components/shell/nav-links";
import { UserMenu } from "@/components/shell/user-menu";
import { ThemeToggle } from "@/components/theme-toggle";

// App-Shell fuer alle eingeloggten Bereiche. Server Component: loest User und
// aktiven Mandanten auf, bevor irgendetwas rendert.
export default async function AppLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  const user = await getSessionUser();

  // Zweite Schicht neben dem Proxy. Sie ersetzt die Pruefung in den Seiten
  // nicht: Next.js rendert Layout und Seite nebenlaeufig, ein `redirect()`
  // hier haelt die Datenabfrage der Seite also nicht auf.
  if (!user) redirect("/login");

  // Mandant und Loeschantrag haengen nicht voneinander ab — nebeneinander
  // statt nacheinander, jede Abfrage ist ein Roundtrip zur Datenbank.
  const [resolution, pendingDeletion] = await Promise.all([
    resolveActiveOrg(),
    getPendingDeletion(),
  ]);
  const activeOrg = resolution.state === "ok" ? resolution.org : null;

  // Nur der wirklich mitgliedslose Fall bekommt den Fallback. Eine
  // gescheiterte Abfrage gehoert an die Fehlergrenze (`error.tsx`) und muss
  // dafuer bis zur Seite durchkommen — hinter „Kein Mandant zugeordnet"
  // versteckt saehe ein Betriebsfehler wie ein gueltiger Zustand aus.
  const showNoOrgFallback = resolution.state === "no-org";

  // Waehrend der Karenz fuehrt jeder Navigationspunkt auf die Statusseite
  // zurueck (Sperre in `proxy.ts`, Spec 14). Eine Navigation, die nur noch
  // abprallt, ist keine — sie verschwindet, statt Klicks ins Leere anzubieten.
  const locked = pendingDeletion !== null;

  return (
    <div className="flex min-h-screen">
      <aside className="bg-sidebar border-sidebar-border hidden w-60 shrink-0 flex-col gap-4 border-r py-4 md:flex">
        <div className="flex items-center gap-2 px-5">
          <span className="bg-primary/12 text-primary flex size-7 items-center justify-center rounded-md">
            <Receipt className="size-4" aria-hidden />
          </span>
          <span className="text-sm font-semibold tracking-tight">
            E-Rechnung
          </span>
        </div>

        {!locked ? <NavLinks /> : null}
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="border-border bg-background/80 sticky top-0 z-10 flex h-14 items-center justify-between gap-4 border-b px-5 backdrop-blur">
          <div className="flex min-w-0 flex-col">
            <span className="text-muted-foreground text-[0.6875rem] leading-none">
              Mandant
            </span>
            <span className="truncate text-sm font-medium">
              {activeOrg?.name ?? "Keine Organisation"}
            </span>
          </div>

          <div className="flex items-center gap-1">
            <ThemeToggle />
            <UserMenu email={user.email ?? ""} />
          </div>
        </header>

        {!locked ? (
          <div className="border-border border-b md:hidden">
            <NavLinks orientation="horizontal" />
          </div>
        ) : null}

        <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col gap-6 px-5 py-8">
          {!showNoOrgFallback ? (
            children
          ) : (
            // Grenzfall: eingeloggt, aber ohne Membership. Der Signup-Trigger
            // aus Spec 02 verhindert das normalerweise — mit dem Soft-Delete
            // aus Spec 14 wird der Fall aber erreichbar, sobald eine
            // Organisation `deleted_at` traegt.
            <div className="border-border bg-surface-1 rounded-xl border px-6 py-16 text-center">
              <h1 className="text-base font-medium">
                Kein Mandant zugeordnet
              </h1>
              <p className="text-muted-foreground mx-auto mt-1 max-w-md text-sm">
                Dieses Konto gehört zu keiner Organisation. Melde dich ab und
                erneut an — oder wende dich an den Betreiber, falls das
                bestehen bleibt.
              </p>
            </div>
          )}
        </main>
      </div>
    </div>
  );
}
