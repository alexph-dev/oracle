import path from "node:path";
import type { BrowserRunOptions, BrowserRunResult } from "../browser/types.js";
import { acquireProfileRunLock } from "../browser/profileState.js";
import { delay } from "../browser/utils.js";
import { geminiDeepThinkDomProvider as geminiComposer } from "../browser/providers/index.js";
import { openGeminiBrowserSession } from "./browserSessionManager.js";

const conversation = /^https:\/\/gemini\.google\.com\/app\/[a-f0-9]+$/;
const picker = 'button[data-test-id="bard-mode-menu-button"]';

/**
 * Gemini 4 models reached through the signed-in Gemini web picker, keyed by Oracle model.
 * Each has its own account lane (ORACLE_<NAME>_PROFILE / ORACLE_<NAME>_ACCOUNT): plans differ per account.
 */
const PICKER_MODELS = { "gemini-4-neon": "Neon", "gemini-4-carbon": "Carbon" } as const;
type PickerModel = keyof typeof PICKER_MODELS;

export async function runNeonBrowser(options: BrowserRunOptions): Promise<BrowserRunResult> {
  const started = Date.now();
  const model: PickerModel =
    options.model === "gemini-4-carbon" ? "gemini-4-carbon" : "gemini-4-neon";
  const lane = PICKER_MODELS[model].toUpperCase();
  const resume = options.config?.resumeConversationUrl;
  if (resume && !conversation.test(resume)) throw new Error("Invalid Gemini conversation URL.");
  const profile = options.config?.manualLoginProfileDir;
  if (
    !profile ||
    (process.env[`ORACLE_${lane}_PROFILE`] && profile !== process.env[`ORACLE_${lane}_PROFILE`])
  ) {
    throw new Error(`Select the dedicated ${PICKER_MODELS[model]} browser profile.`);
  }
  const lock = await acquireProfileRunLock(profile, {
    timeoutMs: options.config?.timeoutMs || 600_000,
    signal: options.signal,
    sessionId: options.sessionId,
  });
  try {
    return await runInProfile(options, started, model, resume);
  } finally {
    await lock?.release();
  }
}

