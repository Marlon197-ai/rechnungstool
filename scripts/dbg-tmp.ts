import { loadEnv } from "./load-env";

loadEnv();

const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "";
const key = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ?? "";

console.log(`URL: ${url}`);
console.log(`Key: ${key.slice(0, 12)}… (${key.length} Zeichen)`);
