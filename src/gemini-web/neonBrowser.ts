import path from "node:path";
import type { BrowserRunOptions, BrowserRunResult } from "../browser/types.js";
import { acquireProfileRunLock } from "../browser/profileState.js";
import { acquireBrowserTabLease, type BrowserTabLease } from "../browser/tabLeaseRegistry.js";
import { delay } from "../browser/utils.js";
import type { GeminiPickerModel } from "./models.js";
import { GEMINI_CONVERSATION_URL } from "./types.js";
import { readPickerAnswer } from "./readPickerAnswer.js";
import { openGeminiBrowserSession } from "./browserSessionManager.js";
import {
  ensureGeminiHighThinking,
  missingGeminiFiles,
  uploadGeminiFiles,
} from "./pickerControls.js";

const GEMINI_APP = "https://gemini.google.com/app";
const currentUrl = "(location.origin + location.pathname)";
const picker = 'button[data-test-id="bard-mode-menu-button"]';
const PICKER_MODELS = { "gemini-4-neon": "Neon", "gemini-4-carbon": "Carbon" } as const;

export async function runNeonBrowser(
  options: BrowserRunOptions & { model: GeminiPickerModel },
): Promise<BrowserRunResult> {
  const started = Date.now();
  const { model } = options;
  const lane = PICKER_MODELS[model].toUpperCase();
  const resume = options.config?.resumeConversationUrl;
  if (resume && !GEMINI_CONVERSATION_URL.test(resume)) {
    throw new Error("Invalid Gemini conversation URL.");
  }
  const configuredProfile = process.env[`ORACLE_${lane}_PROFILE`];
  const profile = options.config?.manualLoginProfileDir ?? configuredProfile;
  if (!profile || (configuredProfile && profile !== configuredProfile)) {
    throw new Error(`Select the dedicated ${PICKER_MODELS[model]} browser profile.`);
  }
  const admission = {
    timeoutMs: options.config?.timeoutMs || 600_000,
    signal: options.signal,
    sessionId: options.sessionId,
    logger: options.log,
  };
  // Launch and teardown of locally owned Chrome share the profile lock.
  const borrowedChrome = options.config?.remoteChrome || options.config?.attachRunning;
  const lock = borrowedChrome ? null : await acquireProfileRunLock(profile, admission);
  try {
    const lease = await acquireBrowserTabLease(profile, {
      ...admission,
      maxConcurrentTabs:
        borrowedChrome && !resume && process.env.ORACLE_GEMINI_MAXPAR === "2" ? 2 : 1,
    });
    try {
      return await runInProfile(options, started, profile, lease, resume);
    } finally {
      await lease.release();
    }
  } finally {
    await lock?.release();
  }
}

