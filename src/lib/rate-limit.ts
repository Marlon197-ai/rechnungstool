/**
 * Rate-Limit fuer teure Endpunkte (`rules/security.md`, „Betrieb").
 *
 * Lag bis zum 04.08.2026 unter `src/lib/import/`, weil es dort entstanden ist.
 * Seit der Finalisierungs-Flow denselben Zaehler braucht, waere das eine
 * fachliche Grenze, die es nicht gibt: Der Token-Bucket weiss nichts von
 * Importen.
 *
 * **Was das hier ist und was nicht.** Ein Token-Bucket im Prozessspeicher. Er
 * begrenzt zuverlaessig, was *eine* laufende Instanz annimmt — und nichts
 * darueber hinaus. Auf mehreren Serverless-Instanzen zaehlt jede fuer sich, das
 * effektive Limit ist also das konfigurierte mal Anzahl der Instanzen.
 *
 * Das ist bewusst so gewaehlt und keine Nachlaessigkeit:
 *
 *  - Der Zweck an dieser Stelle ist, dass ein einzelner Nutzer die Pipeline
 *    nicht in einer Schleife flutet. Dafuer reicht ein Zaehler pro Instanz.
 *  - Ein verteiltes Limit braucht einen gemeinsamen Speicher (Redis/Upstash) —
 *    also einen weiteren Auftragsverarbeiter. Genau das vermeidet guidelines
 *    003 fuer den Job-Zustand, und derselbe Grund gilt hier.
 *  - Die teure Stufe ist ohnehin nicht dieser Endpunkt, sondern der Worker,
 *    und der zieht seine Arbeit selbst (008) — er laesst sich nicht fluten.
 *
 * Wenn das MVP diese Grenze verlaesst, ist der Ersatz ein Zeilentausch hinter
 * derselben Funktion.
 */

type Bucket = {
  tokens: number;
  updatedAt: number;
};

const buckets = new Map<string, Bucket>();

/**
 * Aufraeumschwelle. Ohne sie waechst die Map mit jedem je gesehenen Schluessel
 * — in einem langlebigen Prozess ist das ein Leck.
 */
const MAX_TRACKED_KEYS = 10_000;

export type RateLimitResult = {
  allowed: boolean;
  /** Sekunden bis zum naechsten freien Versuch. Nur gesetzt, wenn abgelehnt. */
  retryAfterSeconds: number;
};

/**
 * **Schluessel-Konvention.** Jeder Aufrufer schluesselt auf `"<zweck>:<user.id>"`
 * — nie auf den Mandanten.
 *
 * Das steht hier und nicht in acht Route Handlern, weil es genau so
 * auseinandergelaufen ist: `upload:` und `advance:` hingen bis zum
 * Review-Nachtrag am Mandanten, die uebrigen sechs am Nutzer (Befund S5 aus dem
 * Spec-11-Review). Der Zweck oben nennt den Nutzer, also gilt der Nutzer.
 *
 * Ein Zaehler am Mandanten waere zwar strenger, haette aber eine Nebenwirkung,
 * die niemand bestellt hat: Ein Nutzer kann seine Kollegen im selben Mandanten
 * aussperren. Die teure Stufe ist ohnehin der Worker, und der zieht seine
 * Arbeit selbst (guidelines 008).
 */
export type RateLimitOptions = {
  /** Wie viele Anfragen im Fenster erlaubt sind. */
  limit: number;
  /** Laenge des Fensters in Sekunden. */
  windowSeconds: number;
};

/**
 * Zaehlt eine Anfrage auf `key` und sagt, ob sie durchgeht.
 *
 * Nachfuellen laeuft kontinuierlich statt in Spruengen: Nach der Haelfte des
 * Fensters ist die Haelfte der Tokens zurueck. Ein festes Fenster wuerde an
 * seiner Kante das Doppelte zulassen.
 */
export function checkRateLimit(
  key: string,
  { limit, windowSeconds }: RateLimitOptions,
  now = Date.now(),
): RateLimitResult {
  const refillPerMs = limit / (windowSeconds * 1000);
  const existing = buckets.get(key);

  const tokens = existing
    ? Math.min(limit, existing.tokens + (now - existing.updatedAt) * refillPerMs)
    : limit;

  if (tokens < 1) {
    const waitMs = (1 - tokens) / refillPerMs;
    // Der Zeitstempel wird trotzdem fortgeschrieben, damit das Nachfuellen
    // nicht bei jedem abgelehnten Versuch von vorn beginnt.
    buckets.set(key, { tokens, updatedAt: now });
    return { allowed: false, retryAfterSeconds: Math.max(1, Math.ceil(waitMs / 1000)) };
  }

  if (buckets.size > MAX_TRACKED_KEYS) {
    // Voll aufgefuellte Buckets sind von „noch nie gesehen" nicht zu
    // unterscheiden — sie duerfen weg.
    for (const [candidate, bucket] of buckets) {
      if (bucket.tokens >= limit) buckets.delete(candidate);
    }
  }

  buckets.set(key, { tokens: tokens - 1, updatedAt: now });
  return { allowed: true, retryAfterSeconds: 0 };
}

/** Nur fuer Tests: setzt den Zaehler zurueck. */
export function resetRateLimits(): void {
  buckets.clear();
}

