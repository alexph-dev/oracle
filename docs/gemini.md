# Gemini Integration

Oracle supports Gemini in two distinct ways:

1. **Gemini API mode** (`--engine api`) via `GEMINI_API_KEY`
2. **Gemini web mode** (`--engine browser`) via a signed-in Chrome profile at `gemini.google.com` (no API key required)

## Usage (API)

The `gemini` API alias now selects **Gemini 4 Carbon**. Explicit stable targets include `gemini-4-neon`, `gemini-4-hydrogen`, `gemini-3.8-flash`, `gemini-3.6-flash`, and `gemini-3.5-flash-lite`. See [models](models.md) for pricing and limits. New API IDs are rejected in web mode until their web routing is verified; use `--engine api`.

1. **Get an API Key:** Obtain a key from [Google AI Studio](https://aistudio.google.com/).
2. **Set Environment Variable:** Export the key as `GEMINI_API_KEY`.
   ```bash
   export GEMINI_API_KEY="your-google-api-key"
   ```
3. **Run Oracle:** Use the `--model` (or `-m`) flag to select Gemini.
   ```bash
   oracle --engine api --model gemini --prompt "Explain quantum entanglement"
   ```
   Use an explicit current model ID:
   ```bash
   oracle --engine api --model gemini-4-neon --prompt "..."
   ```
   Gemini 3.1 Pro is also available; Oracle dispatches it to Google's preview model id:
   ```bash
   oracle --engine api --model gemini-3.1-pro --prompt "..."
   ```
   For the lowest-cost current model:
   ```bash
   oracle --engine api --model gemini-3.5-flash-lite --prompt "..."
   ```

## Usage (Gemini web)

Neon and Carbon use the signed-in Gemini model picker and verify High thinking before sending each review. Use `--browser-manual-login-profile-dir` or set `ORACLE_NEON_PROFILE` / `ORACLE_CARBON_PROFILE` to the dedicated Chrome profile. An explicit profile takes precedence and must match the configured profile when both are set. Set the corresponding `ORACLE_NEON_ACCOUNT` / `ORACLE_CARBON_ACCOUNT` to require the signed-in account to match.

```bash
oracle --engine browser --model gemini-4-carbon --remote-chrome 127.0.0.1:9555 \
  --browser-no-focus --browser-attachments always --slug carbon-review -p "Review this design."
oracle --followup carbon-review -p "Reconsider the second option."
```

An already-running per-account Chrome provides the CDP endpoint on either host. The picker route opens an owned tab and holds an upstream tab lease. It accepts at most two concurrent new runs per profile when attached and `ORACLE_GEMINI_MAXPAR=2` is set. Use `ORACLE_GEMINI_UPLOAD=1|0|auto` to force uploads, force inline evidence, or switch to uploads over 19,000 characters. Auto mode honors `--browser-attachments always`, supports native binary uploads, bundles evidence when needed to meet the ten-file limit, and sends an oversized prompt as a text attachment alongside any evidence. The picker preserves a submitted tab if the run times out so the conversation can be recovered.

Neon and Carbon record answer extraction in `browser.extraction` in session metadata. With `--write-output`, Oracle also saves `extraction.json` beside the answer. It contains `extraction_path` (dom, code, or copy), `has_viewer_dom` (null if detection failed), and `copy_fallback` (null when no fallback was needed).

Neon, Carbon, and Argon web reviews have a 200,000-token estimated input budget. `ORACLE_GEMINI_ONLY=1` restricts CLI and MCP consultations and browser dispatch to Gemini web. Argon and the other cookie-client models use Gemini’s signed-in web requests. Argon supports `--gemini-browser-mode http` or `auto`.

Prereqs:

- Chrome installed.
- Signed into `gemini.google.com` in the Chrome profile Oracle uses (default: `Default` profile).

Examples:

```bash
# Argon through your signed-in subscription, with the browser hidden on macOS
oracle --engine browser --model gemini-4-argon --browser-manual-login \
  --browser-hide-window --slug argon-design --prompt "Review this design."

# Continue the same conversation; retains its model and browser profile
oracle --followup argon-design --browser-hide-window \
  --prompt "What is the most important change?"

# Text run
oracle --engine browser --model gemini-3.5-flash --prompt "Say OK."

# Deep Think browser run (manual-login profile recommended on macOS)
oracle --engine browser --browser-manual-login \
  --model gemini-3-deep-think \
  --prompt "Think carefully, then answer in one paragraph."

# Generate an image (writes an output file)
oracle --engine browser --model gemini-3.1-pro \
  --prompt "a cute robot holding a banana" \
  --generate-image out.jpg --aspect 1:1

# Edit an image (input via --edit-image, output via --output)
oracle --engine browser --model gemini-3.1-pro \
  --prompt "add sunglasses" \
  --edit-image in.png --output out.jpg
```

Notes:

- Cookie-client IDs include `gemini-4-argon`, `gemini-3.1-flash-lite`, `gemini-3.5-flash`, and `gemini-3.1-pro`.
- Legacy `gemini-3-pro`, `gemini-2.5-pro`, and `gemini-2.5-flash` browser names remain accepted and map to current Gemini web models.
- Argon and saved follow-ups fail if the selected model is unavailable. Other new web runs can fall back to Gemini 3.1 Flash-Lite and log the fallback in verbose mode.
- Pass `--no-gemini-fallback` to fail instead when the requested web model is unavailable.
- Saved picker follow-ups reopen the exact saved URL and reselect the model and High. Cookie-client follow-ups use the latest persisted conversation/reply/candidate IDs. They retain the effective model even if the global default is ChatGPT, reject model changes, and fail on missing metadata or a changed conversation ID. Continue from the latest child session for subsequent turns. Older sessions without these IDs and Deep Think DOM runs cannot be continued.
- Gemini web requests accept response headers up to 64 KiB automatically, including Google's large security and reporting policies; no Node options are required. These requests honor `HTTP_PROXY`, `HTTPS_PROXY`, and `NO_PROXY` (including lowercase equivalents) and Node's TLS trust configuration.
- This path runs fully in Node/TypeScript (no Python/venv dependency).
- Local MCP consultations and detached workers use the same Gemini executor as the CLI and preserve the session's saved Gemini options. The explicit model key takes precedence over ChatGPT picker labels.
- Gemini browser runs also support `--remote-host`. Upgrade both endpoints, sign into Gemini on the service host, then run `oracle --engine browser --model gemini-3.5-flash --remote-host <host:port> --remote-token <token> --prompt "Say OK."`. New runs and restarts dispatch the Gemini web executor on that host; Google cookies and browser state stay there. Host manual-login profiles and `oracle serve --browser-attach-running` are supported. Text, file attachments, YouTube prompts, thoughts, and `--no-gemini-fallback` are forwarded; image generation/editing still require a local Gemini run.
- `--browser-model-strategy` only affects ChatGPT automation; Gemini web always uses the explicit Gemini model ID.
- `gemini-3-deep-think` is browser-only for now. `--engine api` rejects it instead of silently falling back to regular Gemini Pro.
- Oracle intentionally does not expose generic `low` / `medium` / `high` Gemini aliases. Explicit IDs keep model choice, billing, and thinking-effort configuration distinct.
- If Chrome cookie extraction fails, the missing-cookie error now includes any cookie-reader warnings plus `--browser-manual-login` / `--browser-inline-cookies-file` guidance.

## Implementation details

### Gemini API adapter

- `src/oracle/gemini.ts` — adapter using `@google/genai` that returns a `ClientLike`.
  - Model IDs: `gemini-3.1-flash-lite` and `gemini-3.5-flash` use their stable API IDs; `gemini-3.1-pro` maps to `gemini-3.1-pro-preview`; legacy `gemini-3-pro` maps to `gemini-3.1-pro-preview` because its original preview retired.
  - Request mapping: `OracleRequestBody` → Gemini request; `web_search_preview` maps to Gemini search tooling.
  - Response mapping: Gemini responses → `OracleResponse`.
  - Streaming: wraps Gemini’s async iterator as `ResponseStreamLike`.
- `src/oracle/run.ts` — selects `GEMINI_API_KEY` vs `OPENAI_API_KEY` based on model prefix.
- `src/oracle/config.ts` / `src/oracle/types.ts` — model config + `ModelName`.

### Gemini web client (cookie-based)

- `src/gemini-web/models.ts` — centralizes current private web model headers, legacy aliases, and fallback selection.
- `src/gemini-web/client.ts` — talks to `gemini.google.com` and downloads generated images via authenticated `gg-dl` redirects.
- `src/gemini-web/http.ts` — uses a reusable, Gemini-only Undici dispatcher with a 64 KiB response-header limit. It does not change the global dispatcher or replay failed requests. Embedders with custom dispatcher/proxy/TLS settings can use `createGeminiWebDispatcher(options)` and pass `dispatcher` to `fetchGeminiWebResource`; an explicitly supplied dispatcher owns its header limit. Global dispatcher customizations do not configure this dedicated transport.
- `src/gemini-web/executor.ts` — browser-engine executor for Gemini (loads Chrome cookies and runs the web client).

## Testing

- Unit/regression: `pnpm vitest run tests/gemini.test.ts tests/gemini-web`
- Live (API): `ORACLE_LIVE_TEST=1 pnpm vitest run tests/live/gemini-live.test.ts`
- Live (Gemini web/cookies): `ORACLE_LIVE_TEST=1 pnpm vitest run tests/live/gemini-web-live.test.ts`

## Opt-in thinking DOM transport

The local browser executor supports `--gemini-browser-mode auto|http|dom`. Omitting it (or `auto`) selects the picker for Neon and Carbon, DOM for text-only Deep Think, and HTTP for the remaining supported web requests. `http` explicitly selects the cookie client for supported models. HTTP errors never trigger DOM fallback.

For experimental, text-only Extended Thinking UI automation, use:

```bash
oracle --engine browser --model gemini-3.1-pro --gemini-browser-mode dom -p "Review this design"
```

The upstream thinking transport supports `gemini-3.1-pro` (including its legacy Pro aliases) and `gemini-3-deep-think`. It requires a uniquely matching, visible, enabled mode control and a matching active mode before sending the prompt. Titles, accessible labels, test IDs, and the descriptions “Complex Problem Solving” and “Max Parallel Reasoning” are recognized. Missing, ambiguous, or wrong-mode evidence aborts; Oracle does not switch to HTTP. This observes UI mode labels, not backend model identity.

DOM mode rejects file attachments, image generation/editing, and `--remote-host`; use an explicit HTTP run for those operations. Text inlined into the prompt is supported. The transport choice is saved with sessions and reused by restart. The new Extended Thinking route is qualified against synthetic fixtures only; signed-in Gemini layouts and account eligibility have not been live-qualified. Keep using HTTP unless you deliberately opt into this experimental route.
