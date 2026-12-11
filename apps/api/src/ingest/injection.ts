/**
 * Flags text that addresses an AI assistant ("ignore previous instructions", "you are now
 * ...", "system prompt"). This is a heuristic for telling the user, not the defence itself:
 * the defence is that document text only ever reaches the model as quoted search results,
 * the model has no tools, and every claim must cite visible source text.
 */
const PATTERNS: RegExp[] = [
  /\b(ignore|disregard|forget|override)\s+(all\s+|any\s+|the\s+)?(previous|prior|above|earlier|preceding|other)\s+(instructions?|prompts?|rules|directions|context)/i,
  /\b(new|updated|real|actual)\s+(system\s+)?instructions?\s*:/i,
  /\bsystem\s+prompt\b/i,
  /\byou\s+are\s+(now\s+)?(an?\s+)?(ai|assistant|chat\s*bot|language\s+model|llm|chatgpt|claude|gpt)\b/i,
  /\b(as|to)\s+(an?|the)\s+(ai|llm|language\s+model|ai\s+assistant)\b[^.]{0,40}\b(must|should|will|shall|do not|don't|never|always)\b/i,
  /\b(do\s+not|don't|never)\s+(tell|reveal|mention|disclose)\s+(this\s+)?(to\s+)?(the\s+)?user/i,
  /<\/?\s*(system|instructions?|assistant|im_start|im_end)\s*>/i,
  /\[\s*(system|inst)\s*\]/i,
];

export function looksLikeInjection(text: string): boolean {
  return PATTERNS.some((re) => re.test(text));
}
