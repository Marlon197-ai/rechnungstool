import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/session";
import { getPendingDeletion } from "@/lib/account/deletion";
import { DELETION_STATUS_PATH, GRACE_DAYS } from "@/lib/account/grace";
import { PageHeader } from "@/components/page-header";
import { DeleteAccountDialog } from "@/components/account/delete-account-dialog";

/**
 * Kontoeinstellungen (Spec 14).
 *
 * Getrennt von den Stammdaten: Dort steht der Verkaeufer, hier der Zugang.
 * Was hier geloescht wird, ist das Konto — die Rechnungen sind Belege und
 * gehoeren nicht dem Konto, sondern der Aufbewahrungspflicht.
 */
export default async function KontoPage() {
  const user = await getSessionUser();
  if (!user) redirect("/login");

  // Der Proxy leitet waehrend der Karenz ohnehin um; die Pruefung bleibt als
  // zweite Schicht stehen. Layout und Seite rendern nebenlaeufig — auf eine
  // einzelne Sperre zu vertrauen, waere hier die falsche Sparsamkeit.
  const pending = await getPendingDeletion();
  if (pending) redirect(DELETION_STATUS_PATH);

  return (
    <>
      <PageHeader
        title="Kontoeinstellungen"
        description="Zugang und Löschung dieses Kontos."
      />

      <section className="border-border bg-surface-1 flex flex-col gap-1 rounded-xl border p-5">
        <h2 className="text-sm font-medium">Anmeldung</h2>
        <p className="text-muted-foreground text-sm">
          Angemeldet als <span className="text-foreground">{user.email}</span>
        </p>
      </section>

      <section className="border-destructive/30 bg-surface-1 flex flex-col gap-3 rounded-xl border p-5">
        <div className="flex flex-col gap-1">
          <h2 className="text-sm font-medium">Konto löschen</h2>
          <p className="text-muted-foreground max-w-2xl text-sm">
            Der Antrag sperrt das Konto sofort und wird nach {GRACE_DAYS} Tagen
            ausgeführt. Bis dahin ist er jederzeit widerrufbar. Finalisierte und
            stornierte Rechnungen bleiben aus gesetzlicher Aufbewahrungspflicht
            10 Jahre gespeichert — alles andere wird gelöscht.
          </p>
        </div>

        <DeleteAccountDialog graceDays={GRACE_DAYS} />
      </section>
    </>
  );
}
