#!/usr/bin/env bash
# Lokale Pruef-Harness fuer Spec 06 (Task 7).
#
#   npx tsx scripts/generate-fixtures.ts && bash tools/validate.sh
#
# Prueft alles, was in out/ liegt:
#   1. XRechnung-XML          -> KoSIT (Szenario "EN16931 XRechnung (CII)")
#   2. ZUGFeRD-XML            -> KoSIT (Szenario "EN16931 (CII)")
#   3. aus dem PDF extrahiertes XML -> KoSIT (belegt, dass die Einbettung nichts bricht)
#   4. ZUGFeRD-PDF            -> veraPDF (PDF/A-3b)
#   5. PDF/A-Mechanik         -> Fonts eingebettet, OutputIntent, /AF, AFRelationship, XMP
#
# Derselbe Werkzeugsatz wird in Spec 07 zum Laufzeit-Gate. Die Binaries liegen
# unter tools/bin/ und sind gitignored.

set -uo pipefail
cd "$(dirname "$0")/.."

BIN="tools/bin"
JAVA="$BIN/jdk-21.0.11+10/bin/java"
KOSIT="$BIN/kosit/validator-1.6.2-standalone.jar"
KOSIT_CFG="$BIN/kosit/config"
VERAPDF="$BIN/verapdf/verapdf.bat"
REPORTS="out/reports"

for required in "$JAVA" "$KOSIT" "$KOSIT_CFG/scenarios.xml" "$VERAPDF"; do
  if [ ! -e "$required" ]; then
    echo "FEHLT: $required — bitte tools/setup-validators.sh ausfuehren." >&2
    exit 2
  fi
done

failed=0

echo "=============================================================="
echo " 0) Eingebettetes XML aus den PDFs extrahieren"
echo "=============================================================="
npx tsx scripts/extract-embedded.ts || failed=1

rm -rf "$REPORTS"; mkdir -p "$REPORTS"

