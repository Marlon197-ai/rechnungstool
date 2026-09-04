#!/bin/sh
# Die eine Quelle fuer die Pruefwerkzeuge des normativen Gates (guidelines 009).
#
# Sourcen, nicht ausfuehren:
#
#   . tools/validators.sh
#
# Warum diese Datei existiert (Review Spec 15 vom 04.09.2026, Befunde S1/S2):
#
# S1 — Vorher standen die Versionen an drei Stellen: `tools/setup-validators.sh`,
# `validator/Dockerfile` und `.github/workflows/ci.yml`. Fuer KoSIT waren sie
# deckungsgleich, fuer veraPDF nicht: alle drei luden dieselbe **unversionierte**
# URL `rel/verapdf-installer.zip`, und das `ARG VERAPDF_VERSION=1.30.2` im
# Dockerfile wurde nirgends verwendet. Es dokumentierte eine Pinnung, die es
# nicht gab. Dasselbe beim JDK: `JDK_VERSION` erwartete das Verzeichnis
# `jdk-21.0.11+10`, geladen wurde `binary/latest/21/ga` — beim naechsten
# Adoptium-Patch waere das Setup an einem Pfad gescheitert, den es selbst
# erzeugt hat.
#
# S2 — Alle Werkzeuge gingen per `curl` direkt in `java -jar`, ohne
# Integritaetspruefung. Der Regelstand, an dem die Gueltigkeit jedes Belegs
# haengt, lag damit auf der Unversehrtheit fremder Release-Assets; bei
# GitHub-Releases laesst sich ein Asset unter gleicher URL ersetzen.
#
# Eine Version anheben heisst deshalb: hier die Nummer aendern **und** die
# Pruefsumme neu bestimmen (`sha256sum <datei>`). Wer nur die Nummer aendert,
# bekommt einen roten Lauf statt eines stillen Regelstandswechsels — das ist
# die Absicht.
#
# Alle Pruefsummen am 04.09.2026 vom jeweiligen Original bestimmt. Gegenproben
# an jenem Tag: `rel/verapdf-installer.zip` (latest) war bitgleich mit der hier
# gepinnten 1.30.2, und das seit Wochen unter `tools/bin/` benutzte KoSIT-Jar
# war bitgleich mit dem Release. Das Pinnen aendert also keinen Regelstand, es
# haelt den bestehenden fest.

# --- Temurin JDK 21 (nur lokal; CI und Container bringen ihr eigenes Java) ----
JDK_VERSION="21.0.11+10"
JDK_ZIP="OpenJDK21U-jdk_x64_windows_hotspot_21.0.11_10.zip"
JDK_URL="https://github.com/adoptium/temurin21-binaries/releases/download/jdk-21.0.11%2B10/${JDK_ZIP}"
JDK_SHA256="d3625e7cadf23787ea540229544b6e2ab494b3b54da1801879e583e1dfee0a64"

# --- KoSIT-Validator ----------------------------------------------------------
KOSIT_VERSION="1.6.2"
KOSIT_JAR="validator-${KOSIT_VERSION}-standalone.jar"
KOSIT_URL="https://github.com/itplr-kosit/validator/releases/download/v${KOSIT_VERSION}/${KOSIT_JAR}"
KOSIT_SHA256="244978514ad48f67c7573acfffc8f4fd73d81feda6f276710033f9913579857e"

# --- XRechnung-Konfiguration (der eigentliche Regelstand) ---------------------
KOSIT_CONFIG="v2026-01-31"
KOSIT_CONFIG_FILE="xrechnung-3.0.2-validator-configuration-2026-01-31.zip"
KOSIT_CONFIG_URL="https://github.com/itplr-kosit/validator-configuration-xrechnung/releases/download/${KOSIT_CONFIG}/${KOSIT_CONFIG_FILE}"
KOSIT_CONFIG_SHA256="6a5a5911a421b25fbc423f62f93f894df7b236f5d73ca4f84bb222a945082704"

# --- veraPDF ------------------------------------------------------------------
# Versionierte URL statt `rel/verapdf-installer.zip`. Die Minor-Reihe steht im
# Pfad, deshalb wird sie aus der Version abgeleitet: 1.30.2 -> rel/1.30/...
VERAPDF_VERSION="1.30.2"
VERAPDF_BRANCH="$(echo "$VERAPDF_VERSION" | cut -d. -f1-2)"
VERAPDF_ZIP="verapdf-greenfield-${VERAPDF_VERSION}-installer.zip"
VERAPDF_URL="https://software.verapdf.org/rel/${VERAPDF_BRANCH}/${VERAPDF_ZIP}"
VERAPDF_SHA256="6cc6341cb1af644044054b81f00a6590a7918abb18f762243de115258bcad838"

# --- Mustang (nur im Container) -----------------------------------------------
MUSTANG_VERSION="2.17.0"
MUSTANG_JAR="library-${MUSTANG_VERSION}-shaded.jar"
MUSTANG_URL="https://repo1.maven.org/maven2/org/mustangproject/library/${MUSTANG_VERSION}/${MUSTANG_JAR}"
MUSTANG_SHA256="8c5dd365fc5fa2390ce2d77a0fdf5ddf92f1b3cbd3fd7d560023c1243c6cd58e"

# -----------------------------------------------------------------------------
# fetch_verified <url> <zieldatei> <sha256>
#
# Laedt und prueft. Schlaegt die Pruefung fehl, wird die Datei geloescht und der
# Aufrufer bricht ab (alle drei Aufrufer laufen unter `set -e`). Geloescht wird,
# damit ein spaeterer Lauf nicht auf einem Rest aufsetzt, den ein `if [ -f ... ]`
# fuer fertig haelt.
# -----------------------------------------------------------------------------
fetch_verified() {
  fv_url="$1"
  fv_out="$2"
  fv_want="$3"

  curl -fsSL -o "$fv_out" "$fv_url"

  fv_got="$(sha256sum "$fv_out" | cut -d' ' -f1)"
  if [ "$fv_got" != "$fv_want" ]; then
    echo "Pruefsumme weicht ab: $fv_url" >&2
    echo "  erwartet: $fv_want" >&2
    echo "  bekommen: $fv_got" >&2
    echo "  Entweder wurde die Version angehoben, ohne tools/validators.sh nachzuziehen," >&2
    echo "  oder das Release-Asset ist nicht mehr das, gegen das hier geprueft wurde." >&2
    rm -f "$fv_out"
    return 1
  fi

  echo "OK $(basename "$fv_out") (sha256 geprueft)"
}
