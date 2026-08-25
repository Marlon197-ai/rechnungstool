# Validierungs-Container — das normative Pflicht-Gate (guidelines 009).
#
# KoSIT-Validator, veraPDF und Mustang sind Java-Werkzeuge (Discovery,
# Finding 2). In der Produktion liegt kein JDK neben der App, deshalb laufen sie
# hier als interner HTTP-Dienst. Lokal spricht die App stattdessen direkt die
# Werkzeuge unter `tools/bin/` an — dieselben Versionen, derselbe Massstab
# (`src/lib/validation/local.ts`).
#
# ACHTUNG — Stand 27.07.2026: Dieses Image ist **noch nicht gebaut worden**.
# Auf dem Entwicklungsrechner fehlt WSL2, der Docker-Daemon laeuft nicht. Der
# Dienst ist gegen dieselbe Schnittstelle geschrieben wie der lokale Adapter und
# ruft dieselben Werkzeuge mit denselben Argumenten auf, ist aber unverifiziert.
# Das echte Bauen und Pruefen gehoert zu Spec 16 (Deployment).
#
#   docker build -t erechnung-validator validator/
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
# Identisch mit tools/setup-validators.sh. Weichen die beiden ab, pruefen
# Entwicklung und Produktion gegen unterschiedliche Regelstaende — genau das
# Risiko 3 der Discovery.
ARG KOSIT_VERSION=1.6.2
ARG KOSIT_CONFIG=v2026-01-31
ARG KOSIT_CONFIG_FILE=xrechnung-3.0.2-validator-configuration-2026-01-31.zip
ARG VERAPDF_VERSION=1.30.2
ARG MUSTANG_VERSION=2.17.0

ENV TOOLS=/opt/tools

# --- KoSIT-Validator + XRechnung-Konfiguration -------------------------------
RUN mkdir -p $TOOLS/kosit/config \
 && curl -fsSL -o $TOOLS/kosit/validator.jar \
      "https://github.com/itplr-kosit/validator/releases/download/v${KOSIT_VERSION}/validator-${KOSIT_VERSION}-standalone.jar" \
 && curl -fsSL -o /tmp/xr-config.zip \
      "https://github.com/itplr-kosit/validator-configuration-xrechnung/releases/download/${KOSIT_CONFIG}/${KOSIT_CONFIG_FILE}" \
 && unzip -q /tmp/xr-config.zip -d $TOOLS/kosit/config \
 && rm /tmp/xr-config.zip

# --- veraPDF -----------------------------------------------------------------
# Der Greenfield-CLI-Wrapper wird direkt ueber den Klassenpfad gestartet, nicht
# ueber das Startskript — genauso wie im lokalen Adapter.
RUN mkdir -p $TOOLS/verapdf \
 && curl -fsSL -o /tmp/verapdf.zip "https://software.verapdf.org/rel/verapdf-installer.zip" \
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
RUN mkdir -p $TOOLS/mustang \
 && curl -fsSL -o $TOOLS/mustang/Mustang-CLI.jar \
      "https://repo1.maven.org/maven2/org/mustangproject/library/${MUSTANG_VERSION}/library-${MUSTANG_VERSION}-shaded.jar"

WORKDIR /app
COPY server.mjs ./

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