async function runInProfile(
  options: BrowserRunOptions,
  started: number,
  model: PickerModel,
  resume?: string | null,
): Promise<BrowserRunResult> {
  const name = PICKER_MODELS[model];
  const session = await openGeminiBrowserSession({
    browserConfig: options.config,
    keepBrowserDefault: false,
    purpose: `Gemini 4 ${name} review`,
    log: options.log,
  });
  const { Page, Runtime, Emulation, DOM } = session.client;
  const evaluate = async <T>(expression: string): Promise<T> => {
    const reply = await Runtime.evaluate({ expression, returnByValue: true });
    if (reply.exceptionDetails)
      throw new Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
    return reply.result.value as T;
  };
  async function waitFor<T>(
    expression: string,
    failure: string,
    timeout = options.config?.inputTimeoutMs ?? 30_000,
  ): Promise<T> {
    const deadline = Date.now() + timeout;
    do {
      options.signal?.throwIfAborted();
      const value = await evaluate<T>(expression);
      if (value) return value;
      await delay(300);
    } while (Date.now() < deadline);
    throw new Error(failure);
  }
  const ctx = { prompt: options.prompt, evaluate, delay, log: options.log };
  try {
    await Page.enable();
    await Emulation.setFocusEmulationEnabled({ enabled: true });
    await Page.navigate({ url: resume ?? "https://gemini.google.com/app" });
    const button = `document.querySelector('${picker}')`;
    await waitFor(
      button + "?.offsetWidth > 0",
      "Open Gemini and sign in to the selected Oracle profile.",
    );
    if (resume)
      await waitFor(
        `location.href === ${JSON.stringify(resume)} && document.querySelector('model-response') !== null`,
        "Could not reopen the saved Gemini conversation.",
      );
    const expected = process.env[`ORACLE_${name.toUpperCase()}_ACCOUNT`];
    if (expected) {
      const labels = await evaluate<string[]>(
        "Array.from(document.querySelectorAll('[aria-label]'), x => x.ariaLabel || '').filter(s => s.includes('@'))",
      );
      if (
        !labels.some((label) => label.toLowerCase().includes("(" + expected.toLowerCase() + ")"))
      ) {
        throw new Error(`Gemini is not signed in to the configured ${name} account.`);
      }
    }
    await evaluate(button + ".click()");
    const row = `Array.from(document.querySelectorAll('[role=menuitemradio][data-mode-id]')).find(x => /\\b4\\s+${name}\\b/i.test(x.innerText) && x.getAttribute('aria-disabled') !== 'true' && !x.dataset.modeId.startsWith('upsell'))`;
    await waitFor(
      `Boolean(${row})`,
      `Gemini 4 ${name} is unavailable in the signed-in model picker.`,
    );
    const selected = `(${row})?.getAttribute('aria-checked') === 'true'`;
    const alreadySelected = await evaluate<boolean>(selected);
    if (!alreadySelected) {
      await evaluate(`(${row}).click()`);
      await waitFor(
        `!document.querySelector('[role=menuitemradio][data-mode-id]')`,
        "Gemini did not close the model picker.",
      );
      await evaluate(button + ".click()");
    }
    await waitFor(selected, `Gemini did not confirm ${name} as its selected model.`);
    const label = await evaluate<string>(`(${row}).innerText.trim().split('\\n').at(-1)`);
    await evaluate(button + ".click()");
    const modelSelection = {
      requestedModel: model,
      resolvedLabel: label,
      status: alreadySelected ? "already-selected" : "switched",
      verified: true,
      source: "gemini-model-picker",
      capturedAt: new Date().toISOString(),
    } as const;
    await options.runtimeHintCb?.({ userDataDir: session.profileDir }, modelSelection);
    const files = options.attachments ?? [];
    const filenames = files.map((f) => path.basename(f.path));
    if (files.length) {
      const { root } = await DOM.getDocument({});
      const { nodeId } = await DOM.querySelector({
        nodeId: root.nodeId,
        selector: "input[type=file]",
      });
      if (!nodeId)
        throw new Error(
          "Gemini file upload control unavailable. Use --browser-inline-files for text evidence.",
        );
      await DOM.setFileInputFiles({ nodeId, files: files.map((f) => f.path) });
      await waitFor(
        `${JSON.stringify(filenames)}.every(name => Array.from(document.querySelectorAll('.file-preview-container')).filter(x => !x.closest('user-query')).some(x => x.textContent.includes(name) || x.querySelector('[title]')?.title === name))`,
        "Gemini did not accept all evidence files.",
      );
    }
    const previous = await evaluate<number>("document.querySelectorAll('model-response').length");
    const editor = "document.querySelector('rich-textarea .ql-editor[contenteditable=true]')";
    await waitFor(editor + "?.offsetWidth > 0", "Gemini's prompt editor is unavailable.");
    const readDraft =
      "Array.from(document.querySelector('rich-textarea .ql-editor').children, paragraph => paragraph.textContent).join('\\n').trim()";
    const expectedText = options.prompt.trim().replaceAll("\r\n", "\n");
    const draft = await evaluate<string>(readDraft);
    if (draft && draft !== expectedText)
      throw new Error("Gemini has an unrelated unsent draft in this conversation.");
    if (!draft) {
      await evaluate(editor + ".focus()");
      await session.client.Input.insertText({ text: options.prompt });
      await waitFor(
        `(${readDraft}) === ${JSON.stringify(expectedText)}`,
        "Gemini did not receive the complete review prompt.",
      );
    }
    await waitFor(
      "document.querySelector('button.send-button:not(:disabled),button[aria-label=\"Send message\"]:not(:disabled)')?.offsetWidth > 0",
      "Gemini did not enable the send button.",
    );
    const userTurns = await evaluate<number>("document.querySelectorAll('user-query').length");
    await geminiComposer.submitPrompt(ctx);
    await waitFor(
      `(() => {
      const turns = document.querySelectorAll('user-query');
      if (turns.length <= ${userTurns}) return false;
      const turn = turns[turns.length - 1];
      const text = Array.from(turn.querySelectorAll('.query-text-line'), x => x.textContent).join('\\n').trim();
      return text === ${JSON.stringify(options.prompt.trim().replaceAll("\r\n", "\n"))} && ${JSON.stringify(filenames)}.every(name => turn.innerText.includes(name) || Array.from(turn.querySelectorAll('[title]')).some(x => x.title === name));
    })()`,
      "Gemini did not confirm the submitted review packet.",
    );

    const tabUrl = await waitFor<string>(
      `(${conversation}).test(location.href) && location.href`,
      "Missing Gemini conversation URL after submission.",
      options.config?.timeoutMs ?? 600_000,
    );
    if (resume && tabUrl !== resume) throw new Error("Gemini changed the saved conversation.");
    const runtime = {
      tabUrl,
      conversationId: tabUrl.split("/").at(-1),
      userDataDir: session.profileDir,
    };
    await options.runtimeHintCb?.(runtime, modelSelection);
    const answerText = await waitFor<string>(
      `(() => {
      if (document.querySelector('user-query:last-of-type') && document.querySelector('.conversation-container:last-of-type dual-model-response')) throw new Error('Gemini offered two alternative responses and did not identify one ${name} answer.');
      const turns = document.querySelectorAll('model-response');
      if (turns.length <= ${previous}) return '';
      const turn = turns[turns.length-1];
      if (!turn.querySelector('.response-footer.complete,button[data-test-id="copy-button"],button[aria-label="Copy response"],button[aria-label="Copy"]')) return '';
      return turn.querySelector('message-content')?.innerText.trim();
    })()`,
      "Gemini did not complete a new answer.",
      options.config?.timeoutMs ?? 600_000,
    );
    return {
      ...runtime,
      modelSelection,
      answerText,
      answerMarkdown: answerText,
      answerChars: answerText.length,
      answerTokens: Math.ceil(answerText.length / 4),
      tookMs: Date.now() - started,
    };
  } finally {
    await Emulation.setFocusEmulationEnabled({ enabled: false }).catch(() => undefined);
    await session.close();
  }
}
