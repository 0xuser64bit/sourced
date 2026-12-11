import type { AnswerEvent, SourceInput } from "./types.js";

/**
 * Citations for models that have no citations API.
 *
 * Each retrieved chunk is sent as numbered lines ([2.3] = source 2, line 3), one line per
 * sentence or table row, the same blocks Claude's citations point at. The model writes those
 * labels after each claim. CitationParser turns the streamed text back into the events
 * Claude's citations produce, so everything downstream (markers, the sources list, "not
 * found" for an answer with no citations) works the same for every provider.
 *
 * The labels are checked against what was sent: one that doesn't name a real line is never
 * shown as a citation.
 */

/** Keeps document text from closing or faking the <sources> wrapper. */
const neutralize = (text: string) => text.replace(/<(\/?)(sources?)\b/gi, "‹$1$2");

export function formatSources(sources: SourceInput[]): string {
  const parts = sources.map((s, i) => {
    const lines = s.blocks.map(
      (block, j) => `[${i + 1}.${j + 1}] ${neutralize(block.replace(/\s+/g, " ").trim())}`,
    );
    return `<source id="${i + 1}" title=${JSON.stringify(neutralize(s.title))}>\n${lines.join("\n")}\n</source>`;
  });
  return `<sources>\n${parts.join("\n\n")}\n</sources>`;
}

/** One reference: "2.3", "2.3-5", "2.3-2.5", or a whole source: "2". */
const REF = String.raw`\d{1,3}(?:\.\d{1,3}(?:\s*[-–]\s*(?:\d{1,3}\.)?\d{1,3})?)?`;
const MARKER = new RegExp(String.raw`^\[\s*(${REF}(?:\s*[,;]\s*${REF})*)\s*\]`);
/** Text that could still turn into a marker once more of the stream arrives. */
const MAYBE_MARKER = /^\[[\d.,;\s\-–]*$/;
const REF_PARTS = /^(\d{1,3})(?:\.(\d{1,3})(?:\s*[-–]\s*(?:(\d{1,3})\.)?(\d{1,3}))?)?$/;
/** A run longer than this is not a citation of a passage. */
const MAX_RANGE = 12;

interface Ref {
  source: number;
  start: number;
  end: number;
}

export class CitationParser {
  /** Stream text that may be the start of a marker. */
  private pending = "";
  /** Trailing whitespace, dropped if a marker follows so the marker hugs its text. */
  private heldSpace = "";
  /** A line break that preceded a marker, restored before the next text. */
  private carry = "";
  private block = 0;
  /** The current block has citations, so new text starts a new block. */
  private cited = false;

  constructor(private readonly sources: SourceInput[]) {}

  push(text: string): AnswerEvent[] {
    this.pending += text;
    return this.drain(false);
  }

  end(): AnswerEvent[] {
    const out = this.drain(true);
    if (this.cited) out.push({ type: "block_stop", block: this.block });
    this.cited = false;
    return out;
  }

  private drain(final: boolean): AnswerEvent[] {
    const out: AnswerEvent[] = [];
    while (this.pending) {
      const open = this.pending.indexOf("[");
      if (open === -1) {
        this.text(this.pending, out);
        this.pending = "";
        break;
      }
      if (open > 0) {
        this.text(this.pending.slice(0, open), out);
        this.pending = this.pending.slice(open);
      }
      const match = MARKER.exec(this.pending);
      if (match) {
        this.marker(match[0], match[1]!, out);
        this.pending = this.pending.slice(match[0].length);
        continue;
      }
      if (!final && MAYBE_MARKER.test(this.pending) && this.pending.length < 64) break;
      this.text("[", out);
      this.pending = this.pending.slice(1);
    }
    return out;
  }

  private text(text: string, out: AnswerEvent[]) {
    if (!text) return;
    let combined = this.heldSpace + text;
    if (this.carry) {
      combined = this.carry + combined.replace(/^[ \t]+/, "");
      this.carry = "";
    }
    const trailing = /\s*$/.exec(combined)![0];
    const body = combined.slice(0, combined.length - trailing.length);
    this.heldSpace = trailing;
    if (!body) return;
    if (this.cited) {
      out.push({ type: "block_stop", block: this.block });
      this.block++;
      this.cited = false;
    }
    out.push({ type: "text", block: this.block, text: body });
  }

  private marker(raw: string, inner: string, out: AnswerEvent[]) {
    const tokens = inner.split(/\s*[,;]\s*/);
    const refs = tokens.map((t) => this.resolve(t.trim()));
    const valid = refs.filter((r): r is Ref => r !== null);

    // "[3]" in prose that names no source is text, not a citation.
    if (valid.length === 0 && tokens.every((t) => /^\d+$/.test(t.trim()))) {
      this.text(raw, out);
      return;
    }
    // The marker attaches to the text before it: drop the space in between, but keep a
    // paragraph break that came before a marker starting a new line.
    if (/\n/.test(this.heldSpace)) this.carry = this.heldSpace;
    this.heldSpace = "";
    // A dotted label that names no line we sent is an invented citation: never shown.
    for (const ref of valid) {
      out.push({ type: "citation", block: this.block, ...ref });
    }
    if (valid.length > 0) this.cited = true;
  }

  private resolve(token: string): Ref | null {
    const m = REF_PARTS.exec(token);
    if (!m) return null;
    const sourceNumber = Number(m[1]);
    const source = this.sources[sourceNumber - 1];
    if (!source || source.blocks.length === 0) return null;
    if (m[2] === undefined) {
      // A bare source number cites the whole passage.
      return { source: sourceNumber - 1, start: 0, end: source.blocks.length };
    }
    if (m[3] !== undefined && Number(m[3]) !== sourceNumber) return null; // [1.2-3.4]
    const first = Number(m[2]);
    const last = m[4] !== undefined ? Number(m[4]) : first;
    const [lo, hi] = first <= last ? [first, last] : [last, first];
    if (lo < 1 || hi > source.blocks.length || hi - lo >= MAX_RANGE) return null;
    return { source: sourceNumber - 1, start: lo - 1, end: hi };
  }
}

/**
 * Hides a leading <think>…</think> section, which some open models (served by Ollama, for
 * example) write before their answer.
 */
export class ThinkFilter {
  private state: "start" | "thinking" | "answer" = "start";
  private buffer = "";

  push(text: string): string {
    if (this.state === "answer") return text;
    this.buffer += text;
    if (this.state === "start") {
      const head = this.buffer.trimStart();
      if ("<think>".startsWith(head)) return ""; // not enough yet to tell
      if (!head.startsWith("<think>")) {
        this.state = "answer";
        const out = this.buffer;
        this.buffer = "";
        return out;
      }
      this.state = "thinking";
      this.buffer = head.slice("<think>".length);
    }
    const close = this.buffer.indexOf("</think>");
    if (close === -1) {
      this.buffer = this.buffer.slice(-"</think>".length);
      return "";
    }
    this.state = "answer";
    const out = this.buffer.slice(close + "</think>".length).trimStart();
    this.buffer = "";
    return out;
  }

  end(): string {
    const out = this.state === "start" ? this.buffer : "";
    this.buffer = "";
    return out;
  }
}

/** Removes a <think> section from a complete (non-streamed) reply. */
export const stripThinking = (text: string) => text.replace(/^\s*<think>[\s\S]*?<\/think>/, "");
