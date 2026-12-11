"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useApp, useStore } from "@/lib/store";
import { CheckIcon, ChevronDownIcon } from "./icons";

/** Chooses which documents questions are answered from. */
export function ScopePicker() {
  const store = useStore();
  const scope = useApp((s) => s.scope);
  const documents = useApp((s) => s.documents);
  const ready = useMemo(() => (documents ?? []).filter((d) => d.status === "ready"), [documents]);
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | KeyboardEvent) => {
      if (
        e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node)
      ) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);

  if (ready.length < 2 && scope.length === 0) return null;

  const label =
    scope.length === 0
      ? "All documents"
      : scope.length === 1
        ? (ready.find((d) => d.id === scope[0])?.title ?? "1 document")
        : `${scope.length} documents`;

  const toggle = (id: string) =>
    store.setScope(scope.includes(id) ? scope.filter((s) => s !== id) : [...scope, id]);

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-haspopup="true"
        className={`inline-flex max-w-40 items-center whitespace-nowrap sm:max-w-56 gap-1.5 rounded-lg px-2.5 py-1.5 text-[13px] ring-1 ring-inset transition ${
          scope.length
            ? "bg-mark-soft text-amber-900 ring-amber-200"
            : "text-zinc-600 ring-zinc-200 hover:bg-zinc-50"
        }`}
      >
        <span className="hidden text-zinc-500 sm:inline">Searching</span>
        <span className="truncate font-medium">{label}</span>
        <ChevronDownIcon size={14} className="shrink-0" />
      </button>
      {open && (
        <div className="absolute right-0 z-30 mt-1.5 w-72 rounded-xl border border-zinc-200 bg-white p-1.5 shadow-xl">
          <button
            type="button"
            onClick={() => {
              store.setScope([]);
              setOpen(false);
            }}
            className="flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-sm hover:bg-zinc-50"
          >
            <span className="flex size-4 items-center justify-center">
              {scope.length === 0 && <CheckIcon size={14} />}
            </span>
            All documents
          </button>
          <div className="my-1 border-t border-zinc-100" />
          <div className="max-h-72 overflow-y-auto">
            {ready.map((d) => (
              <label
                key={d.id}
                className="flex cursor-pointer items-center gap-2 rounded-lg px-2.5 py-2 text-sm hover:bg-zinc-50"
              >
                <input
                  type="checkbox"
                  checked={scope.includes(d.id)}
                  onChange={() => toggle(d.id)}
                  className="size-4 accent-zinc-900"
                />
                <span className="truncate">{d.title}</span>
              </label>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
