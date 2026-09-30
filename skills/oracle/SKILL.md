---
name: oracle
description: "Use when Alex explicitly asks for Oracle or when the active AGENTS.md escalation gate requires an external GPT-PRO review."
---

# Oracle GPT-PRO Review

Oracle packages a canonical evidence packet and sends it to the GPT-PRO
reviewer. The active `AGENTS.md` owns the escalation gate. This skill owns the
packet, CLI execution, continuation, and result verification.

## Routing contract

- Oracle means `GPT-6 Astra` through `gpt-6-pro`, selecting ChatGPT's `Latest`
  model with the separate `Pro` effort.
- Run the standalone Oracle CLI through its configured dedicated ChatGPT browser
  identity: `browser.manualLoginProfileDir=~/.oracle/browser-profile` in
  `~/.oracle/config.json` plus the CLI-enforced `Default` Chrome subprofile.
  Oracle owns launching and reusing that signed-in root plus subprofile; window
  count is not profile identity. For a new live launch, verify session/runtime
  metadata resolves that root and the Chrome process includes both
  `--user-data-dir` and `--profile-directory=Default`.
- For new reviews, use the command below without `--browser-attach-running` or
  `--remote-chrome` overrides unless Alex explicitly requests a different browser.
  If the dedicated profile is unavailable or logged out, recover that profile or
  report its specific blocker; do not switch to Alex's personal Brave session.
- A request naming another model or reviewer uses its direct route outside
  Oracle.
- A paid API run is a separate exception. Run it only after Alex explicitly
  approves that specific invocation and set `ORACLE_ALLOW_API=1`.
- Treat every review as advisory. Verify its claims against primary sources,
  runtime evidence, and tests before acting on it.

## Canonical evidence packet

Build one revision containing:

1. Alex's objective and question verbatim.
2. Decision-bearing source messages and the exact question or proposal that
   preceded each reply, in chronological order with timestamps and provenance.
3. Primary-source extracts, runtime facts, links, and relevant file paths or
   hashes.
4. Separate sections for known facts, unknowns, Alex's hypotheses, agent
   inferences, and options discussed but not approved.

Preserve raw decision-bearing evidence instead of replacing it with a summary.
When the input limit prevents full inclusion, retain the decisive excerpts and
add a provenance manifest that identifies every material omission.

For an independent blind review, omit prior agent and reviewer conclusions while
keeping the same raw evidence and question.

## Run

1. Select the smallest file set that still contains the truth.
2. Preview the packet and file report:

   ```bash
   oracle --dry-run summary --files-report \
     -p "<task>" --file "src/**"
   ```

3. Run the canonical reviewer:

   ```bash
   oracle --engine browser --model gpt-6-pro \
     --browser-thinking-time pro \
     -p "<task>" --file "src/**"
   ```

4. Record the resumable session ID. Allow up to 10 minutes for a normal Pro
   review and preserve session persistence.
5. Verify the saved session shows all of the following:

   - `requestedModel=Latest`
   - `resolvedLabel=Latest`
   - `verified=true`
   - `browser.config.thinkingTime=pro`
   - log line `[browser] Thinking time: Pro`

6. Accept the consultation only after a readable, substantive answer arrives
   against the latest packet revision.
7. Compare the advice with source evidence and tests. Apply only conclusions
   that survive that check.

## Continuation and recovery

When material evidence arrives after the review starts:

1. Append the exact evidence delta and its preceding question or proposal to the
   canonical packet.
2. Mark earlier advice stale.
3. Continue the same saved session:

   ```bash
   oracle --followup <session-id|response-id> \
     -p "<verbatim evidence delta and changed question>"
   ```

Start a new session only when continuation is technically unavailable or Alex
explicitly requests an independent blind review.

Continue existing reviews in their recorded browser and conversation; the
dedicated-profile default applies to new reviews, not migrations of active ones.
A ChatGPT conversation id belongs to the account that created it. Read the
session's `meta.json` (`manualLoginProfileDir` or `remoteChrome`) and continue
through that same profile. Passing `--chatgpt-url https://chatgpt.com/c/<id>`
through a browser signed into another account silently opens a new empty chat,
so the reviewer answers without the packet. After a follow-up, confirm the tab
shows the earlier turns. If the recorded profile can no longer run Pro, keep Pro
and start a new session in a Pro-capable profile with the full canonical packet
plus the latest delta; do not lower the effort to stay in the old conversation.

If a run detaches or times out, inspect and reattach to the stored session with
`oracle status` and `oracle session <id> --render`. Do not start a duplicate.

Model selection, tool exit status, or browser process text alone is not a review
result. Failure to verify both Astra (Latest) and Pro makes the run invalid.

Smoke tests of Oracle itself (updates, login, follow-up plumbing) are not
reviews: run them with `--browser-thinking-time light` to save Pro quota, and
use at most one Pro run only when the Pro selection path itself changed.

## File and secret safety

- Use repeated `--file` arguments for files, directories, globs, and exclusions.
- Check bundle size with `--files-report` before a live run.
- Keep the packet within the current Oracle input limit.
- Exclude `.env` files, credentials, private keys, auth tokens, and unrelated
  customer data.
- Run `oracle --help --verbose` when current CLI syntax or limits are uncertain.

## Completion criterion

The review is complete only when the latest evidence revision has a substantive
GPT-6 Astra Pro answer, model and effort verification is preserved with the
session ID, and the advice has been checked against the task's authoritative
sources and tests.
