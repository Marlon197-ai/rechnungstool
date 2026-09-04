# Validierungs-Container

Das normative Pflicht-Gate aus `guidelines.md` 009: KoSIT-Validator, veraPDF und
Mustang als interner HTTP-Dienst.

## Warum es das gibt

KoSIT, veraPDF und Mustang sind Java-Werkzeuge (Discovery, Finding 2). Neben der
Next.js-App liegt in der Produktion kein JDK. Der Container kapselt sie und
spricht dieselbe Schnittstelle wie der lokale Adapter — `{ valid, report,
errors, scenario }`, siehe `src/lib/validation/types.ts`.

Lokal braucht es ihn **nicht**: `LocalProcessValidator` ruft dieselben Werkzeuge
aus `tools/bin/` direkt auf. Welcher Weg gilt, entscheidet `VALIDATOR_URL`.

## Stand — teils verifiziert, teils nicht

| Teil | Stand |
|---|---|
| `server.mjs` (Endpunkte, Berichtsauswertung, Token) | ✅ verifiziert — läuft gegen `tools/bin`, 10 Checks in `scripts/check-validator.ts` |
| Vertrag `HttpContainerValidator` ↔ `server.mjs` | ✅ verifiziert — identische Ergebnisse zum lokalen Adapter, Byte für Byte gleicher Bericht |
| `Dockerfile` (Image-Bau, Werkzeug-Beschaffung, Healthcheck) | ⏸ **unverifiziert** |

Der Grund für die letzte Zeile: Auf dem Entwicklungsrechner fehlt WSL2, der
Docker-Daemon läuft nicht. Ein Image, das nie gebaut wurde, gilt hier nicht als
fertig — das echte Bauen und Prüfen gehört zu Spec 16 (Deployment).

## Lokal starten

Ohne Docker, gegen die Werkzeuge aus `tools/bin` (so wurde `server.mjs`
verifiziert):

```bash
PORT=8099 \
  JAVA_BIN="$(pwd)/tools/bin/jdk-21.0.11+10/bin/java.exe" \
  KOSIT_JAR="$(pwd)/tools/bin/kosit/validator-1.6.2-standalone.jar" \
  KOSIT_CFG="$(pwd)/tools/bin/kosit/config" \
  VERAPDF_HOME="$(pwd)/tools/bin/verapdf" \
  VALIDATOR_TOKEN=test-token-07 \
  node validator/server.mjs

VALIDATOR_URL=http://127.0.0.1:8099 VALIDATOR_TOKEN=test-token-07 \
  npx tsx scripts/check-validator.ts
```

Mit Docker — **Build-Kontext ist das Repo-Wurzelverzeichnis**, nicht `validator/`:
Das Image liest `tools/validators.sh`, damit Versionen und Prüfsummen der
Prüfwerkzeuge nur an einer Stelle stehen (Review Spec 15 vom 04.09.2026, S1/S2).
`.dockerignore` reicht genau `validator/` und diese eine Datei herein.

```bash
docker build -f validator/Dockerfile -t erechnung-validator .
docker run --rm -p 8080:8080 -e VALIDATOR_TOKEN=... erechnung-validator
```

Am 04.09.2026 zum ersten Mal wirklich gebaut (vorher stand hier ein
unverifiziertes Dockerfile): Alle drei Downloads meldeten `sha256 geprueft`,
`/health` antwortete `{"ok":true,"missing":[],"degraded":[]}`. Der Betrieb des
Images — Registry, Hosting, Token — bleibt Spec 16.

## Endpunkte

| Methode | Pfad | Body | Antwort |
|---|---|---|---|
| `GET` | `/health` | — | `{ ok, missing[], degraded[] }` |
| `POST` | `/validate/xml?profile=…` | CII-XML | `{ valid, report, errors, scenario }` |
| `POST` | `/validate/pdf` | PDF-Bytes | `{ valid, report, errors }` |
| `POST` | `/validate/zugferd` | PDF-Bytes | `{ valid, report, errors }` (Mustang, ergänzend) |

`/health` ist bewusst tokenfrei, damit ein Orchestrierer den Dienst ohne Secret
beobachten kann. Alles andere verlangt `Authorization: Bearer $VALIDATOR_TOKEN`,
sofern gesetzt.

`ok` wird nur von KoSIT und veraPDF bestimmt — das sind die Werkzeuge des Gates.
Ein fehlendes Mustang erscheint unter `degraded`, macht den Dienst aber nicht
unbrauchbar.

## Sicherheit

- **Ohne `VALIDATOR_TOKEN` startet der Dienst nicht** (Exit-Code 78). Bis zum
  Review am 04.08.2026 lief er in diesem Fall ohne jede Authentifizierung und
  vermerkte das nur in einer Logzeile — bei einem Dienst, der fremde Dokumente
  entgegennimmt und JVMs startet, ist das der falsche Default, solange die
  Netz-Isolation noch auf Spec 16 wartet. Für einen bewusst offenen lokalen Lauf:
  `VALIDATOR_ALLOW_ANONYMOUS=1`.
- Der Dienst ist **intern**. `VALIDATOR_URL`/`VALIDATOR_TOKEN` sind server-seitige
  Env-Variablen ohne `NEXT_PUBLIC_`-Präfix; die URL erscheint auch nicht in
  Fehlermeldungen, die beim Nutzer landen.
- Entgegengenommene Dokumente sind fremde Rechnungen: Sie werden weder geloggt
  noch in Fehlerantworten zurückgespiegelt (`rules/security.md`).
- Uploads sind auf 32 MB begrenzt, jeder Werkzeugaufruf auf 120 s.
- Netz-Isolation (kein öffentlicher Ingress) gehört zum Deployment → Spec 16.

## Versionen

Identisch mit `tools/setup-validators.sh`. Weichen die beiden ab, prüfen
Entwicklung und Produktion gegen unterschiedliche Regelstände — Risiko 3 der
Discovery. Bei einem Update **beide** Stellen anfassen.

| Werkzeug | Version |
|---|---|
| KoSIT-Validator | 1.6.2 |
| KoSIT-Konfiguration | `v2026-01-31` (XRechnung 3.0.2) |
| veraPDF | 1.30.2 |
| Mustang | 2.17.0 |
| JRE | Temurin 21 |
