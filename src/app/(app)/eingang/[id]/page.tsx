import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, Download, ScanSearch } from "lucide-react";

import { PageHeader } from "@/components/page-header";
import { FindingsList } from "@/components/incoming/findings-list";
import { IncomingStatus } from "@/components/incoming/incoming-status";
import { RevalidateForm } from "@/components/incoming/revalidate-form";
import { DecisionPanel } from "@/components/incoming/decision-panel";
import { PoMatchSection } from "@/components/incoming/po-match-section";
import { AccountsSection } from "@/components/datev/accounts-section";
import { getMatchView } from "@/lib/incoming/po-queries";
import { formatDate, formatDateTime, formatEuro } from "@/lib/invoice/format";
import { DOCUMENT_TYPE_LABEL, REJECTION_REASON_LABEL, SOURCE_LABEL } from "@/lib/incoming/labels";
import { getIncomingInvoice, type IncomingDetail } from "@/lib/incoming/queries";
import { requireActiveOrg } from "@/lib/tenant/active-org";

/**
 * Detailansicht eines Eingangsbelegs (Spec 18) — nur lesend: Kopfdaten,
 * Positionen, Befunde und die Quelldatei (als Download, nie inline).
 *
 * Alle Betraege sind die **gelieferten**. Ob sie stimmen, sagt die
 * Rechenprobe (Spec 20) als Befund — nicht diese Seite durch Nachrechnen.
 */
export const dynamic = "force-dynamic";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function euro(value: number | null): string {
  return value === null ? "—" : formatEuro(String(value));
}

function plain(value: number | null): string {
  return value === null ? "—" : String(value).replace(".", ",");
}

