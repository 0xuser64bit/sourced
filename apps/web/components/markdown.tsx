"use client";

import { useMemo } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { CITATION_MARKER_RE, type Citation } from "@sourced/shared";
import { citationLabel } from "@/lib/format";

interface MdNode {
  type: string;
  value?: string;
  children?: MdNode[];
  data?: Record<string, unknown>;
}

/** Turns ⟦c2⟧ markers into citation nodes, rendered as <sup data-cite="2">. */
function remarkCitations() {
  const split = (value: string): MdNode[] => {
    const out: MdNode[] = [];
    let last = 0;
    for (const match of value.matchAll(new RegExp(CITATION_MARKER_RE.source, "g"))) {
      if (match.index > last) out.push({ type: "text", value: value.slice(last, match.index) });
      out.push({
        type: "citationRef",
        data: { hName: "sup", hProperties: { dataCite: match[1] } },
        children: [],
      });
      last = match.index + match[0].length;
    }
    if (last < value.length) out.push({ type: "text", value: value.slice(last) });
    return out;
  };
  const visit = (node: MdNode) => {
    if (!node.children) return;
    node.children = node.children.flatMap((child) => {
      if (child.type === "text" && child.value?.includes("⟦c")) return split(child.value);
      visit(child);
      return [child];
    });
  };
  return (tree: MdNode) => visit(tree);
}

export function CitationChip({
  citation,
  number,
  onOpen,
}: {
  citation: Citation | undefined;
  number: number;
  onOpen?: (c: Citation) => void;
}) {
  if (!citation) {
    return (
      <span className="mx-0.5 inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-md bg-zinc-100 px-1 align-[1px] text-[11px] font-semibold text-zinc-400">
        {number}
      </span>
    );
  }
  return (
    <span className="group relative inline-block align-[1px]">
      <button
        type="button"
        onClick={() => onOpen?.(citation)}
        aria-label={`Source ${number}: ${citationLabel(citation)}`}
        className="mx-0.5 inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-md bg-zinc-100 px-1 text-[11px] font-semibold tabular-nums leading-none text-zinc-600 ring-1 ring-inset ring-zinc-200 transition-colors hover:bg-mark hover:text-zinc-900 hover:ring-amber-300"
      >
        {number}
      </button>
      <span
        role="tooltip"
        className="pointer-events-none absolute bottom-full left-1/2 z-20 mb-2 hidden w-72 -translate-x-1/2 rounded-lg bg-ink p-3 text-left text-xs leading-5 font-normal text-zinc-100 shadow-xl group-hover:block group-focus-within:block"
      >
        <span className="block font-medium text-white">{citationLabel(citation)}</span>
        <span className="mt-1 line-clamp-4 block whitespace-pre-line text-zinc-300">
          {citation.citedText}
        </span>
      </span>
    </span>
  );
}

/**
 * Renders model output and document text safely: no raw HTML, no images, and links shown
 * as plain text (nothing in an answer can send the user, or their data, elsewhere).
 */
export function Markdown({
  text,
  citations = [],
  onOpenCitation,
  className = "prose-answer",
}: {
  text: string;
  citations?: Citation[];
  onOpenCitation?: (c: Citation) => void;
  className?: string;
}) {
  const components = useMemo<Components>(
    () => ({
      a: ({ children }) => (
        <span className="underline decoration-zinc-300 underline-offset-2">{children}</span>
      ),
      img: () => null,
      sup: ({ children, ...props }) => {
        const cite = (props as Record<string, unknown>)["data-cite"];
        if (cite === undefined) return <sup>{children}</sup>;
        const number = Number(cite);
        return (
          <CitationChip
            number={number}
            citation={citations.find((c) => c.number === number)}
            onOpen={onOpenCitation}
          />
        );
      },
    }),
    [citations, onOpenCitation],
  );

  return (
    <div className={className}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm, remarkCitations]}
        components={components}
        skipHtml
        disallowedElements={["img", "script", "style", "iframe"]}
        unwrapDisallowed={false}
        urlTransform={() => ""}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
