# Validierungs-Container — das normative Pflicht-Gate (guidelines 009).
#
# KoSIT-Validator, veraPDF und Mustang sind Java-Werkzeuge (Discovery,
# Finding 2). In der Produktion liegt kein JDK neben der App, deshalb laufen sie
# hier als interner HTTP-Dienst. Lokal spricht die App stattdessen direkt die
# Werkzeuge unter `tools/bin/` an — dieselben Versionen, derselbe Massstab
# (`src/lib/validation/local.ts`).
#
# Stand 04.09.2026: Dieses Image ist zum ersten Mal **gebaut und gestartet**
# worden (bis dahin fehlte auf dem Entwicklungsrechner WSL2). Alle drei
# Werkzeug-Downloads meldeten `sha256 geprueft`, und `/health` antwortete
# `{"ok":true,"missing":[],"degraded":[]}` — der Healthcheck prueft die
# Startfaehigkeit der Werkzeuge, nicht nur den Prozess. Unverifiziert bleibt
# alles danach: Registry, Hosting, Token, Zusammenspiel mit der App im Betrieb.
# Das gehoert zu Spec 16 (Deployment).
#
# Der Build-Kontext ist seit dem 04.09.2026 das **Repo-Wurzelverzeichnis**, nicht
# mehr `validator/`: Nur so kann dieses Image `tools/validators.sh` lesen, statt
# die Versionen ein zweites Mal zu behaupten (Review Spec 15, S1). `.dockerignore`
# haelt den Kontext trotzdem klein — hereingereicht werden genau `validator/` und
# diese eine Datei.
#
#   docker build -f validator/Dockerfile -t erechnung-validator .
#   docker run --rm -p 8080:8080 -e VALIDATOR_TOKEN=... erechnung-validator

FROM node:22-bookworm-slim

# --- Temurin JRE 21 ----------------------------------------------------------
# Dieselbe Hauptversion wie tools/bin (JDK 21). Debian-eigene JREs haengen
# hinterher; der KoSIT-Validator ab 1.6 verlangt Java 11+.
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl gnupg unzip \
 && mkdir -p /etc/apt/keyrings \
 && curl -fsSL https://packages.adoptium.net/artifactory/api/gpg/key/public \
      | gpg --dearmor -o /etc/apt/keyrings/adoptium.gpg \
 && echo "deb [signed-by=/etc/apt/keyrings/adoptium.gpg] https://packages.adoptium.net/artifactory/deb bookworm main" \
      > /etc/apt/sources.list.d/adoptium.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends temurin-21-jre \
 && apt-get purge -y gnupg \
 && apt-get autoremove -y \
 && rm -rf /var/lib/apt/lists/*

# --- Werkzeug-Versionen ------------------------------------------------------
# Keine ARGs mehr. Bis zum 04.09.2026 standen hier fuenf Versionsnummern, die
# `tools/setup-validators.sh` spiegeln sollten — und `VERAPDF_VERSION=1.30.2`
# wurde dabei nirgends im Dockerfile verwendet: Es dokumentierte eine Pinnung,
# die es nicht gab, waehrend daneben die unversionierte „latest"-URL geladen
# wurde. Jetzt liest dieses Image dieselbe Datei wie Skript und CI, samt
# Pruefsummen (Review Spec 15, S1/S2).
COPY tools/validators.sh /tmp/validators.sh

ENV TOOLS=/opt/tools

# --- KoSIT-Validator + XRechnung-Konfiguration -------------------------------
RUN . /tmp/validators.sh \
 && mkdir -p $TOOLS/kosit/config \
 && fetch_verified "$KOSIT_URL" "$TOOLS/kosit/validator.jar" "$KOSIT_SHA256" \
 && fetch_verified "$KOSIT_CONFIG_URL" /tmp/xr-config.zip "$KOSIT_CONFIG_SHA256" \
 && unzip -q /tmp/xr-config.zip -d $TOOLS/kosit/config \
 && rm /tmp/xr-config.zip

# --- veraPDF -----------------------------------------------------------------
# Der Greenfield-CLI-Wrapper wird direkt ueber den Klassenpfad gestartet, nicht
# ueber das Startskript — genauso wie im lokalen Adapter.
RUN . /tmp/validators.sh \
 && mkdir -p $TOOLS/verapdf \
 && fetch_verified "$VERAPDF_URL" /tmp/verapdf.zip "$VERAPDF_SHA256" \
 && unzip -q /tmp/verapdf.zip -d /tmp/vp \
 && INSTALLER=$(find /tmp/vp -name "*izpack-installer*.jar" | head -1) \
 && printf '%s\n' \
      '<?xml version="1.0" encoding="UTF-8" standalone="no"?>' \
      '<AutomatedInstallation langpack="eng">' \
      '  <com.izforge.izpack.panels.htmlhello.HTMLHelloPanel id="welcome"/>' \
      '  <com.izforge.izpack.panels.target.TargetPanel id="install_dir">' \
      "    <installpath>$TOOLS/verapdf</installpath>" \
      '  </com.izforge.izpack.panels.target.TargetPanel>' \
      '  <com.izforge.izpack.panels.packs.PacksPanel id="sdk_pack_select">' \
      '    <pack index="0" name="veraPDF GUI" selected="true"/>' \
      '    <pack index="1" name="veraPDF Batch files" selected="true"/>' \
      '  </com.izforge.izpack.panels.packs.PacksPanel>' \
      '  <com.izforge.izpack.panels.install.InstallPanel id="install"/>' \
      '  <com.izforge.izpack.panels.finish.FinishPanel id="finish"/>' \
      '</AutomatedInstallation>' > /tmp/vp-auto.xml \
 && java -jar "$INSTALLER" /tmp/vp-auto.xml \
 && rm -rf /tmp/vp /tmp/verapdf.zip /tmp/vp-auto.xml

# --- Mustang -----------------------------------------------------------------
# Ergaenzende ZUGFeRD-Pruefung (Profil + Einbettung im Zusammenhang), die
# KoSIT und veraPDF je fuer sich nicht leisten.
RUN . /tmp/validators.sh \
 && mkdir -p $TOOLS/mustang \
 && fetch_verified "$MUSTANG_URL" "$TOOLS/mustang/Mustang-CLI.jar" "$MUSTANG_SHA256" \
 && rm /tmp/validators.sh

WORKDIR /app
COPY validator/server.mjs ./

ENV PORT=8080
EXPOSE 8080

# Der Healthcheck prueft nicht nur, ob der Prozess laeuft, sondern ob die
# Werkzeuge tatsaechlich startfaehig sind — ein Dienst, der 200 sagt und dann
# jede Pruefung mit "nicht gefunden" beantwortet, waere schlimmer als einer,
# der gar nicht antwortet.
HEALTHCHECK --interval=30s --timeout=15s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/health').then(r=>r.ok?process.exit(0):process.exit(1)).catch(()=>process.exit(1))"

USER node
CMD ["node", "server.mjs"]
