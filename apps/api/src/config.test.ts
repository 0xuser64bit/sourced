import { describe, expect, it } from "vitest";
import { loadConfig } from "./config.js";

const base = { DATABASE_URL: "postgres://localhost/x" };
const load = (env: Record<string, string>) => loadConfig({ ...base, ...env });

describe("model provider settings", () => {
  it("defaults to Claude, and disables answering without a key", () => {
    expect(load({ ANTHROPIC_API_KEY: "k" }).llm).toEqual({
      provider: "anthropic",
      label: "Claude",
      model: "claude-opus-5-5",
      apiKey: "k",
    });
    expect(load({}).llm).toBeNull();
  });

  it("fills in the address and default model of a preset", () => {
    expect(load({ LLM_PROVIDER: "gemini", LLM_API_KEY: "g" }).llm).toEqual({
      provider: "gemini",
      label: "Gemini",
      model: "gemini-3.5-flash-lite",
      baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai",
      apiKey: "g",
    });
    expect(load({ LLM_PROVIDER: "groq", LLM_API_KEY: "q" }).llm?.model).toBe("openai/gpt-oss-120b");
  });

  it("lets Ollama run without a key, at an address that can be overridden", () => {
    const llm = load({
      LLM_PROVIDER: "ollama",
      ANSWER_MODEL: "qwen3:8b",
      LLM_BASE_URL: "http://host.docker.internal:11434/v1",
    }).llm;
    expect(llm).toMatchObject({
      provider: "ollama",
      model: "qwen3:8b",
      baseUrl: "http://host.docker.internal:11434/v1",
      apiKey: undefined,
    });
  });

  it("requires a model for providers without a default", () => {
    expect(() => load({ LLM_PROVIDER: "openai", LLM_API_KEY: "o" })).toThrow(/ANSWER_MODEL/);
    expect(() => load({ LLM_PROVIDER: "ollama" })).toThrow(/ANSWER_MODEL/);
  });

  it("treats empty values (as docker compose passes them) as unset", () => {
    const config = load({
      LLM_PROVIDER: "",
      ANTHROPIC_API_KEY: "k",
      ANSWER_MODEL: "",
      LLM_BASE_URL: "",
    });
    expect(config.llm).toMatchObject({ provider: "anthropic", model: "claude-opus-5-5" });
  });

  it("rejects a provider it doesn't know", () => {
    expect(() => load({ LLM_PROVIDER: "skynet" })).toThrow(/LLM_PROVIDER/);
  });
});
