import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { requireActiveOrg } from "@/lib/tenant/active-org";
import { getDraft } from "@/lib/invoice/queries";
import { formatDate, formatEuro } from "@/lib/invoice/format";
import {
  loadContext,
  ValidatorUnavailableError,
  type GateProblem,
  type ValidationSummary,
} from "@/lib/invoice/finalize";
import { stornoGuard, stornoPreflight } from "@/lib/invoice/storno-flow";
import { parseStornoReason } from "@/lib/invoice/storno";
import { checkRateLimit, PREFLIGHT_LIMIT } from "@/lib/rate-limit";
import { getSessionUser } from "@/lib/auth/session";
import { PageHeader } from "@/components/page-header";
import { StornoPanel } from "@/components/invoice/storno-panel";
import { Button } from "@/components/ui/button";

/**
 * Der Vorschau-Schritt vor dem Storno (Spec 08).
 *
 * Wie `/finalisieren` eine eigene Route mit **server-seitigem Preflight**: Der
 * Gegenbeleg wird hier erzeugt und normativ geprueft, bevor die Seite steht.
 * Der Nutzer sieht damit das Dokument, das entstehen wird — nicht eine
 * Beschreibung davon.
 *
 * Der Grund (BT-22) kommt als Suchparameter herein, weil er Teil des Belegs
 * ist: Aendert er sich, muss der Beleg neu erzeugt und neu geprueft werden. Ein
 * reiner Client-Zustand wuerde eine Vorschau zeigen, die zum Ergebnis nicht
 * passt.
 */
export const dynamic = "force-dynamic";

export default async function StornierenPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ grund?: string }>;
}) {
  const { id } = await params;
  const { grund } = await searchParams;
  const parsedReason = parseStornoReason(grund);
  const reason = parsedReason.ok ? parsedReason.reason : null;

  const activeOrg = await requireActiveOrg();
  if (!activeOrg) return null;

  const draft = await getDraft(id, activeOrg.id);
  if (!draft) notFound();

  // Ein Entwurf, ein Storno-Beleg oder eine bereits stornierte Rechnung hat
  // hier nichts zu suchen — die Detailansicht sagt jeweils, warum.
  if (!stornoGuard(draft.invoice).ok) redirect(`/rechnungen/${id}`);

  let problems: GateProblem[] = [];
  let validations: ValidationSummary[] = [];
  let ready = false;
  let documentAvailable = false;

  // Der Preflight laeuft bei jedem Aufruf dieser Seite und startet dabei drei
  // JVM-Prozesse — und der Grund steht als Suchparameter in der URL, ein
  // Nachladen in Schleife braucht also nicht einmal dieselbe Adresse. Derselbe
  // Zaehler wie auf der Finalisieren-Seite: Beide pruefen dasselbe mit
  // demselben Werkzeug (Befund S6 aus Spec 07, hier nachgezogen).
  const user = await getSessionUser();
  const limit = checkRateLimit(`preflight:${user?.id ?? "anonym"}`, PREFLIGHT_LIMIT);

  // Die Begrenzung steht vor der Grundpruefung, nicht dahinter (Review
  // 27.08.2026, Befund R6): `checkRateLimit` hat sein Token in jedem Fall schon
  // gezogen. Stand die Grundpruefung davor, verdeckte ihre Meldung die des
  // Limits — der Zaehler lief, sagte es aber niemandem, und genau daran ist am
  // 27.08.2026 der E2E-Abschnitt 12 blind vorbeigelaufen.
  if (!limit.allowed) {
    problems = [
      {
        source: "invoice",
        message: `Zu viele Prüfungen in kurzer Folge. Bitte in ${limit.retryAfterSeconds} Sekunden erneut versuchen.`,
      },
    ];
  } else if (!parsedReason.ok) {
    problems = [{ source: "invoice", message: parsedReason.message }];
  } else {
    try {
      const result = await stornoPreflight(await loadContext(id), reason);
      ready = result.ok;
      documentAvailable = result.documentAvailable;
      validations = result.validations;
      if (!result.ok) problems = result.problems;
    } catch (error: unknown) {
      // Nicht geprueft ist nicht dasselbe wie ungueltig — die Folge ist dieselbe:
      // Es wird nicht storniert (rules/invoicing.md, kein Bypass).
      problems = [
        {
          source: "format",
          message:
            error instanceof ValidatorUnavailableError
              ? `Die normative Prüfung konnte nicht durchgeführt werden: ${error.message}`
              : "Die Prüfung ist unerwartet fehlgeschlagen.",
        },
      ];
    }
  }

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        title="Rechnung stornieren"
        description={`${draft.invoice.number} vom ${formatDate(draft.invoice.issue_date)} · ${formatEuro(String(draft.invoice.total_gross))} · Der Gegenbeleg bekommt eine eigene Nummer.`}
        action={
          <Button asChild variant="outline">
            <Link href={`/rechnungen/${id}`}>Zurück zur Rechnung</Link>
          </Button>
        }
      />

      <StornoPanel
        invoiceId={id}
        invoiceNumber={draft.invoice.number ?? ""}
        ready={ready}
        documentAvailable={documentAvailable}
        initialReason={reason ?? ""}
        initialProblems={problems}
        initialValidations={validations}
      />
    </div>
  );
}
