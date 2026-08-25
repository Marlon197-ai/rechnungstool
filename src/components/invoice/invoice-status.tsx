import { cn } from "@/lib/utils";
import type { Tables } from "@/lib/supabase/types";

/**
 * Rechnungsstatus als Punkt + Label (`rules/design-system.md`).
 *
 * Vier Zustaende, und der vierte ist der Grund, warum es diese Komponente gibt:
 * Seit Spec 08 kann eine Zeile `finalized` sein und trotzdem keine Rechnung —
 * ein Storno-Beleg (`document_type = 384`) traegt dieselbe Nummer-Semantik, ist
 * aber ein Gegenbeleg. Der Status ergibt sich damit aus **zwei** Spalten, nicht
 * aus `status` allein. Genau deshalb steht die Ableitung an einer Stelle und
 * nicht in jeder Ansicht neu.
 *
 *   ● Entwurf         neutral
 *   ● Final           Messing
 *   ● Storniert       entsaettigt, Betrag durchgestrichen
 *   ● Stornorechnung  Messing mit Ring, Betrag negativ
 *
 * Kein Gruen — Gruen hiesse „bezahlt", und Zahlungen sind out of scope.
 */

export type InvoiceStatusKind = "draft" | "finalized" | "cancelled" | "storno";

export type InvoiceStatusInfo = {
  kind: InvoiceStatusKind;
  label: string;
  /** Wird der Betrag durchgestrichen dargestellt? */
  struck: boolean;
};

type StatusRelevant = Pick<Tables<"invoices">, "status" | "document_type">;

export function invoiceStatusInfo(invoice: StatusRelevant): InvoiceStatusInfo {
  if (invoice.document_type === 384) {
    return { kind: "storno", label: "Stornorechnung", struck: false };
  }
  if (invoice.status === "cancelled") {
    return { kind: "cancelled", label: "Storniert", struck: true };
  }
  if (invoice.status === "finalized") {
    return { kind: "finalized", label: "Final", struck: false };
  }
  return { kind: "draft", label: "Entwurf", struck: false };
}

const DOT: Record<InvoiceStatusKind, string> = {
  draft: "bg-muted-foreground",
  finalized: "bg-final",
  cancelled: "bg-muted-foreground opacity-60",
  // Der Ring unterscheidet den Gegenbeleg vom regulaeren Final, ohne eine
  // zweite Farbe einzufuehren — beide sind festgeschrieben, nur einer hebt auf.
  storno: "bg-final ring-final/30 ring-2",
};

/**
 * Nur der Punkt, ohne Label.
 *
 * Die Filter-Chips der Liste (Spec 09) tragen denselben Punkt wie die Zeilen
 * darunter — sonst muesste der Nutzer zwei Farbsprachen lernen. Deshalb liegt
 * die Farbzuordnung hier und nicht zweimal.
 */
export function StatusDot({
  kind,
  className,
}: {
  kind: InvoiceStatusKind;
  className?: string;
}) {
  return (
    <span className={cn("size-1.5 shrink-0 rounded-full", DOT[kind], className)} aria-hidden />
  );
}

export function InvoiceStatus({
  invoice,
  className,
}: {
  invoice: StatusRelevant;
  className?: string;
}) {
  const info = invoiceStatusInfo(invoice);

  return (
    <span className={cn("inline-flex items-center gap-2 text-xs", className)}>
      <StatusDot kind={info.kind} />
      <span className="text-muted-foreground">{info.label}</span>
    </span>
  );
}
