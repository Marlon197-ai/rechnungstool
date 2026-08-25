import { createBrowserClient } from "@supabase/ssr";
import type { Database } from "@/lib/supabase/types";

// Browser-Client fuer Client Components. Nutzt ausschliesslich den publishable
// Key — nie der Service-Role-Key (rules/security.md).
//
// ACHTUNG: derzeit von nichts importiert — und in diesem Zustand auch nicht
// funktionsfaehig. Das Auth-Cookie ist `httpOnly` (lib/supabase/cookie-options),
// der Browser-Client kaeme also an keine Session. Wer ihn wieder braucht, muss
// diese Entscheidung zuerst dort aufloesen.
export function createClient() {
  return createBrowserClient<Database>(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
  );
}
