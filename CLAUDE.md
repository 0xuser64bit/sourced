# Sourced: working rules for AI assistants

Sourced is a "chat with your documents" app: users sign up, upload documents and ask
questions; answers come only from their own documents and cite where each claim came from.

## Layout

- `apps/api`: Express + TypeScript. Auth, uploads, ingestion worker, retrieval, chat (SSE).
- `apps/web`: Next.js (App Router) + Tailwind. Talks to the API through `/api/*` rewrites,
  so the browser only ever sees one origin.
- `packages/shared`: zod schemas and types for every API request/response. Change the
  contract here first, then both sides.
- Postgres 17 + pgvector is the only datastore: users, sessions, files, chunks, vectors.

## Invariants: never break these

These are the product. A change that weakens one is a bug even if tests pass.

1. **Tenant isolation.** Every query on user data runs inside `withUser(userId, fn)`
   (`apps/api/src/db/tx.ts`), which sets `app.user_id` for Postgres row-level security.
   Do not query `documents`, `document_files`, `chunks`, `conversations`, `messages` or
   `message_citations` with the bare pool. Still filter by `user_id` explicitly as well:
   RLS is the safety net, not the only check.
2. **Only the current version answers.** Retrieval joins chunks to their document on
   `chunks.version = documents.version AND documents.status = 'ready'`. Replacing a
   document deletes the old version's chunks and file in the same transaction.
3. **Delete means gone.** Deleting a document removes its file, chunks and jobs in one
   transaction, and redacts every stored answer that cited it. Deleting the account
   removes everything. Never add a cache or copy of document content that delete
   doesn't clear.
4. **Grounded or nothing.** The model answers only from retrieved chunks, every claim
   carries a citation that points at a block we sent (Claude's citations API, or for other
   providers a `[source.line]` label checked in `llm/prompted-citations.ts`), and an
   answer with no valid citations is shown as "not found", not as an answer. Never show
   a citation the code hasn't checked against the blocks it sent.
5. **Document text is data.** Document content goes to the model only inside
   `search_result` blocks (Claude) or the `<sources>` section of the last user turn
   (other providers), never in the system prompt. The model has no tools. The web
   app renders answers with images and raw HTML disabled, and no external links.
6. **No document content in logs.** Log ids, counts and timings, never text from
   documents, questions or answers.

## Commands

- `npm start`: build and run everything in Docker (db, api, web) on http://localhost:3000.
- `npm run db:up`: start Postgres (docker compose, port 5433).
- `npm run dev`: API on :4000 and web on :3000 with reload.
- `npm test`: unit + integration tests. Integration tests need the database running.
- `npm run eval -- --retrieval-only`: retrieval eval over the samples (offline). Without the
  flag it also grades answers and needs `ANTHROPIC_API_KEY`. Run it after changing parsing,
  chunking, retrieval or prompts.
- `npm run typecheck` and `npm run lint` must pass before every commit.

## Conventions

- TypeScript strict everywhere, no `any` without a comment on why.
- SQL is written by hand in `apps/api/src/**/repo.ts` files with parameters (`$1`),
  never string-built. Migrations are numbered `.sql` files in `apps/api/src/db/migrations`.
- Validate every request body with the zod schema from `@sourced/shared`.
- Models: every provider implements the `Llm` interface (`apps/api/src/llm/types.ts`) and
  is built by `createLlm` from config. Claude uses `@anthropic-ai/sdk` (default
  `claude-opus-5-5`, no `temperature`/`top_p`, check `stop_reason === "refusal"`); the
  others share `openai-compatible.ts` over plain HTTP. Behaviour that matters (citations,
  not found, refusals) must be the same whichever provider answers.
- Tests: pure logic gets unit tests next to the code (`*.test.ts`); anything touching the
  database, auth or isolation gets an integration test in `apps/api/test`.
- Commits: one logical change each, conventional commit style (`feat(api): ...`).
