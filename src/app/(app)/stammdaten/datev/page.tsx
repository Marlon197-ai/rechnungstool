import Link from "next/link";
import { ArrowLeft } from "lucide-react";

import { PageHeader } from "@/components/page-header";
import { DatevSettingsForm } from "@/components/datev/datev-settings-form";
import { getDatevSettings } from "@/lib/incoming/datev/queries";
import { createClient } from "@/lib/supabase/server";
import { requireActiveOrg } from "@/lib/tenant/active-org";

/** DATEV-Einstellungen (Spec 22): Grundlage jedes Exportlaufs. */
export const dynamic = "force-dynamic";

export default async function DatevSettingsPage() {
  const activeOrg = await requireActiveOrg();
  if (!activeOrg) return null;

  const settings = await getDatevSettings(await createClient(), activeOrg.id);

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
        title="DATEV-Einstellungen"
        description="Berater- und Mandantennummer, Wirtschaftsjahr, Sachkontenlänge und Kontenrahmen. Ohne vollständige Einstellungen ist der DATEV-Export gesperrt."
      />

      <section className="border-border bg-surface-1 ring-elevated rounded-xl border p-5">
        <DatevSettingsForm settings={settings} />
      </section>
    </div>
  );
}
