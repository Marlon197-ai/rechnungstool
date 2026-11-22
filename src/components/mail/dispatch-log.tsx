import { Check, Mail } from "lucide-react";

import type { DispatchEntry } from "@/lib/mail/queries";
import type { MailKind } from "@/lib/mail/template";
import { ConfirmSentButton } from "@/components/mail/confirm-sent-button";

/**
 * Versandprotokoll am Beleg (Spec 24, guidelines 036 P. 5). Server Component.
 * Zeigt Ereignis, Zeit und Weg — nie Empfaenger oder Betreff, die stehen
 * nicht im Protokoll.
 */

const WAY: Record<string, string> = { eml: "Entwurfsdatei", mailto: "Mailprogramm" };
const FORMAT: Record<string, string> = { zugferd: "ZUGFeRD-PDF", xrechnung: "XRechnung", pdf: "PDF" };

function formatTimestamp(iso: string): string {
  return new Intl.DateTimeFormat("de-DE", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "Europe/Berlin",
  }).format(new Date(iso));
}

export function DispatchLog({
  kind,
  documentId,
  entries,
  canConfirm = true,
}: {
  kind: MailKind;
  documentId: string;
  entries: DispatchEntry[];
  /** Stornierte Originale zeigen ihr Protokoll, nehmen aber nichts mehr auf. */
  canConfirm?: boolean;
}) {
  const confirmed = entries.some((entry) => entry.event === "sent_confirmed");

  return (
    <section className="border-border bg-surface-1 ring-elevated rounded-xl border p-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 className="text-sm font-medium">Versand</h2>
        {confirmed || !canConfirm ? null : <ConfirmSentButton kind={kind} documentId={documentId} />}
      </div>

      {entries.length === 0 ? (
        <p className="text-muted-foreground mt-3 text-sm">
          Noch kein Mail-Entwurf erzeugt. „Per E-Mail senden“ bereitet die Mail vor.
        </p>
      ) : (
        <ul className="mt-3 flex flex-col gap-2">
          {entries.map((entry) => (
            <li key={entry.id} className="flex items-start gap-2.5 text-sm">
              {entry.event === "sent_confirmed" ? (
                <Check className="text-primary mt-0.5 size-4 shrink-0" aria-hidden />
              ) : (
                <Mail className="text-muted-foreground mt-0.5 size-4 shrink-0" aria-hidden />
              )}
              <span>
                {entry.event === "sent_confirmed"
                  ? "Als versendet markiert"
                  : `Entwurf erzeugt · ${WAY[entry.way ?? ""] ?? "—"}${entry.format ? ` · ${FORMAT[entry.format] ?? entry.format}` : ""}`}
                <span className="text-muted-foreground block text-xs tabular-nums">
                  {formatTimestamp(entry.created_at)}
                </span>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
