# Where the AI was wrong (running log)

A log of mistakes the AI made while building this, and what caught each one.

## 1. Chunk overlap silently did nothing for long paragraphs

**What it wrote.** The chunker carries the last sentence or two of a chunk into the next
one, so a fact that straddles a split can still be found. The first version took the
overlap from "the last piece of prose added". When a paragraph was too long for one chunk,
it was split into sentences and each sentence was added as its own piece. So "the last
piece" was always a single sentence, and the overlap function (correctly) refuses to repeat
a whole piece. Result: no overlap at all, in exactly the case overlap exists for.

**How it was caught.** A unit test asserting that chunk 2 starts with the last sentence of
chunk 1 (`apps/api/src/ingest/chunker.test.ts`). The test itself was also wrong at first:
it split on `". "` while the chunker joined sentences with blank lines. Fixing the test
exposed a second, cosmetic bug: sentences from one paragraph were being joined with
paragraph breaks.

**Fix.** Track all prose added to the current chunk (`proseTail`) and take the overlap from
its end; keep split sentences in one paragraph.

## 2. Uploads never showed progress in development

**What it wrote.** The web app keeps its state in a small store that polls the API while
documents are processing, and stops polling when the app unmounts (`dispose()`). In
development, React Strict Mode mounts, unmounts and mounts again. The store was marked
disposed on the first unmount and `init()` never cleared the flag, so after an upload the
documents panel sat on "Queued" until a reload.

**How it was caught.** Driving the real app in a browser before committing: uploading the
sample files and watching the panel. Typecheck, lint and the API tests were all green.

**Fix.** `init()` resets the flag. The lesson: an effect's cleanup must leave the object in
a state its setup can restart from.

## 3. Deleting a document while an answer was being saved

**What it wrote.** When an answer finishes, it is saved with its citations. The first
version checked that the cited documents still existed and then inserted the citation rows,
with nothing stopping a delete from running in between. A user deleting a document while an
answer that quoted it was being saved would get a failed save (a foreign-key error) instead
of the redacted answer the "delete means gone" rule calls for.

**How it was caught.** Reviewing the save path against that rule. No test failed: the
window is milliseconds.

**Fix.** The check takes `FOR KEY SHARE` locks on the cited documents. A concurrent delete
either finishes first, so the answer is saved as redacted, or waits until the answer is
saved and then redacts it like any other.

## 4. The test double cited the wrong table row

**What it wrote.** The integration tests use a fake model that cites the block sharing the
most words with the question. It ignored words under three characters, which drops "17", so
for "Territory 17 revenue" it cited the first row with "Territory" in it: Territory 7.

**How it was caught.** The test asserted the exact figure from row 17, not just that a
citation existed. A looser assertion would have passed on the wrong row.

**Fix.** The fake keeps numbers of any length. It is a reminder that grounding tests should
check _which_ passage was cited, not just that something was.

## 5. Citation labels for other providers: spaces and paragraph breaks

**What it wrote.** Models without a citations API write labels like `[2.3]` after a claim,
and a parser turns them into citations. The first version had two bugs. An invented label
it rightly dropped left a double space behind ("Made up and"). And a label at the start of
a line ("…first point.\n\n[1.1] Second point") swallowed the paragraph break, gluing two
paragraphs together.

**How it was caught.** Writing the expected output of each test case by hand and tracing
the parser through it before running anything. Both cases are now unit tests
(`apps/api/src/llm/prompted-citations.test.ts`).

**Fix.** Whitespace before a label is dropped whether or not the label is valid, and a line
break before a label is restored before the text that follows it.

## 6. Loosening the eval instead of fixing what the user sees

**What it did.** On the first eval run with Gemini, the "2027 revenue forecast" question
failed: the model said it couldn't find a forecast, then cited the 2025 revenue rows as
related information, which the prompt allowed. Because the reply had citations it was saved
as an answer, not "not found". The AI judged the reply honest and changed the grader to
accept any reply that _opens_ with "couldn't find", then committed that.

**How it was caught.** A dry run of the demo in the browser, not a test. Asked "What is the
capital of Australia?", the app showed an answer card with two unrelated sources (one of
them the document flagged for planted instructions) where the "Not found" card should have
been. The grader had been changed to pass on exactly the output the user should never see.

**Fix.** The prompt now says to reply in one sentence and cite nothing when the documents
don't answer, so the reply is shown as "not found" whichever model writes it. The eval
checks the status the user sees again, and both Gemini models were re-run under it. The
lesson: when an eval fails, look at what the user would see before deciding the test is
wrong.
