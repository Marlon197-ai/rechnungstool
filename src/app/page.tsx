import { redirect } from "next/navigation";

// Die Shell-Bereiche liegen in der Route-Group (app); "/" ist nur der
// Einstiegspunkt und leitet auf das Dashboard.
export default function RootPage() {
  redirect("/dashboard");
}
