# Wie ein ERP-Adapter angeschlossen wird (Spec 21)

Das ERP-System ist noch offen (Nutzerentscheidung 16.09.2026). Spec 21 baut deshalb nur die **Schnittstelle** und eine CSV-Quelle. Diese Seite beschreibt, was ein späterer ERP-Adapter tun muss und was er nicht tun darf.

## 1 Die Schnittstelle

```ts
// src/lib/incoming/po-source/types.ts
interface PurchaseOrderSource {
  readonly id: string;                                  // z. B. "sap", "dynamics" — ^[a-z][a-z0-9_]{0,31}$
  fetch(since: Date | null): AsyncIterable<PurchaseOrderRecord>;
  readonly problems: readonly SourceProblem[];          // Zeile/Datensatz, Feld, Code — nie Inhalt
}
```

- **`PurchaseOrderRecord`** ist ein zod-Schema. Der Adapter liefert genau dieses Objekt und nichts anderes; der Sync kennt nur dieses Objekt. Das ist dasselbe Adapter-Prinzip wie bei den Rechnungen (guidelines 002/027).
- **`externalId`** ist die Kennung der Bestellung im ERP. Der Sync-Schlüssel ist `(organization_id, source, external_id)`. Bestellnummer und `externalId` dürfen gleich sein, müssen es aber nicht.
- **Beträge und Mengen** sind Dezimal-Strings (`"100.00"`), nie `number`. Der Adapter normalisiert, er rechnet nicht.
- **Lieferant:** Name plus USt-IdNr. bzw. Steuernummer, soweit das ERP sie kennt. Der Abgleich vergleicht über `supplierKey()` (USt-IdNr. → Steuernummer → IBAN → Name). Ein ERP, das die USt-IdNr. führt, trifft deshalb zuverlässiger als eines, das nur Namen kennt.
- **`fetch(since)`:** `since` ist der Zeitpunkt des letzten erfolgreichen Laufs (`purchase_order_sync_runs.started_at`). Ein ERP mit Änderungsdatum liefert nur Geändertes; eines ohne liefert alles. Beides ist korrekt, weil der Sync idempotent ist.
- **Ungültige Datensätze** liefert der Adapter nicht aus. Er legt sie in `problems` ab, mit laufender Nummer, Feld und Code.

## 2 Der Sync-Job

Ein ERP-Sync läuft **nicht** im App-Bundle, sondern als Job im Worker (guidelines 008), zeitgesteuert:

```ts
const result = await syncPurchaseOrders(workerClient, organizationId, new SapPurchaseOrderSource(config), {
  rowsTotal: n,
  rejectedBySource: m,
});
```

- **Mandantengebunden:** ein Lauf je Organisation. Der Worker fährt mit `service_role` (keine RLS). `upsert_purchase_order` prüft die Mitgliedschaft deshalb nur bei einer Nutzersitzung und nimmt den Mandanten sonst als ausdrücklichen Parameter. Der Worker muss ihn selbst richtig setzen; dieselbe Regel wie beim Extraktions-Worker (`rules/security.md`).
- **Atomar je Bestellung:** Kopf und Positionen oder nichts. Eine entfallene Position, auf die schon eine Rechnung verweist, lässt die ganze Bestellung unverändert. Der Lauf meldet dann `order_line_in_use`.
- **Idempotent:** Unveränderter Inhalt schreibt nichts, auch nicht `synced_at`.
- **Bestellstatus** (`open`, `partially_invoiced`, `closed`) übernimmt der Sync **nicht** aus dem ERP. Er wird aus den freigegebenen Rechnungsmengen abgeleitet (`private.refresh_purchase_order_status`).

## 3 Secrets und Datenschutz

- **Zugangsdaten** zum ERP liegen ausschließlich in `.env.worker`, nie im App-Bundle und nie mit `NEXT_PUBLIC_`-Präfix.
- **Logs** enthalten Lauf-ID, Zähler, Codes und Dauer, aber keine Bestellinhalte, Lieferantendaten oder Beträge.
- **Auftragsverarbeitung:** Ein ERP in der Cloud ist ein weiterer Empfänger von Belegdaten. Die Wahl des Systems bekommt eine eigene guidelines-Entscheidung: Auftragsverarbeitung, Auth-Verfahren (OAuth-Client-Credentials statt Nutzerpasswort), Region.

## 4 Checkliste für den ersten Adapter

1. guidelines-Eintrag zur ERP-Wahl (Auftragsverarbeitung, Auth, Region).
2. `src/lib/incoming/po-source/<erp>.ts`: implementiert `PurchaseOrderSource`, mit Unit-Tests gegen aufgezeichnete Antworten. Keine Live-Aufrufe in `npm test`.
3. Worker-Job mit Zeitplan, Lease und Wiederholung nach dem Muster aus guidelines 008.
4. `source` in der UI anzeigen (Bestellliste). Bisher steht dort immer `csv`.
5. SQL-Test 21 bleibt unverändert grün. Er prüft die Datenbank-Seite, unabhängig von der Quelle.
