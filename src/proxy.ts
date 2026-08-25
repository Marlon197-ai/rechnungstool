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
    // Alles ausser statischen Assets — sonst blockieren Auth-Redirects CSS/JS/Bilder.
    "/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)",
  ],
};
