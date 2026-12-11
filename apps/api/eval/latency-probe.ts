/**
 * Times one streamed answer from the configured provider: each HTTP attempt's status and
 * time to headers, time to first text, and total. Logs no request or response content.
 *
 *   npx tsx --env-file-if-exists=../../.env eval/latency-probe.ts [extra JSON body fields]
 */
import { loadConfig } from "../src/config.js";
import { OpenAiCompatibleLlm } from "../src/llm/openai-compatible.js";

const config = loadConfig({ ...process.env, DATABASE_URL: "postgres://unused" });
const s = config.llm;
if (!s || s.provider === "anthropic") throw new Error("Set an OpenAI-compatible LLM_PROVIDER.");
const extra = process.argv[2] ? (JSON.parse(process.argv[2]) as object) : {};

const t0 = performance.now();
const ms = () => Math.round(performance.now() - t0);
const timedFetch = (async (url: string | URL | Request, init?: RequestInit) => {
  const body = { ...(JSON.parse(String(init?.body)) as object), ...extra };
  const res = await fetch(url, { ...init, body: JSON.stringify(body) });
  console.log(`attempt: HTTP ${res.status} after ${ms()} ms`);
  return res;
}) as typeof fetch;

const llm = new OpenAiCompatibleLlm({
  providerName: s.label,
  baseUrl: s.baseUrl,
  model: s.model,
  fetch: timedFetch,
  ...(s.apiKey ? { apiKey: s.apiKey } : {}),
});
let first: number | null = null;
for await (const e of llm.answer({
  history: [],
  question: "How many days in advance must remote work be requested?",
  sources: [
    {
      title: "policy · version 2 · page 1",
      source: "a",
      blocks: ["Employees must request remote work at least 60 days in advance. ", "HR logs it."],
    },
  ],
})) {
  if (e.type === "text" && first === null) first = ms();
  if (e.type === "done")
    console.log(`first text ${first} ms, done ${ms()} ms, stop ${e.stopReason}`);
}