/**
 * Die Grenzen der Import-Endpunkte.
 *
 * Der Upload ist eine bewusste Nutzerhandlung — 20 Dateien in 5 Minuten sind
 * grosszuegig fuer die Absicht und eng fuer eine Schleife. `advance` darf
 * haeufiger laufen, weil das Frontend die naechste Stufe selbst anstoesst
 * (guidelines 003) und ein Retry dazugehoert.
 */
export const UPLOAD_LIMIT: RateLimitOptions = { limit: 20, windowSeconds: 300 };
export const ADVANCE_LIMIT: RateLimitOptions = { limit: 60, windowSeconds: 300 };

/**
 * Die Grenzen der Pruef- und Festschreibe-Pfade (Review 04.08.2026, Befund S6).
 *
 * Beide starten drei JVM-Prozesse mit je bis zu zwei Minuten Zeitfenster und
 * bauen ein PDF. Ohne Grenze reicht ein Nachladen in Schleife, um den
 * Node-Prozess zu beschaeftigen — und die Finalisieren-Seite loest den Preflight
 * bei jedem Aufruf serverseitig aus.
 *
 * `PREFLIGHT_LIMIT` ist die groessere Zahl, weil Pruefen der gewollte,
 * wiederholbare Vorgang ist: korrigieren, neu pruefen, wieder korrigieren.
 * `FINALIZE_LIMIT` ist eng — Festschreiben passiert einmal pro Beleg, und die
 * Wiederholung ist der Ausnahmefall (Reparatur nach einem Abbruch).
 */
export const PREFLIGHT_LIMIT: RateLimitOptions = { limit: 30, windowSeconds: 300 };
export const FINALIZE_LIMIT: RateLimitOptions = { limit: 10, windowSeconds: 300 };

/**
 * Die Grenze der reinen Dokumenterzeugung (Review 23.08.2026, Befund N1).
 *
 * Die Vorschau-Routen bauen ein vollstaendiges PDF/A — Schriften einbetten,
 * ICC-Profil, bei `erechnung` zusaetzlich beide XML-Fassungen —, pruefen aber
 * **nicht**. Es laeuft also kein JVM-Prozess, und `PREFLIGHT_LIMIT` waere hier
 * zu streng: Beide Routen antworten mit `no-store`, jeder Reload und jede
 * Aenderung des Storno-Grundes holt das Dokument neu, und die Seite daneben
 * verbraucht ihren Preflight-Token ohnehin schon.
 *
 * Ein **eigener** Zaehler und nicht der von `PREFLIGHT_LIMIT`: Sonst haette ein
 * Aufruf der Vorschau-Seite zwei Tokens gekostet (Seite + eingebettetes PDF)
 * und das nutzbare Budget halbiert, ohne dass die teure Stufe oefter liefe.
 * Geschuetzt wird hier der Node-Prozess gegen eine Schleife, nicht das Gate.
 */
export const PREVIEW_LIMIT: RateLimitOptions = { limit: 60, windowSeconds: 300 };

/**
 * Die Grenze des Sammel-Exports (Review 28.08.2026, Befund S1).
 *
 * Der Sammel-Download war der einzige schwere Pfad ohne Zaehler — und dabei der
 * teuerste im Bestand: Er laedt bis zu `MAX_EXPORT_ROWS` mal zwei Objekte aus
 * dem Storage, puffert jedes vollstaendig, und legt das fertige Archiv noch
 * einmal daneben (`content-length` verlangt es so). Bei rund 150 kB je Beleg
 * sind das ueber 60 MB Speicher in einem einzigen Request; ein paar
 * gleichzeitige Aufrufe reichen fuer ein OOM.
 *
 * `PREVIEW_LIMIT` waere zu grosszuegig und `FINALIZE_LIMIT` zu eng: Ein Export
 * ist eine bewusste Handlung wie der Upload, und ein zweiter Anlauf nach einer
 * korrigierten Auswahl gehoert dazu. Deshalb dieselbe Zahl wie dort — 20 in
 * fuenf Minuten sind grosszuegig fuer die Absicht und eng fuer eine Schleife.
 *
 * Der Zaehler ersetzt das Puffern nicht, er begrenzt es nur. Ein gestreamtes
 * Archiv waere die eigentliche Antwort und steht in `backlog.md`.
 */
export const EXPORT_LIMIT: RateLimitOptions = { limit: 20, windowSeconds: 300 };

/**
 * Eingangsseite (Spec 18): Die zweite Stufe startet einen KoSIT-Lauf (JVM) —
 * dieselbe Groessenordnung wie der Preflight des Festschreibens.
 */
export const INCOMING_ADVANCE_LIMIT: RateLimitOptions = { limit: 60, windowSeconds: 300 };
export const INCOMING_VALIDATE_LIMIT: RateLimitOptions = { limit: 30, windowSeconds: 300 };

/** Bestellimport (Spec 21): wenige Laeufe genuegen; jeder schreibt bis zu 5000 Zeilen. */
export const PO_IMPORT_LIMIT: RateLimitOptions = { limit: 10, windowSeconds: 300 };

/**
 * DATEV-Export (Spec 22): laedt bis zu 200 Belegdateien, packt sie und legt das
 * Paket ab — schwerer als ein Sammel-Download (`EXPORT_LIMIT`), und fachlich
 * selten. Fuenf Laeufe in fuenf Minuten sind reichlich.
 */
export const DATEV_EXPORT_LIMIT: RateLimitOptions = { limit: 5, windowSeconds: 300 };