echo
echo "=============================================================="
echo " 1-3) KoSIT-Validator (Config-Release 2026-01-31, XRechnung 3.0.2)"
echo "=============================================================="
# stdin muss auf eine echte Datei zeigen: Der Validator ruft
# FileInputStream.available() auf stdin auf, um Pipe-Betrieb zu erkennen, und
# unter Git-Bash ist das kein gueltiges Handle ("Unzulaessige Funktion").
# Er verarbeitet stdin dann als zusaetzliches Dokument — dessen Report wird
# anschliessend verworfen, er ist ein Duplikat.
"$JAVA" -jar "$KOSIT" \
  -s "$KOSIT_CFG/scenarios.xml" \
  -r "$KOSIT_CFG" \
  -o "$REPORTS" \
  out/*.xml < "$(ls out/*.xml | head -1)" 2>&1 | grep -E "^Processing"

rm -f "$REPORTS/stdin-report.xml"

echo
printf '  %-46s %-8s %s\n' "DATEI" "GUELTIG" "SZENARIO"
for report in "$REPORTS"/*-report.xml; do
  [ -e "$report" ] || continue
  name=$(basename "$report" -report.xml)
  valid=$(grep -o 'valid="[a-z]*"' "$report" | head -1 | sed 's/valid="//;s/"//')
  scenario=$(grep -o '<s:name>[^<]*</s:name>' "$report" | head -1 | sed 's/<[^>]*>//g')
  printf '  %-46s %-8s %s\n' "$name" "$valid" "$scenario"

  if [ "$valid" != "true" ]; then
    failed=1
    grep -o '<rep:message[^>]*level="error"[^>]*>[^<]*' "$report" |
      sed 's/.*>//' | sed 's/^/      FEHLER: /' | head -10
  fi
done

echo
echo "=============================================================="
echo " 4) veraPDF — PDF/A-3b"
echo "=============================================================="
for pdf in out/*.pdf; do
  [ -e "$pdf" ] || continue
  result=$("$VERAPDF" -f 3b --format text "$pdf" 2>&1)
  echo "  $result" | sed "s#$(pwd)/##"
  echo "$result" | grep -q "^PASS" || failed=1
done

echo
echo "=============================================================="
echo " 5) PDF/A-Mechanik (Stichprobe je PDF)"
echo "=============================================================="
for pdf in out/*.pdf; do
  [ -e "$pdf" ] || continue
  echo "  $(basename "$pdf")"

  # Strings direkt aus dem PDF ziehen — useObjectStreams:false haelt die
  # Objektstruktur im Klartext, genau dafuer ist es gesetzt.
  check_in_pdf() {
    if grep -aq "$1" "$pdf"; then
      printf '    OK    %s\n' "$2"
    else
      printf '    FEHLT %s\n' "$2"
      failed=1
    fi
  }

  check_in_pdf '/AFRelationship /Alternative' 'AFRelationship = /Alternative'
  check_in_pdf '/AF \[' '/AF-Array im Katalog'
  check_in_pdf 'factur-x.xml'                 'Anhang heisst factur-x.xml'
  check_in_pdf '/GTS_PDFA1'                   'OutputIntent GTS_PDFA1'
  check_in_pdf 'sRGB IEC61966-2.1'            'sRGB-OutputCondition'
  check_in_pdf '<pdfaid:part>3</pdfaid:part>' 'XMP pdfaid:part = 3'
  check_in_pdf '<pdfaid:conformance>B<'       'XMP pdfaid:conformance = B'
  check_in_pdf '<fx:DocumentType>INVOICE<'    'ZUGFeRD-XMP DocumentType'
  check_in_pdf '<fx:DocumentFileName>'        'ZUGFeRD-XMP DocumentFileName'
  check_in_pdf '<fx:Version>'                 'ZUGFeRD-XMP Version'
  check_in_pdf '<fx:ConformanceLevel>'        'ZUGFeRD-XMP ConformanceLevel'
  check_in_pdf 'pdfaExtension:schemas'        'XMP-Extension-Schema deklariert'
  # Subset-Einbettung: pdf-lib legt Subsets als zusammengesetzte Schrift an
  # (Type0 -> CIDFontType2 -> FontFile2), nicht als einfache /TrueType. Das ist
  # die richtige Form fuer Unicode-Subsets.
  check_in_pdf '/FontFile2'                   'Schriftprogramm eingebettet (/FontFile2)'
  check_in_pdf '/Subtype /Type0'              'Composite-Font (Type0)'
  check_in_pdf '/Subtype /CIDFontType2'       'CIDFontType2-Nachfahre'

  # Standard-14 duerfen in PDF/A gar nicht vorkommen.
  if grep -aqE '/BaseFont */(Helvetica|Times-Roman|Courier|Symbol|ZapfDingbats)\b' "$pdf"; then
    printf '    FEHLT keine Standard-14-Schrift (gefunden!)\n'
    failed=1
  else
    printf '    OK    keine Standard-14-Schrift\n'
  fi

  # Nachweis, dass wirklich *subgesetzt* wurde und nicht die ganze Schrift
  # mitgeschleppt wird: die beiden Quellschriften sind zusammen ~1,2 MB.
  pdf_size=$(wc -c < "$pdf")
  font_size=$(cat src/lib/invoice/generate/assets/NotoSans-*.ttf | wc -c)
  if [ "$pdf_size" -lt "$font_size" ]; then
    printf '    OK    Subset wirksam (PDF %s B < Quellschriften %s B)\n' "$pdf_size" "$font_size"
  else
    printf '    FEHLT Subset unwirksam (PDF %s B >= Quellschriften %s B)\n' "$pdf_size" "$font_size"
    failed=1
  fi
done

echo
echo "=============================================================="
if [ "$failed" -eq 0 ]; then
  echo " ALLES GRUEN"
else
  echo " FEHLER — siehe oben"
fi
echo "=============================================================="
exit "$failed"
