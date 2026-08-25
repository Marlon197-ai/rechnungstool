import Link from "next/link";
import { redirect } from "next/navigation";
import { CheckCircle2, ShieldAlert } from "lucide-react";

import { getSessionUser } from "@/lib/auth/session";
import { getPendingDeletion } from "@/lib/account/deletion";
import { daysUntil } from "@/lib/account/grace";
import { formatDateTime } from "@/lib/invoice/format";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { CancelDeletionForm } from "@/components/account/cancel-deletion-form";

/**
 * Statusseite waehrend der Karenz (Spec 14).
 *
 * Die einzige Seite, die der Proxy waehrend eines offenen Antrags noch
 * durchlaesst. Sie hat zwei Zustaende: laufende Karenz (mit Restzeit und
 * Widerruf) und "kein Antrag offen" — letzteres ist der Zustand direkt nach
 * einem Widerruf, wenn jemand den Link noch offen hat.
 */
export default async function LoeschungPage() {
  const user = await getSessionUser();
  if (!user) redirect("/login");

  const pending = await getPendingDeletion();

  if (!pending) {
    return (
      <>
        <PageHeader title="Kontolöschung" />

        <section className="border-border bg-surface-1 flex flex-col items-start gap-3 rounded-xl border p-5">
          <span className="text-primary bg-primary/12 flex size-9 items-center justify-center rounded-lg">
            <CheckCircle2 className="size-5" aria-hidden />
          </span>

          <div className="flex flex-col gap-1">
            <h2 className="text-sm font-medium">Kein Löschantrag offen</h2>
            <p className="text-muted-foreground max-w-2xl text-sm">
              Für dieses Konto ist derzeit keine Löschung vorgemerkt. Der
              Zugang ist uneingeschränkt.
            </p>
          </div>

          <Button asChild variant="ghost">
            <Link href="/dashboard">Zum Dashboard</Link>
          </Button>
        </section>
      </>
    );
  }

  const restTage = daysUntil(pending.scheduledFor);

  return (
    <>
      <PageHeader
        title="Kontolöschung beantragt"
        description="Das Konto ist gesperrt, bis der Antrag ausgeführt oder widerrufen wird."
      />

      <section className="border-destructive/30 bg-surface-1 flex flex-col gap-4 rounded-xl border p-5">
        <div className="flex items-start gap-3">
          <span className="text-destructive bg-destructive/12 flex size-9 shrink-0 items-center justify-center rounded-lg">
            <ShieldAlert className="size-5" aria-hidden />
          </span>

          <div className="flex flex-col gap-1">
            <h2 className="text-sm font-medium">
              {restTage > 0
                ? `Noch ${restTage} ${restTage === 1 ? "Tag" : "Tage"} bis zur Ausführung`
                : "Die Frist ist abgelaufen — die Löschung wird beim nächsten Lauf ausgeführt"}
            </h2>
            <p className="text-muted-foreground text-sm">
              Beantragt am {formatDateTime(pending.requestedAt)} · Ausführung ab{" "}
              {formatDateTime(pending.scheduledFor)}
            </p>
          </div>
        </div>

        <dl className="grid gap-4 text-sm sm:grid-cols-2">
          <div className="flex flex-col gap-1">
            <dt className="font-medium">Wird gelöscht</dt>
            <dd className="text-muted-foreground">
              Firmen- und Kontaktdaten, Zugangsdaten, alle Entwürfe, alle
              Datei-Importe samt hochgeladener Quelldateien.
            </dd>
          </div>

          <div className="flex flex-col gap-1">
            <dt className="font-medium">Bleibt erhalten</dt>
            <dd className="text-muted-foreground">
              Jede finalisierte und stornierte Rechnung mit Beträgen,
              Empfängerdaten und Dateien — 10 Jahre, aus gesetzlicher
              Aufbewahrungspflicht. Danach ist sie über dieses Konto nicht mehr
              abrufbar.
            </dd>
          </div>
        </dl>

        <CancelDeletionForm requestId={pending.id} />
      </section>
    </>
  );
}
