/**
 * Der Nachweis, dass ein Festschreibe-Aufruf aus dem Serverpfad kommt
 * (Review 04.08.2026, Befund S1).
 *
 * `finalize_invoice` und `cancel_invoice` sind SECURITY-DEFINER-Funktionen im
 * Schema `public` und damit fuer `authenticated` auch direkt ueber
 * `/rest/v1/rpc/...` erreichbar. Ohne zusaetzliche Bedingung konnte jedes
 * Mitglied im eigenen Mandanten eine Nummer ziehen und einen Beleg
 * unveraenderbar festschreiben — an KoSIT, veraPDF und Archivierung vorbei.
 * guidelines 009 („kein Bypass") galt damit nur fuer den Weg durch den Route
 * Handler.
 *
 * Die Datenbank kann KoSIT nicht ausfuehren, aber sie kann verlangen, dass der
 * Aufruf aus dem Serverpfad kommt: App und Datenbank teilen ein Geheimnis, das
 * die Rolle `authenticated` nicht lesen kann (`private.gate_secrets`, kein
 * Grant, keine Policy).
 *
 * **Kein Service-Role-Key** (`rules/security.md`): Der liefe an RLS und
 * Immutability-Trigger vorbei. Hier bleibt jeder Zugriff RLS-geprueft, es kommt
 * nur eine Bedingung hinzu.
 *
 * Der Wert wird nie geloggt und nie in eine Antwort geschrieben — auch nicht in
 * eine Fehlermeldung.
 */

export class GateSecretMissingError extends Error {}

export function gateToken(): string {
  const token = process.env.FINALIZE_GATE_SECRET?.trim();

  // Fehlt das Secret, ist das Festschreiben gesperrt — nicht offen. Die Meldung
  // nennt die Variable, nie ihren Wert.
  if (!token) {
    throw new GateSecretMissingError(
      "FINALIZE_GATE_SECRET ist nicht gesetzt. Ohne dieses server-seitige Geheimnis lässt sich keine Rechnung festschreiben.",
    );
  }

  return token;
}

/**
 * Dasselbe Muster fuer die Eingangsseite (Spec 18/20): `apply_incoming_checks`
 * und `apply_incoming_validation` ersetzen Pruefbefunde. Direkt ueber PostgREST
 * aufgerufen, liesse sich damit ein Fehlerbefund vor der Freigabe entfernen.
 *
 * Ein **eigenes** Geheimnis (`private.gate_secrets`, Zeile `incoming_checks`)
 * statt des Festschreibe-Geheimnisses: Wer die Eingangspruefung betreibt, soll
 * damit nicht zugleich Ausgangsrechnungen festschreiben koennen.
 */
export function incomingChecksGateToken(): string {
  const token = process.env.INCOMING_CHECKS_GATE_SECRET?.trim();

  if (!token) {
    throw new GateSecretMissingError(
      "INCOMING_CHECKS_GATE_SECRET ist nicht gesetzt. Ohne dieses server-seitige Geheimnis lassen sich Eingangsbelege nicht prüfen.",
    );
  }

  return token;
}
