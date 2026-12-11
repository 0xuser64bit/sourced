"use client";

import { useEffect, useRef, useState } from "react";
import { ACCEPTED_EXTENSIONS } from "@sourced/shared";
import { useApp, useStore } from "@/lib/store";
import { Button, Dialog } from "./dialog";
import { UploadIcon } from "./icons";

const ACCEPT = ACCEPTED_EXTENSIONS.join(",");

/** A button that opens the file picker. With `onFile`, picks one file for that purpose. */
export function UploadButton({
  label = "Upload",
  variant = "secondary",
  size = "md",
  onFile,
  icon = true,
}: {
  label?: string;
  variant?: "primary" | "secondary" | "ghost";
  size?: "sm" | "md";
  onFile?: (file: File) => void;
  icon?: boolean;
}) {
  const store = useStore();
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <Button variant={variant} size={size} onClick={() => input.current?.click()}>
        {icon && <UploadIcon size={size === "sm" ? 14 : 16} />}
        {label}
      </Button>
      <input
        ref={input}
        type="file"
        accept={ACCEPT}
        multiple={!onFile}
        className="hidden"
        onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = "";
          if (onFile) {
            if (files[0]) onFile(files[0]);
          } else if (files.length) {
            void store.upload(files);
          }
        }}
      />
    </>
  );
}

/** Lets files be dropped anywhere in the app. */
export function DropOverlay() {
  const store = useStore();
  const [active, setActive] = useState(false);

  useEffect(() => {
    let depth = 0;
    const hasFiles = (e: DragEvent) => e.dataTransfer?.types.includes("Files") ?? false;
    const enter = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth++;
      setActive(true);
    };
    const leave = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      depth = Math.max(0, depth - 1);
      if (depth === 0) setActive(false);
    };
    const over = (e: DragEvent) => {
      if (hasFiles(e)) e.preventDefault();
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setActive(false);
      const files = [...(e.dataTransfer?.files ?? [])];
      if (files.length) void store.upload(files);
    };
    window.addEventListener("dragenter", enter);
    window.addEventListener("dragleave", leave);
    window.addEventListener("dragover", over);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("dragenter", enter);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("dragover", over);
      window.removeEventListener("drop", drop);
    };
  }, [store]);

  if (!active) return null;
  return (
    <div className="pointer-events-none fixed inset-0 z-50 flex items-center justify-center bg-zinc-900/30 p-6 backdrop-blur-[2px]">
      <div className="rounded-2xl border-2 border-dashed border-amber-300 bg-white px-10 py-8 text-center shadow-2xl">
        <UploadIcon size={28} className="mx-auto text-amber-600" />
        <p className="mt-3 font-medium text-zinc-900">Drop to upload</p>
        <p className="mt-1 text-sm text-zinc-500">PDF, Word, Markdown or text · up to 25 MB</p>
      </div>
    </div>
  );
}

/** Asked when an upload has the same name as an existing document. */
export function ConflictDialog() {
  const store = useStore();
  const conflict = useApp((s) => s.conflicts[0]);
  return (
    <Dialog
      open={Boolean(conflict)}
      onClose={() => void store.resolveConflict("cancel")}
      title="Is this a new version?"
    >
      {conflict && (
        <div className="px-5 py-4">
          <p className="text-sm leading-6 text-zinc-600">
            You already have a document called{" "}
            <strong className="font-medium text-zinc-900">
              “{conflict.conflict.existing.title}”
            </strong>{" "}
            (version {conflict.conflict.existing.version}). If{" "}
            <span className="font-medium text-zinc-900">{conflict.file.name}</span> replaces it,
            answers will use only the new version from now on, and the old one is deleted.
          </p>
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <Button onClick={() => void store.resolveConflict("cancel")}>Cancel</Button>
            <Button onClick={() => void store.resolveConflict("both")}>Keep both</Button>
            <Button variant="primary" onClick={() => void store.resolveConflict("version")}>
              Replace with new version
            </Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
