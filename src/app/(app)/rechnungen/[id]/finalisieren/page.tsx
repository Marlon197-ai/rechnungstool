import Link from "next/link";
import { notFound, redirect } from "next/navigation";

import { requireActiveOrg } from "@/lib/tenant/active-org";
import { getDraft } from "@/lib/invoice/queries";
import { formatDate, formatEuro } from "@/lib/invoice/format";
import {
  loadContext,
  runPreflight,
  ValidatorUnavailableError,
  type GateProblem,
  type ValidationSummary,
} from "@/lib/invoice/finalize";
import { checkRateLimit, PREFLIGHT_LIMIT } from "@/lib/rate-limit";
import { getSessionUser } from "@/lib/auth/session";
import { PageHeader } from "@/components/page-header";
import { FinalizePanel } from "@/components/invoice/finalize-panel";
import { Button } from "@/components/ui/button";

/**
 * Der Vorschau-Schritt vor dem Point of no Return (Spec 07).
 *
 * Eine eigene Route, kein Abschnitt unter dem Formular: Das Finalisieren ist
 * ein anderer Modus als das Bearbeiten, und der Beleg bekommt hier die Buehne,
 * die `references/design-analysis.md` §4 dafuer vorsieht — helles Blatt auf
 * dunkler Arbeitsflaeche. Wer hier ist, redigiert nicht mehr, sondern prueft.
 *
 * Der **Preflight laeuft hier auf dem Server**, nicht als Effect im Browser.
 * Er startet Java-Prozesse und dauert Sekunden; als Client-Effect waere er ein
 * zweiter Rundlauf nach dem Rendern, und der Ladezustand muesste von Hand
 * gebaut werden. So uebernimmt ihn `loading.tsx`, und die Seite ist bereits
 * mit dem Pruefergebnis da.
 */
export const dynamic = "force-dynamic";

export default async function FinalisierenPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;

  const activeOrg = await requireActiveOrg();
  if (!activeOrg) return null;

  const draft = await getDraft(id, activeOrg.id);
  if (!draft) notFound();

  // Eine bereits festgeschriebene Rechnung hat hier nichts mehr zu suchen.
  if (draft.invoice.status !== "draft") redirect(`/rechnungen/${id}`);

  let problems: GateProblem[] = [];
  let validations: ValidationSummary[] = [];
  let ready = false;
  let documentAvailable = false;

  // Der Preflight laeuft bei jedem Aufruf dieser Seite und startet dabei drei
  // JVM-Prozesse. Ein Nachladen in Schleife waere sonst ein Lastwerkzeug
  // (`rules/security.md`, „Betrieb"). Die Seite antwortet dann mit einem
  // Hinweis statt mit einer Pruefung — der Entwurf bleibt unberuehrt.
  const user = await getSessionUser();
  const limit = checkRateLimit(`preflight:${user?.id ?? "anonym"}`, PREFLIGHT_LIMIT);

  if (!limit.allowed) {
    problems = [
      {
        source: "invoice",
        message: `Zu viele Prüfungen in kurzer Folge. Bitte in ${limit.retryAfterSeconds} Sekunden erneut versuchen.`,
      },
    ];
  } else {
    try {
      const result = await runPreflight(await loadContext(id));
      ready = result.ok;
      documentAvailable = result.documentAvailable;
      validations = result.validations;
      if (!result.ok) problems = result.problems;
    } catch (error: unknown) {
      // Nicht geprueft ist nicht dasselbe wie ungueltig — aber die Folge ist
      // dieselbe: Es wird nicht finalisiert (rules/invoicing.md, kein Bypass).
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
        title="Prüfen und finalisieren"
        description={`Entwurf vom ${formatDate(draft.invoice.issue_date)} · ${formatEuro(String(draft.invoice.total_gross))} · Die Nummer wird erst beim Festschreiben vergeben.`}
        action={
          <Button asChild variant="outline">
            <Link href={`/rechnungen/${id}`}>Zurück zum Entwurf</Link>
          </Button>
        }
      />

      <FinalizePanel
        invoiceId={id}
        outputMode={draft.invoice.output_mode}
        ready={ready}
        documentAvailable={documentAvailable}
        initialProblems={problems}
        initialValidations={validations}
      />
    </div>
  );
}
