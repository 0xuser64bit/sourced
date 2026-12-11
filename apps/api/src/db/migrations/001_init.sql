-- Sourced schema. One database holds accounts, files, chunks and vectors, so a version
-- swap or a delete is a single transaction: there is no second store to fall out of sync.

CREATE EXTENSION IF NOT EXISTS vector;

-- ---------------------------------------------------------------------------
-- Accounts
-- ---------------------------------------------------------------------------

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL,
  password_hash text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_key ON users (lower(email));

-- Only a SHA-256 of the session token is stored, so a database leak does not leak sessions.
CREATE TABLE sessions (
  token_hash   bytea PRIMARY KEY,
  user_id      uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  created_at   timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  expires_at   timestamptz NOT NULL
);
CREATE INDEX sessions_user_id_idx ON sessions (user_id);

-- ---------------------------------------------------------------------------
-- Documents. A document has exactly one live version; uploading a new version
-- replaces the file and chunks and bumps `version`.
-- ---------------------------------------------------------------------------

CREATE TABLE documents (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id            uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  title              text NOT NULL,
  filename           text NOT NULL,
  mime_type          text NOT NULL,
  size_bytes         integer NOT NULL,
  sha256             bytea NOT NULL,
  version            integer NOT NULL DEFAULT 1,
  status             text NOT NULL DEFAULT 'queued'
                       CHECK (status IN ('queued', 'processing', 'ready', 'failed')),
  error              text,
  page_count         integer,
  chunk_count        integer NOT NULL DEFAULT 0,
  progress           jsonb,
  warnings           jsonb NOT NULL DEFAULT '[]',
  overview           jsonb,
  created_at         timestamptz NOT NULL DEFAULT now(),
  version_created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX documents_user_id_idx ON documents (user_id, created_at DESC);

CREATE TABLE document_files (
  document_id uuid PRIMARY KEY REFERENCES documents (id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  version     integer NOT NULL,
  data        bytea NOT NULL
);
-- PDFs and DOCX files are already compressed; don't spend CPU trying again.
ALTER TABLE document_files ALTER COLUMN data SET STORAGE EXTERNAL;

CREATE TABLE chunks (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  document_id uuid NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
  version     integer NOT NULL,
  ordinal     integer NOT NULL,
  page_start  integer,
  page_end    integer,
  heading     text,
  content     text NOT NULL,
  -- true when the chunk contains text that looks like instructions to an AI assistant
  flagged     boolean NOT NULL DEFAULT false,
  embedding   vector(384) NOT NULL,
  tsv         tsvector GENERATED ALWAYS AS
                (to_tsvector('english', coalesce(heading, '') || ' ' || content)) STORED
);
-- Vector search is an exact scan over one user's current chunks (filtered by this index),
-- which is fast and exact at per-user scale. See README for when to add HNSW.
CREATE INDEX chunks_user_document_idx ON chunks (user_id, document_id, version);
CREATE INDEX chunks_tsv_idx ON chunks USING gin (tsv);

-- Background ingestion queue. Holds ids only, never content.
CREATE TABLE ingest_jobs (
  id          bigserial PRIMARY KEY,
  document_id uuid NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  version     integer NOT NULL,
  attempts    integer NOT NULL DEFAULT 0,
  run_after   timestamptz NOT NULL DEFAULT now(),
  locked_at   timestamptz,
  last_error  text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ingest_jobs_pending_idx ON ingest_jobs (run_after) WHERE locked_at IS NULL;

-- ---------------------------------------------------------------------------
-- Conversations
-- ---------------------------------------------------------------------------

CREATE TABLE conversations (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id    uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  title      text NOT NULL DEFAULT 'New chat',
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX conversations_user_idx ON conversations (user_id, updated_at DESC);

CREATE TABLE messages (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES conversations (id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  role            text NOT NULL CHECK (role IN ('user', 'assistant')),
  content         text NOT NULL,
  status          text NOT NULL DEFAULT 'complete'
                    CHECK (status IN ('complete', 'not_found', 'error', 'redacted')),
  model           text,
  input_tokens    integer,
  output_tokens   integer,
  created_at      timestamptz NOT NULL DEFAULT clock_timestamp()
);
CREATE INDEX messages_conversation_idx ON messages (conversation_id, created_at);

-- One row per numbered citation in an answer. Deleting the document deletes these rows
-- (the answer text itself is redacted by the delete in the same transaction). Replacing
-- the document keeps them, pointing at the old version, so the UI can say "outdated".
CREATE TABLE message_citations (
  message_id     uuid NOT NULL REFERENCES messages (id) ON DELETE CASCADE,
  user_id        uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  number         integer NOT NULL,
  document_id    uuid NOT NULL REFERENCES documents (id) ON DELETE CASCADE,
  document_title text NOT NULL,
  version        integer NOT NULL,
  chunk_id       uuid REFERENCES chunks (id) ON DELETE SET NULL,
  page_start     integer,
  page_end       integer,
  heading        text,
  cited_text     text NOT NULL,
  flagged        boolean NOT NULL DEFAULT false,
  PRIMARY KEY (message_id, number)
);
CREATE INDEX message_citations_document_idx ON message_citations (document_id);

-- ---------------------------------------------------------------------------
-- Row-level security: the database enforces tenant isolation for every table holding
-- user data. The API sets app.user_id per transaction (see src/db/tx.ts). FORCE makes
-- the policies apply to the table owner too, which is the role the API connects as.
-- ---------------------------------------------------------------------------

CREATE FUNCTION app_current_user_id() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT NULLIF(current_setting('app.user_id', true), '')::uuid $$;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'documents', 'document_files', 'chunks', 'conversations', 'messages', 'message_citations'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
         USING (user_id = app_current_user_id())
         WITH CHECK (user_id = app_current_user_id())',
      t
    );
  END LOOP;
END
$$;
