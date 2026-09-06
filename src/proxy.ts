import { type NextRequest } from "next/server";
import { updateSession } from "@/lib/supabase/proxy";

// Next.js 16: aus `middleware` wurde `proxy` (node_modules/next/dist/docs/
// 01-app/03-api-reference/03-file-conventions/proxy.md). Laeuft vor jedem
// gematchten Request und haelt die Supabase-Session frisch.
export async function proxy(request: NextRequest) {
  return await updateSession(request);
}

export const config = {
  matcher: [
    // Alles ausser den Build-Assets unter `/_next/` und dem Favicon — sonst
    // blockieren Auth-Redirects CSS/JS/Bilder.
    //
    // Bis zum Review 06.09.2026 (S4) stand hier zusaetzlich eine Ausnahme fuer
    // **jeden** Pfad, der auf `.svg`, `.png`, `.jpg`, `.jpeg`, `.gif` oder
    // `.webp` endet. Damit entfielen dort Session-Refresh, das `401` fuer
    // API-Routen und die Karenzsperre aus Spec 14 — an einer Kante, die nach
    // Dateiendung entscheidet und nicht nach Zustaendigkeit. Ausnutzbar war es
    // nicht: Rechnungs-IDs sind UUIDs und koennen nicht auf `.png` enden, jede
    // `(app)`-Seite loest zusaetzlich selbst auf, und seit Spec 14/S3 haelt die
    // Datenbank die Sperre. Es hielt aber durch die zufaellige Form der Routen
    // statt durch eine Regel — und die naechste Route mit einem Punkt im
    // letzten Segment haette es lautlos gekippt.
    //
    // Die Dateien unter `public/` laufen jetzt mit durch. Die einzige, die
    // ueberhaupt jemand anfordert (`/pdf.worker.min.mjs`, pdf.js im
    // Import-Review), wird ausschliesslich aus einer angemeldeten Sitzung
    // geladen und kostet damit einen Auth-Roundtrip pro Aufruf — das ist der
    // Preis dafuer, dass die Kante keine Ausnahmen mehr nach Namensform macht.
    "/((?!_next/|favicon.ico).*)",
  ],
};
