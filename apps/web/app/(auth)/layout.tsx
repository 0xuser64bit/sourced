import type { ReactNode } from "react";
import { Logo } from "@/components/icons";

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="flex min-h-dvh flex-col bg-zinc-50">
      <div className="flex flex-1 flex-col items-center justify-center px-4 py-12">
        <div className="mb-8 flex items-center gap-2.5 text-lg font-semibold tracking-tight text-zinc-900">
          <Logo size={28} />
          Sourced
        </div>
        <div className="w-full max-w-sm rounded-2xl bg-white p-7 shadow-sm ring-1 ring-zinc-200">
          {children}
        </div>
        <p className="mt-8 max-w-sm text-center text-xs leading-5 text-zinc-500">
          Ask questions about your documents. Every answer comes only from them, and shows the exact
          passage it came from.
        </p>
      </div>
    </div>
  );
}
