import { citationMarker, type Citation } from "@sourced/shared";
import type { AnswerEvent } from "../llm/types.js";
import type { RetrievedChunk } from "../retrieval/search.js";
import { citedText, type CitableBlock } from "./citations.js";

export interface Source {
  chunk: RetrievedChunk;
  blocks: CitableBlock[];
}

export interface BuiltCitation extends Citation {
  /** Null once the chunk is gone (its document has a newer version). */
  chunkId: string | null;
}

export type Emission = { type: "text"; text: string } | { type: "citation"; citation: Citation };

/**
 * Assembles the streamed answer into Markdown with citation markers (⟦c1⟧) placed right
 * after the text each citation supports, and numbers sources 1, 2, 3 in order of first use.
 *
 * Trailing whitespace of each block is held back until the next text arrives, so a marker
 * lands after "...30 days." and not after the line break that follows it.
 */
export class AnswerBuilder {
  private content = "";
  private heldWhitespace = "";
  private readonly blockSources = new Map<number, Set<number>>();
  private readonly numberOf = new Map<number, number>();
  private readonly ranges = new Map<number, [number, number][]>();

  constructor(private readonly sources: Source[]) {}

  handle(event: AnswerEvent): Emission[] {
    switch (event.type) {
      case "text": {
        const text = this.heldWhitespace + event.text;
        const trailing = /\s*$/.exec(text)![0];
        this.heldWhitespace = trailing;
        const visible = text.slice(0, text.length - trailing.length);
        this.content += visible;
        return visible ? [{ type: "text", text: visible }] : [];
      }
      case "citation": {
        const source = this.sources[event.source];
        if (!source) return []; // never trust an index we didn't hand out
        const out: Emission[] = [];
        if (!this.numberOf.has(event.source)) {
          this.numberOf.set(event.source, this.numberOf.size + 1);
          this.ranges.set(event.source, []);
        }
        this.ranges.get(event.source)!.push([event.start, event.end]);
        if (!this.blockSources.has(event.block)) this.blockSources.set(event.block, new Set());
        const isNew = !this.blockSources.get(event.block)!.has(event.source);
        this.blockSources.get(event.block)!.add(event.source);
        if (isNew) out.push({ type: "citation", citation: this.citation(event.source) });
        return out;
      }
      case "block_stop": {
        const sources = this.blockSources.get(event.block);
        if (!sources || sources.size === 0) return [];
        const markers = [...sources]
          .map((s) => this.numberOf.get(s)!)
          .sort((a, b) => a - b)
          .map(citationMarker)
          .join("");
        this.content += markers;
        return [{ type: "text", text: markers }];
      }
      case "done":
        return [];
    }
  }

  private citation(sourceIndex: number): BuiltCitation {
    const { chunk, blocks } = this.sources[sourceIndex]!;
    return {
      number: this.numberOf.get(sourceIndex)!,
      chunkId: chunk.id,
      documentId: chunk.documentId,
      documentTitle: chunk.documentTitle,
      version: chunk.version,
      currentVersion: chunk.version,
      pageStart: chunk.pageStart,
      pageEnd: chunk.pageEnd,
      heading: chunk.heading,
      citedText: citedText(blocks, this.ranges.get(sourceIndex) ?? []),
      flagged: chunk.flagged,
      mimeType: chunk.mimeType,
    };
  }

  get text(): string {
    return this.content.trim();
  }

  citations(): BuiltCitation[] {
    return [...this.numberOf.keys()]
      .map((s) => this.citation(s))
      .sort((a, b) => a.number - b.number);
  }
}
