#!/usr/bin/env bash
# Beschafft die lokalen Pruefwerkzeuge nach tools/bin/ (gitignored).
#
#   bash tools/setup-validators.sh
#
# Warum nicht eingecheckt: zusammen ~500 MB. Warum portabel statt Systeminstall:
# Der KoSIT-Validator ab 1.6 braucht Java 11+, auf dem Entwicklungsrechner lag
# nur ein Java-8-JRE — und ein System-JDK zu installieren ist eine Entscheidung
# des Rechnerbesitzers, nicht dieses Projekts.
#
# Derselbe Werkzeugsatz wird in Spec 07 zum Laufzeit-Gate (guidelines 009).

set -euo pipefail
cd "$(dirname "$0")/.."

BIN="tools/bin"
JDK_VERSION="21.0.11+10"
KOSIT_VERSION="1.6.2"
KOSIT_CONFIG="v2026-01-31"
KOSIT_CONFIG_FILE="xrechnung-3.0.2-validator-configuration-2026-01-31.zip"

mkdir -p "$BIN"

# --- 1) Temurin JDK 21 (portabel, kein Systeminstall) ------------------------
if [ ! -d "$BIN/jdk-$JDK_VERSION" ]; then
  echo "==> Temurin JDK 21"
  curl -sSL -o "$BIN/temurin.zip" \
    "https://api.adoptium.net/v3/binary/latest/21/ga/windows/x64/jdk/hotspot/normal/eclipse"
  unzip -q -o "$BIN/temurin.zip" -d "$BIN"
  rm "$BIN/temurin.zip"
fi
"$BIN/jdk-$JDK_VERSION/bin/java" -version

# --- 2) KoSIT-Validator + XRechnung-Konfiguration -----------------------------
if [ ! -f "$BIN/kosit/validator-$KOSIT_VERSION-standalone.jar" ]; then
  echo "==> KoSIT-Validator $KOSIT_VERSION"
  mkdir -p "$BIN/kosit/config"
  curl -sSL -o "$BIN/kosit/validator-$KOSIT_VERSION-standalone.jar" \
    "https://github.com/itplr-kosit/validator/releases/download/v$KOSIT_VERSION/validator-$KOSIT_VERSION-standalone.jar"

  echo "==> KoSIT-Konfiguration $KOSIT_CONFIG"
  curl -sSL -o "$BIN/xr-config.zip" \
    "https://github.com/itplr-kosit/validator-configuration-xrechnung/releases/download/$KOSIT_CONFIG/$KOSIT_CONFIG_FILE"
  unzip -q -o "$BIN/xr-config.zip" -d "$BIN/kosit/config"
  rm "$BIN/xr-config.zip"
fi

# --- 3) veraPDF (IzPack-Installer, unbeaufsichtigt) ---------------------------
if [ ! -f "$BIN/verapdf/verapdf.bat" ]; then
  echo "==> veraPDF"
  curl -sSL -o "$BIN/verapdf-installer.zip" "https://software.verapdf.org/rel/verapdf-installer.zip"
  unzip -q -o "$BIN/verapdf-installer.zip" -d "$BIN/vp-tmp"
  rm "$BIN/verapdf-installer.zip"

  cat > "$BIN/vp-auto.xml" <<EOF
<?xml version="1.0" encoding="UTF-8" standalone="no"?>
<AutomatedInstallation langpack="eng">
  <com.izforge.izpack.panels.htmlhello.HTMLHelloPanel id="welcome"/>
  <com.izforge.izpack.panels.target.TargetPanel id="install_dir">
    <installpath>$(pwd -W 2>/dev/null || pwd)/tools/bin/verapdf</installpath>
  </com.izforge.izpack.panels.target.TargetPanel>
  <com.izforge.izpack.panels.packs.PacksPanel id="sdk_pack_select">
    <pack index="0" name="veraPDF GUI" selected="true"/>
    <pack index="1" name="veraPDF Batch files" selected="true"/>
    <pack index="2" name="veraPDF Validation model" selected="false"/>
    <pack index="3" name="veraPDF Documentation" selected="false"/>
    <pack index="4" name="veraPDF Sample Plugins" selected="false"/>
  </com.izforge.izpack.panels.packs.PacksPanel>
  <com.izforge.izpack.panels.install.InstallPanel id="install"/>
  <com.izforge.izpack.panels.finish.FinishPanel id="finish"/>
</AutomatedInstallation>
EOF

  JAR=$(find "$BIN/vp-tmp" -name "*izpack-installer*.jar" | head -1)
  "$BIN/jdk-$JDK_VERSION/bin/java" -jar "$JAR" "$BIN/vp-auto.xml"
  rm -rf "$BIN/vp-tmp" "$BIN/vp-auto.xml"
fi
"$BIN/verapdf/verapdf.bat" --version | head -1

echo
echo "Fertig. Naechster Schritt: npm run generate:fixtures && npm run validate"
