import Link from "next/link";
import { Building2 } from "lucide-react";
import { createClient } from "@/lib/supabase/server";
import { requireActiveOrg } from "@/lib/tenant/active-org";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { ProfileForm } from "@/components/profile/profile-form";
import { ReadinessCard } from "@/components/profile/readiness-card";

// Server Component: laedt die Profilzeile des aktiven Mandanten. Der Select
// ist zusaetzlich zur RLS explizit auf die aufgeloeste organization_id
// gefiltert (Defense in Depth) — die Zeile eines fremden Mandanten kaeme hier
// gar nicht erst an.
export default async function StammdatenPage() {
  const activeOrg = await requireActiveOrg();

  // Die Shell rendert children nur mit aktivem Mandanten; der Fall bleibt als
  // Absicherung, falls die Seite je ausserhalb davon gerendert wird.
  if (!activeOrg) {
    return (
      <>
        <PageHeader title="Stammdaten" />
        <EmptyState
          icon={Building2}
          title="Kein Mandant aktiv"
          description="Ohne aktiven Mandanten gibt es keine Stammdaten zu bearbeiten. Bitte neu anmelden."
          action={null}
        />
      </>
    );
  }

  const supabase = await createClient();

  const { data: profile } = await supabase
    .from("profiles")
    .select("*")
    .eq("organization_id", activeOrg.id)
    .maybeSingle();

  if (!profile) {
    return (
      <>
        <PageHeader
          title="Stammdaten"
          description="Verkäuferangaben dieses Mandanten — Grundlage jeder Rechnung."
        />
        <EmptyState
          icon={Building2}
          title="Kein Profil gefunden"
          description="Zu diesem Mandanten existiert keine Stammdaten-Zeile. Das sollte beim Anlegen des Kontos automatisch passiert sein — bitte die Seite neu laden oder neu anmelden."
          action={null}
        />
      </>
    );
  }

  return (
    <>
      <PageHeader
        title="Stammdaten"
        description="Verkäuferangaben dieses Mandanten — Grundlage jeder Rechnung."
        action={
          <div className="flex flex-wrap items-center gap-2">
            <Link href="/stammdaten/versand" className="border-border hover:border-border-hover bg-surface-1 inline-flex items-center rounded-lg border px-3 py-1.5 text-sm transition-colors duration-100 focus-visible:outline-ring focus-visible:outline-2 focus-visible:outline-offset-2">
              Versand per E-Mail
            </Link>
            <Link href="/stammdaten/datev" className="border-border hover:border-border-hover bg-surface-1 inline-flex items-center rounded-lg border px-3 py-1.5 text-sm transition-colors duration-100 focus-visible:outline-ring focus-visible:outline-2 focus-visible:outline-offset-2">
              DATEV-Einstellungen
            </Link>
          </div>
        }
      />

      <ReadinessCard profile={profile} />

      <ProfileForm profile={profile} />
    </>
  );
}