export default async function EingangDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) notFound();

  const activeOrg = await requireActiveOrg();
  if (!activeOrg) return null;

  const invoice = await getIncomingInvoice(id, activeOrg.id);
  if (!invoice) notFound();

  // Review Spec 17 (S1): Aussteller, wie er auf dem Beleg steht. Nur Belege
  // von vor dem Snapshot zeigen den (pflegbaren) Stammsatz — und sagen das.
  const issuer = invoice.supplier_name
    ? {
        name: invoice.supplier_name,
        addressLine1: invoice.supplier_address_line1,
        postalCode: invoice.supplier_postal_code,
        city: invoice.supplier_city,
        vatId: invoice.supplier_vat_id,
        taxNumber: invoice.supplier_tax_number,
        iban: invoice.supplier_iban,
        fromMaster: false,
      }
    : invoice.supplier
      ? {
          name: invoice.supplier.name,
          addressLine1: invoice.supplier.address_line1,
          postalCode: invoice.supplier.postal_code,
          city: invoice.supplier.city,
          vatId: invoice.supplier.vat_id,
          taxNumber: invoice.supplier.tax_number,
          iban: invoice.supplier.iban,
          fromMaster: true,
        }
      : null;
  const canRevalidate = ["extracted", "checked", "needs_review"].includes(invoice.status);
  const decidable = invoice.status === "checked" || invoice.status === "needs_review";
  const blockers = approvalBlockers(invoice);
  const matchView = await getMatchView(invoice.id, activeOrg.id, invoice.supplier_key, invoice.purchase_order_id);
  const servicePeriod =
    invoice.service_period_start && invoice.service_period_end
      ? `${formatDate(invoice.service_period_start)} – ${formatDate(invoice.service_period_end)}`
      : null;

  return (
    <div className="flex flex-col gap-6">
      <Link
        href="/eingang"
        className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1.5 self-start text-sm transition-colors duration-100 focus-visible:outline-ring focus-visible:outline-2 focus-visible:outline-offset-2"
      >
        <ArrowLeft className="size-4" aria-hidden />
        Eingang
      </Link>

      <PageHeader
        title={`${DOCUMENT_TYPE_LABEL[invoice.document_type] ?? "Beleg"} ${invoice.external_number ?? ""}`.trim()}
        description={issuer?.name ?? "Unbekannter Lieferant"}
        action={
          <div className="flex flex-wrap gap-2">
            {/* Spec 19: Nur ein geschaetzter Beleg ist korrigierbar — bei XML
                ist die Datei das Original. */}
            {invoice.source === "pdf_llm" && (
              <Link
                href={`/eingang/${invoice.id}/pruefen`}
                className={
                  invoice.reviewed_at
                    ? "border-border hover:border-border-hover bg-surface-1 inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm transition-colors duration-100 focus-visible:outline-ring focus-visible:outline-2 focus-visible:outline-offset-2"
                    : "bg-primary text-primary-foreground hover:bg-primary/90 inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-sm font-medium transition-colors duration-100 focus-visible:outline-ring focus-visible:outline-2 focus-visible:outline-offset-2"
                }
              >
                <ScanSearch className="size-4" aria-hidden />
                {invoice.reviewed_at ? "Daten prüfen" : "Daten prüfen und bestätigen"}
              </Link>
            )}
            <a
              href={`/api/incoming/invoices/${invoice.id}/source`}
              className="border-border hover:border-border-hover bg-surface-1 inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-sm transition-colors duration-100 focus-visible:outline-ring focus-visible:outline-2 focus-visible:outline-offset-2"
            >
              <Download className="size-4" aria-hidden />
              Quelldatei
            </a>
          </div>
        }
      />

      <section className="border-border bg-surface-1 ring-elevated grid gap-x-8 gap-y-3 rounded-xl border p-5 text-sm sm:grid-cols-2 lg:grid-cols-3">
        <Field label="Status"><IncomingStatus status={invoice.status} /></Field>
        <Field label="Format">{SOURCE_LABEL[invoice.source] ?? invoice.source}</Field>
        <Field label="Eingegangen">{formatDateTime(invoice.received_at)}</Field>
        <Field label="Rechnungsdatum">{invoice.issue_date ? formatDate(invoice.issue_date) : "—"}</Field>
        <Field label="Leistung">
          {invoice.service_date ? formatDate(invoice.service_date) : servicePeriod ?? "—"}
        </Field>
        <Field label="Bestellnummer">{invoice.purchase_order_reference ?? "—"}</Field>
        <Field label="Käuferreferenz">{invoice.buyer_reference ?? "—"}</Field>
        <Field label="Lieferant">
          {issuer ? (
            <span className="flex flex-col">
              <span>{issuer.name}</span>
              <span className="text-muted-foreground">
                {[issuer.addressLine1, [issuer.postalCode, issuer.city].filter(Boolean).join(" ")]
                  .filter(Boolean)
                  .join(", ") || "—"}
              </span>
              {issuer.fromMaster && (
                <span className="text-muted-foreground text-xs">
                  aus dem Lieferanten-Stammsatz — der Beleg ist älter als die Belegangaben
                </span>
              )}
            </span>
          ) : (
            "—"
          )}
        </Field>
        <Field label="USt-IdNr. / Steuernummer">
          {[issuer?.vatId, issuer?.taxNumber].filter(Boolean).join(" · ") || "—"}
        </Field>
        <Field label="Bankverbindung">{issuer?.iban ?? "—"}</Field>
        <Field label="Empfänger">{invoice.buyer_name ?? "—"}</Field>
        {invoice.source === "pdf_llm" ? (
          <Field label="Erfassung">
            {/* Review Spec 25, M1: aus dem Review-Nachweis, nicht aus
                `validated_at` — die Pruefstufe laeuft fuer Ordner-Belege auch
                ohne Review. */}
            {invoice.reviewed_at
              ? `im Review bestätigt ${formatDateTime(invoice.reviewed_at)}`
              : invoice.status === "approved" || invoice.status === "exported"
                ? "vom Modell gelesen — freigegeben ohne Review-Nachweis"
                : "vom Modell gelesen — Bestätigung im Review steht aus"}
          </Field>
        ) : (
          <Field label="KoSIT-Prüfung">
            {invoice.validated_at ? formatDateTime(invoice.validated_at) : "steht aus"}
          </Field>
        )}
      </section>

      <section className="flex flex-col gap-2" aria-labelledby="lines-heading">
        <h2 id="lines-heading" className="text-sm font-medium">
          Positionen
        </h2>
        {invoice.lines.length === 0 ? (
          <p className="text-muted-foreground text-sm">Der Beleg enthält keine Positionen.</p>
        ) : (
          <div className="border-border bg-surface-1 ring-elevated overflow-x-auto rounded-xl border">
            <table className="w-full min-w-[44rem] text-sm">
              <thead className="text-muted-foreground border-border border-b text-left">
                <tr>
                  <th className="px-4 py-2.5 font-medium">#</th>
                  <th className="px-4 py-2.5 font-medium">Beschreibung</th>
                  <th className="px-4 py-2.5 text-right font-medium">Menge</th>
                  <th className="px-4 py-2.5 text-right font-medium">Einzelpreis</th>
                  <th className="px-4 py-2.5 text-right font-medium">USt</th>
                  <th className="px-4 py-2.5 text-right font-medium">Netto (geliefert)</th>
                </tr>
              </thead>
              <tbody>
                {invoice.lines.map((line) => (
                  <tr key={line.id} className="border-border/60 border-b last:border-0">
                    <td className="text-muted-foreground px-4 py-2.5 tabular-nums">{line.position}</td>
                    <td className="px-4 py-2.5">{line.description}</td>
                    <td className="px-4 py-2.5 text-right tabular-nums">
                      {plain(line.quantity)} {line.unit_code ?? ""}
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums">
                      {euro(line.unit_price)}
                      {line.price_base_quantity !== null && line.price_base_quantity !== 1 ? ` / ${plain(line.price_base_quantity)}` : ""}
                    </td>
                    <td className="text-muted-foreground px-4 py-2.5 text-right tabular-nums">
                      {line.tax_rate === null ? line.tax_category ?? "—" : `${plain(line.tax_rate)} % ${line.tax_category ?? ""}`}
                    </td>
                    <td className="px-4 py-2.5 text-right tabular-nums">{euro(line.line_net)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section className="border-border bg-surface-1 ring-elevated ml-auto grid w-full max-w-sm grid-cols-[1fr_auto] gap-x-6 gap-y-1.5 rounded-xl border p-5 text-sm">
        <span className="text-muted-foreground">Summe Positionen</span>
        <span className="text-right tabular-nums">{euro(invoice.document_line_total)}</span>
        <span className="text-muted-foreground">Netto</span>
        <span className="text-right tabular-nums">{euro(invoice.document_tax_basis_total)}</span>
        <span className="text-muted-foreground">Umsatzsteuer</span>
        <span className="text-right tabular-nums">{euro(invoice.document_tax_total)}</span>
        <span className="font-medium">Brutto</span>
        <span className="text-right font-medium tabular-nums">{euro(invoice.document_grand_total)}</span>
        <span className="text-muted-foreground">Zahlbetrag</span>
        <span className="text-right tabular-nums">{euro(invoice.document_due_payable)}</span>
        <span className="text-muted-foreground col-span-2 pt-1 text-xs">Wie im Beleg ausgewiesen, nicht nachgerechnet.</span>
      </section>

      <PoMatchSection invoice={invoice} view={matchView} editable={canRevalidate} />

      <AccountsSection invoiceId={invoice.id} organizationId={activeOrg.id} />

      <section className="border-border bg-surface-1 ring-elevated flex flex-col gap-4 rounded-xl border p-5" aria-labelledby="findings-heading">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <h2 id="findings-heading" className="text-sm font-medium">
            Befunde
          </h2>
          {canRevalidate && <RevalidateForm invoiceId={invoice.id} />}
        </div>
        <FindingsList findings={invoice.findings} acknowledgeable={decidable} />
      </section>

      {decidable && (
        <section className="border-border bg-surface-1 ring-elevated rounded-xl border p-5" aria-label="Entscheidung">
          <DecisionPanel invoiceId={invoice.id} blockers={blockers} />
        </section>
      )}

      {invoice.status === "extracted" && (
        <p className="text-muted-foreground text-sm">
          Die Prüfung steht noch aus. Erst nach der Prüfung lässt sich der Beleg freigeben oder ablehnen.
        </p>
      )}

      {invoice.status === "rejected" && invoice.rejection_reason && (
        <section className="border-border bg-surface-1 ring-elevated flex flex-col gap-1 rounded-xl border p-5 text-sm">
          <h2 className="font-medium">Abgelehnt</h2>
          <p>{REJECTION_REASON_LABEL[invoice.rejection_reason]}</p>
          {invoice.rejection_note ? <p className="text-muted-foreground whitespace-pre-line">{invoice.rejection_note}</p> : null}
          {invoice.rejected_at ? (
            <p className="text-muted-foreground text-xs">am {formatDateTime(invoice.rejected_at)}</p>
          ) : null}
        </section>
      )}
    </div>
  );
}

/**
 * Was eine Freigabe heute verhindert — dieselben Bedingungen wie der DB-Guard
 * (`guard_incoming_invoice`, Spec 20). Nur Anzeige: Entscheiden tut der Guard.
 */
function approvalBlockers(invoice: IncomingDetail): string[] {
  const blockers: string[] = [];
  const errors = invoice.findings.filter((finding) => finding.severity === "error").length;
  const openWarnings = invoice.findings.filter(
    (finding) => finding.severity === "warning" && !finding.acknowledged_at,
  ).length;

  // Review Spec 25, M1: dieselbe Bedingung wie `guard_incoming_review_proof`.
  if (invoice.source === "pdf_llm" && !invoice.reviewed_at) {
    blockers.push("Die vom Modell gelesenen Daten sind noch nicht im Review bestätigt — „Daten prüfen und bestätigen“.");
  }
  if (invoice.checks_stale) blockers.push("Der Beleg wurde nach der letzten Prüfung geändert — Prüfung erneut ausführen.");
  if (invoice.duplicate_of_id) blockers.push("Der Beleg ist als Duplikat erkannt.");
  // Review Spec 20 (G1): dieselbe Bedingung wie `guard_incoming_approval_validated`.
  if (
    invoice.source !== "pdf_llm" &&
    (!invoice.validated_at || invoice.findings.some((finding) => finding.code === "validator_unavailable"))
  ) {
    blockers.push("Die Formatprüfung (KoSIT) ist noch nicht gelaufen — Prüfung erneut ausführen.");
  }
  if (errors > 0) blockers.push(`${errors} offene${errors === 1 ? "r" : ""} Fehlerbefund${errors === 1 ? "" : "e"}.`);
  if (openWarnings > 0) {
    blockers.push(`${openWarnings} Warnung${openWarnings === 1 ? "" : "en"} noch nicht quittiert.`);
  }
  return blockers;
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-muted-foreground text-xs">{label}</span>
      <span>{children}</span>
    </div>
  );
}
