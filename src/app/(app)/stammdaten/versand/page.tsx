import Link from "next/link";
import { ArrowLeft } from "lucide-react";

import { PageHeader } from "@/components/page-header";
import { MailSettingsForm } from "@/components/mail/mail-settings-form";
import { getMailSettings } from "@/lib/mail/queries";
import { requireActiveOrg } from "@/lib/tenant/active-org";

export const dynamic = "force-dynamic";

/** Mail-Vorlagen und Versandweg (Spec 24, guidelines 036). */
export default async function VersandEinstellungenPage() {
  const activeOrg = await requireActiveOrg();
  if (!activeOrg) return null;

  const settings = await getMailSettings(activeOrg.id);

  return (
    <div className="flex flex-col gap-6">
      <Link
        href="/stammdaten"
        className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1.5 self-start text-sm transition-colors duration-100 focus-visible:outline-ring focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        <ArrowLeft className="size-4" aria-hidden />
        Stammdaten
      </Link>

      <PageHeader
        title="Versand per E-Mail"
        description="Betreff und Text für Mail-Entwürfe zu Rechnungen und Angeboten. Die App verschickt nichts selbst — sie bereitet die Mail für dein Mailprogramm vor."
      />

      <section className="border-border bg-surface-1 ring-elevated rounded-xl border p-5">
        <MailSettingsForm
          initial={{
            invoiceSubject: settings?.invoice_subject ?? "",
            invoiceBody: settings?.invoice_body ?? "",
            quoteSubject: settings?.quote_subject ?? "",
            quoteBody: settings?.quote_body ?? "",
            defaultWay: settings?.default_way === "eml" ? "eml" : "mailto",
          }}
        />
      </section>
    </div>
  );
}
