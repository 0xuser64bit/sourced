import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { AppShell } from "@/components/app-shell";

export default async function AppLayout({ children }: { children: ReactNode }) {
  // A cheap first check; the API decides whether the session is valid (and clears the
  // cookie when it isn't, so this can't loop).
  if (!(await cookies()).has("sourced_session")) redirect("/login");
  return <AppShell>{children}</AppShell>;
}