async function runInProfile(
  options: BrowserRunOptions & { model: GeminiPickerModel },
  started: number,
  profile: string,
  lease: BrowserTabLease,
  resume?: string | null,
): Promise<BrowserRunResult> {
  const { model } = options;
  const name = PICKER_MODELS[model];
  const session = await openGeminiBrowserSession({
    browserConfig: { ...options.config, manualLoginProfileDir: profile },
    keepBrowserDefault: false,
    strictTab: true,
    purpose: `Gemini 4 ${name} review`,
    log: options.log,
  });
  const { Page, Runtime, Emulation, DOM, Input } = session.client;
  const abort = () => options.signal?.throwIfAborted();
  const evaluate = async <T>(expression: string, awaitPromise = false): Promise<T> => {
    abort();
    const reply = await Runtime.evaluate({ expression, returnByValue: true, awaitPromise });
    if (reply.exceptionDetails) {
      throw new Error(reply.exceptionDetails.exception?.description ?? reply.exceptionDetails.text);
    }
    return reply.result.value as T;
  };
  async function waitFor<T>(
    expression: string,
    failure: string,
    timeout = options.config?.inputTimeoutMs ?? 30_000,
  ): Promise<T> {
    const deadline = Date.now() + timeout;
    do {
      const value = await evaluate<T>(expression);
      if (value) return value;
      await delay(300, options.signal);
    } while (Date.now() < deadline);
    throw new Error(failure);
  }

  let completed = false;
  try {
    const target = {
      chromeHost: session.host,
      chromePort: session.port,
      chromeTargetId: session.targetId,
    };
    await lease.update(target);
    await Page.enable();
    await Emulation.setFocusEmulationEnabled({ enabled: true });
    const destination = resume ?? GEMINI_APP;
    const navigation = await Page.navigate({ url: destination + "?hl=en" });
    if (navigation.errorText) throw new Error(`Gemini navigation failed: ${navigation.errorText}`);

    const button = `document.querySelector('${picker}')`;
    const onDestination = `${currentUrl} === ${JSON.stringify(destination)}`;
    const priorTurnsReady = resume ? " && Boolean(document.querySelector('model-response'))" : "";
    await waitFor(
      `${onDestination} && ${button}?.offsetWidth > 0${priorTurnsReady}`,
      resume
        ? "Could not reopen the saved Gemini conversation."
        : "Open Gemini and sign in to the selected Oracle profile.",
    );
    const expected = process.env[`ORACLE_${name.toUpperCase()}_ACCOUNT`];
    const signedInAccount = expected
      ? `[...document.querySelectorAll('a[href^="https://accounts.google.com/SignOutOptions"][aria-label]')]
          .some(node => node.querySelector('img') &&
            (node.ariaLabel || '').toLowerCase().includes(${JSON.stringify("(" + expected.toLowerCase() + ")")}))`
      : "true";
    if (expected) {
      await waitFor(signedInAccount, `Gemini is not signed in to the configured ${name} account.`);
    }

    await evaluate(button + ".click()");
    const rows = `[...document.querySelectorAll('[role=menuitemradio][data-mode-id]')].filter(x =>
      x.offsetWidth > 0 && x.getAttribute('aria-disabled') !== 'true' &&
      !x.disabled && !x.dataset.modeId.startsWith('upsell') &&
      x.innerText.split('\\n').some(line => /^(?:Gemini\\s+)?(?:4\\s+)?${name}$/i.test(line.trim())))`;
    const row = `(${rows})[0]`;
    const unique = `(${rows}).length === 1`;
    await waitFor(unique, `Gemini 4 ${name} is unavailable or ambiguous in the model picker.`);
    const selected = `${unique} && ${row}?.getAttribute('aria-checked') === 'true'`;
    const alreadySelected = await evaluate<boolean>(selected);
    if (!alreadySelected) {
      await evaluate(`(() => { if (${unique}) ${row}.click(); })()`);
      await waitFor(
        `![...document.querySelectorAll('[role=menuitemradio][data-mode-id]')].some(row => row.offsetWidth)`,
        "Gemini did not close the model picker.",
      );
      await evaluate(button + ".click()");
    }
    await waitFor(selected, `Gemini did not confirm ${name} as its selected model.`);
    const label = await evaluate<string>(`${row}.innerText.trim().split('\\n').at(-1)`);
    const levelWasHigh = await ensureGeminiHighThinking({
      button,
      evaluate,
      waitFor,
      missing: `Gemini shows no High thinking level for ${name}.`,
    });
    const modelSelection = {
      requestedModel: model,
      resolvedLabel: label,
      status: alreadySelected ? "already-selected" : "switched",
      verified: true,
      source: "gemini-model-picker",
      thinkingLevel: "high",
      thinkingLevelStatus: levelWasHigh ? "already-selected" : "switched",
      capturedAt: new Date().toISOString(),
    } as const;
    const runtimeHint = { ...target, userDataDir: session.profileDir };
    options.log?.("[browser] Gemini page ready");
    await options.runtimeHintCb?.(runtimeHint, modelSelection);

    const files = options.attachments ?? [];
    const filenames = files.map((file) => path.basename(file.path));
    const missing = missingGeminiFiles(filenames);
    const editor = "document.querySelector('rich-textarea .ql-editor[contenteditable=true]')";
    await waitFor(editor + "?.offsetWidth > 0", "Gemini's prompt editor is unavailable.");
    const readDraft = `Array.from(${editor}.children, paragraph => paragraph.textContent).join('\\n').trim()`;
    const expectedText = options.prompt.trim().replaceAll("\r\n", "\n");
    const draft = await evaluate<string>(readDraft);
    if (draft && draft !== expectedText) {
      throw new Error("Gemini has an unrelated unsent draft in this conversation.");
    }
    if (files.length) {
      await uploadGeminiFiles({
        files,
        filenames,
        missing,
        DOM,
        evaluate,
        waitFor: (expression, failure) =>
          waitFor(expression, failure, options.config?.attachmentTimeoutMs),
        abort,
      });
    }
    if (!draft) {
      await evaluate(editor + ".focus()");
      abort();
      await Input.insertText({ text: expectedText });
    }
    const send = `document.querySelector('button.send-button:not(:disabled),button[aria-label="Send message"]:not(:disabled)')`;
    await waitFor(
      `(${readDraft}) === ${JSON.stringify(expectedText)} && ${send}?.offsetWidth > 0`,
      "Gemini did not receive the complete review prompt or enable Send.",
    );
    // Check the destination, draft and attachment receipts in the same browser action as Send.
    const sent = await evaluate<{ userTurns: number; responses: number } | null>(`(() => {
      if (!(${onDestination}) || !(${signedInAccount}) || (${readDraft}) !== ${JSON.stringify(expectedText)} ||
          (${missing}).length || !${send}?.offsetWidth) return null;
      const userTurns = document.querySelectorAll('user-query').length;
      const responses = document.querySelectorAll('model-response').length;
      ${send}.click();
      return { userTurns, responses };
    })()`);
    if (!sent) throw new Error("Gemini changed the review packet or conversation before Send.");
    options.log?.("[browser] Gemini prompt submitted");
    await options.runtimeHintCb?.({ ...runtimeHint, promptSubmitted: true }, modelSelection);
    await waitFor(
      `(() => {
        const turns = document.querySelectorAll('user-query');
        if (turns.length <= ${sent.userTurns}) return false;
        const turn = turns[turns.length - 1];
        const text = [...turn.querySelectorAll('.query-text-line')].map(line => line.textContent).join('\\n').trim();
        const attachments = [...turn.querySelectorAll('.file-preview-container [aria-label],.file-preview-container [title]')]
          .flatMap(chip => [chip.getAttribute('aria-label'), chip.getAttribute('title')]);
        return text === ${JSON.stringify(expectedText)} && ${JSON.stringify(filenames)}.every(name => attachments.includes(name));
      })()`,
      "Gemini did not confirm the submitted review packet.",
    );

    const tabUrl = await waitFor<string>(
      `(${GEMINI_CONVERSATION_URL}).test(${currentUrl}) && ${currentUrl}`,
      "Missing Gemini conversation URL after submission.",
      options.config?.timeoutMs ?? 600_000,
    );
    if (resume && tabUrl !== resume) throw new Error("Gemini changed the saved conversation.");
    await lease.update({ tabUrl });
    const runtime = {
      ...runtimeHint,
      tabUrl,
      conversationId: tabUrl.split("/").at(-1),
      promptSubmitted: true,
    };
    await options.runtimeHintCb?.(runtime, modelSelection);
    const visibleAnswer = await waitFor<string>(
      `(() => {
        if (${currentUrl} !== ${JSON.stringify(tabUrl)}) throw new Error('Gemini changed the conversation while generating.');
        if (document.querySelector('.conversation-container:last-of-type dual-model-response')) throw new Error('Gemini offered two alternative responses and did not identify one ${name} answer.');
        const turns = document.querySelectorAll('model-response');
        if (turns.length <= ${sent.responses}) return '';
        const turn = turns[turns.length - 1];
        if (!turn.querySelector('.response-footer.complete,button[data-test-id="copy-button"],button[aria-label="Copy response"],button[aria-label="Copy"]')) return '';
        return turn.querySelector('message-content')?.innerText.trim();
      })()`,
      "Gemini did not complete a new answer.",
      options.config?.timeoutMs ?? 600_000,
    );
    const { text: answerText } = await evaluate<{ text: string }>(
      `${readPickerAnswer}([...document.querySelectorAll('model-response')].at(-1), ${JSON.stringify(visibleAnswer)})`,
      true,
    ).catch((error: unknown) => {
      abort();
      options.log?.(
        `[gemini-web] Structured extraction failed; using the completed visible answer (${String(error)}).`,
      );
      return { text: visibleAnswer };
    });
    completed = true;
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
    await session.close({
      closeTarget:
        (completed && options.closeOwnedTabOnComplete) ||
        (options.signal?.aborted && options.closeOwnedTabOnCancel),
    });
  }
}
