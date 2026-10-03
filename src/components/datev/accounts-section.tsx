import { AccountsForm } from "@/components/datev/accounts-form";
import { getInvoiceAccounts } from "@/lib/incoming/datev/queries";

/**
 * Kontierung eines Eingangsbelegs (Spec 22). Aenderbar bis `exported`, danach
 * nur noch Anzeige — die Datenbank haelt sie ab dort fest.
 */
export async function AccountsSection({ invoiceId, organizationId }: { invoiceId: string; organizationId: string }) {
  const accounts = await getInvoiceAccounts(invoiceId, organizationId);
  if (!accounts || accounts.status === "rejected") return null;

  const exported = accounts.status === "exported";
  const effective = {
    creditorAccount: accounts.override?.creditorAccount ?? accounts.supplierDefault?.creditorAccount ?? null,
    expenseAccount: accounts.override?.expenseAccount ?? accounts.supplierDefault?.expenseAccount ?? null,
  };

  return (
    <section className="border-border bg-surface-1 ring-elevated flex flex-col gap-4 rounded-xl border p-5" aria-labelledby="accounts-heading">
      <div className="flex flex-col gap-1">
        <h2 id="accounts-heading" className="text-sm font-medium">
          Kontierung (DATEV)
        </h2>
        <p className="text-muted-foreground text-sm tabular-nums">
          Gilt: Kreditor {effective.creditorAccount ?? "—"} · Aufwand {effective.expenseAccount ?? "—"}
          {exported ? " · mit dem Export festgeschrieben" : ""}
        </p>
      </div>

      {!exported && (
        <>
          {accounts.supplierId ? (
            <div className="flex flex-col gap-2">
              <h3 className="text-muted-foreground text-xs font-medium">
                Standard für {accounts.supplierName ?? "diesen Lieferanten"}
              </h3>
              <AccountsForm mode="supplier" targetId={accounts.supplierId} values={accounts.supplierDefault} />
            </div>
          ) : (
            <p className="text-muted-foreground text-sm">Dem Beleg ist kein Lieferant zugeordnet; nur eine Kontierung dieser Rechnung ist möglich.</p>
          )}
          <div className="flex flex-col gap-2">
            <h3 className="text-muted-foreground text-xs font-medium">Abweichend für diese Rechnung</h3>
            <AccountsForm mode="invoice" targetId={invoiceId} values={accounts.override} placeholder={accounts.supplierDefault} />
          </div>
        </>
      )}
    </section>
  );
}
