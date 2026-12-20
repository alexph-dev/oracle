import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, test, vi } from "vitest";
import { readPickerAnswer } from "../../src/gemini-web/readPickerAnswer.js";
import type { BrowserRunOptions } from "../../src/browser/types.js";
import { resolveBrowserExecutor } from "../../src/browser/executor.js";

const { openSession, acquireLease, release, update, releaseLock } = vi.hoisted(() => ({
  openSession: vi.fn(),
  acquireLease: vi.fn(),
  release: vi.fn(),
  update: vi.fn(),
  releaseLock: vi.fn(),
}));

vi.mock("../../src/gemini-web/browserSessionManager.js", () => ({
  openGeminiBrowserSession: openSession,
}));
vi.mock("../../src/browser/tabLeaseRegistry.js", () => ({
  acquireBrowserTabLease: acquireLease,
}));

vi.mock("../../src/browser/profileState.js", () => ({
  acquireProfileRunLock: async () => ({ release: releaseLock }),
}));

function browserFixture({
  attachment = true,
  highDisabled = false,
  modelLabel = "Neon",
  nested = false,
  stuckPicker = false,
  delayedPickerClose = false,
  appPath = "/app",
  conversationId = "abc123",
  page = "ready",
  navigationErrors = new Array<string>(),
  stream = false,
  neverComplete = false,
  inactiveFooter = "",
  blockedSend = "",
  receipt = "title",
  onSend = () => {},
} = {}) {
  const origin = "https://gemini.google.com";
  const location = {
    origin: page === "signed-out" ? "https://accounts.google.com" : origin,
    pathname: appPath,
  };
  let menuOpen = false;
  let pickerClosing = false;
  let submenuOpen = false;
  let modelSelected = false;
  let highSelected = false;
  let uploadOpen = false;
  let uploaded = false;
  let submitted = false;
  const editor = { offsetWidth: 1, children: [] as Array<{ textContent: string }>, focus() {} };
  const clickSend = vi.fn(() => {
    expect(modelSelected).toBe(true);
    expect(highSelected).toBe(true);
    expect(uploaded).toBe(attachment);
    submitted = true;
    location.pathname = appPath + "/" + conversationId;
    onSend();
  });
  const clickPicker = vi.fn(() => {
    expect(pickerClosing).toBe(false);
    menuOpen = !menuOpen;
    if (!menuOpen) submenuOpen = false;
  });
  const picker = {
    offsetWidth: 1,
    click: clickPicker,
    getAttribute: (name: string) =>
      name === "aria-expanded" ? String(menuOpen || pickerClosing) : null,
  };
  const modelRow = {
    offsetWidth: 1,
    innerText: `${modelLabel}\nFast subscription model`,
    dataset: { modeId: modelLabel.toLowerCase() },
    getAttribute: (name: string) => (name === "aria-checked" ? String(modelSelected) : null),
    click: () => {
      modelSelected = true;
      if (!stuckPicker) menuOpen = false;
      if (delayedPickerClose) {
        pickerClosing = true;
        setTimeout(() => {
          pickerClosing = false;
        }, 100);
      }
    },
  };
  const high = {
    offsetWidth: 1,
    innerText: "High – complex reasoning",
    getAttribute: (name: string) => {
      if (name === "aria-checked") return String(highSelected);
      if (name === "aria-disabled") return String(highDisabled);
      return null;
    },
    click: () => {
      highSelected = true;
      if (nested) submenuOpen = false;
    },
  };
  const submenuTrigger = {
    offsetWidth: 1,
    innerText: "Thinking level",
    getAttribute: (name: string) => (name === "aria-expanded" ? String(submenuOpen) : null),
    click: () => {
      submenuOpen = !submenuOpen;
    },
  };
  const chip = {
    offsetWidth: 1,
    closest: () => null,
    querySelector: (selector: string) =>
      selector.startsWith(".gem-attachment-content") ? {} : null,
    querySelectorAll: () => [],
    getAttribute: (name: string) =>
      name === receipt && (name === "title" || name === "aria-label")
        ? "  evidence.txt  "
        : name === "aria-describedby" && receipt === "description"
          ? "filename secondary-label"
          : null,
  };
  const newQuery = {
    querySelectorAll: (selector: string) => {
      if (selector === ".query-text-line") return editor.children;
      return selector === ".file-preview-container" && attachment ? [chip] : [];
    },
  };
  let responsePolls = 0;
  let streaming = stream;
  const body = {
    get innerText() {
      return streaming ? "Partial code" : "New verified answer";
    },
    querySelectorAll: () => [],
  };
  const copy = {
    offsetWidth: inactiveFooter === "hidden" ? 0 : 1,
    disabled: inactiveFooter === "disabled",
    closest: () => null,
    getAttribute: (name: string) => {
      if (inactiveFooter === "aria-disabled" && name === "aria-disabled") return "true";
      return name === "aria-label" ? "Copy" : null;
    },
  };
  const newResponse = {
    querySelector: (selector: string) => {
      if (selector === "message-content") return body;
      if (selector.includes("thinking-dots-animation")) return streaming ? {} : null;
      if (selector === ".response-footer.complete") return null;
      // A streamed code block carries a Copy button even before the footer exists.
      if (selector.includes('button[aria-label="Copy"]')) return copy;
      return null;
    },
    querySelectorAll: (selector: string) =>
      selector.includes(".response-footer") && !streaming && !neverComplete ? [copy] : [],
  };
  const sendButton = {
    offsetWidth: 1,
    click: clickSend,
    matches: () => false,
    closest: () => null,
    querySelectorAll: () => [],
    getAttribute: (name: string) => {
      if (name === "aria-disabled" && blockedSend === "disabled") return "true";
      if (name === "aria-label") return blockedSend === "stop" ? "Stop response" : "Send message";
      return null;
    },
  };
  const document = {
    getElementById: (id: string) =>
      id === "filename" ? { textContent: "  evidence.txt \n" } : null,
    querySelector: (selector: string) => {
      if (selector.includes("bard-mode-menu-button")) return page === "ready" ? picker : null;
      if (selector.startsWith("rich-textarea")) return editor;
      if (selector.startsWith("button.send-button")) return sendButton;
      if (selector.startsWith('button[aria-label="Upload'))
        return {
          offsetWidth: 1,
          click: () => {
            uploadOpen = true;
          },
        };
      if (selector.startsWith("images-files-uploader"))
        return uploadOpen && { multiple: true, accept: ".txt" };
      if (selector === "model-response") return {};
      return null;
    },
    querySelectorAll: (selector: string) => {
      if (selector === "[role=menuitemradio][data-mode-id]") return menuOpen ? [modelRow] : [];
      if (selector === "[role=menuitemradio],[role=menuitem],[role=menuitemcheckbox]")
        return !menuOpen
          ? []
          : nested && !submenuOpen
            ? [modelRow, submenuTrigger]
            : [modelRow, high];
      if (selector === '[role=menuitem][aria-haspopup="true"]')
        return menuOpen && nested ? [submenuTrigger] : [];
      if (selector === "uploader-file-preview-container .file-preview-container")
        return uploaded && !submitted ? [chip] : [];
      if (selector === "user-query") return submitted ? [{}, newQuery] : [{}];
      if (selector === "a,button,[role=button]" && page === "sign-in-cta")
        return [{ offsetWidth: 1, getAttribute: () => "Sign in" }];
      if (selector === "button" && submitted && inactiveFooter === "active-stop")
        return [
          {
            ...sendButton,
            getAttribute: (name: string) => (name === "aria-label" ? "Stop response" : null),
          },
        ];
      if (selector.startsWith("button")) return [sendButton];
      if (selector.includes("SignOutOptions"))
        return [
          {
            getAttribute: () => "Google Account (fixture@example.test)",
            querySelector: () => null,
          },
        ];
      if (selector === "model-response") {
        if (submitted && ++responsePolls >= 3) streaming = false;
        return submitted ? [{}, newResponse] : [{}];
      }
      return [];
    },
  };
  const close = vi.fn();
  const navigate = vi.fn(async ({ url }: { url: string }) => {
    if (page === "ready") {
      const pathname = new URL(url).pathname;
      location.pathname = pathname === "/app" ? appPath : pathname;
    }
    return {};
  });
  const upload = vi.fn(async () => {
    uploaded = true;
  });
  const client = {
    Page: { enable: vi.fn(), navigate },
    Emulation: {
      setFocusEmulationEnabled: vi.fn(async (_settings: { enabled: boolean }) => undefined),
    },
    Runtime: {
      evaluate: async ({ expression }: { expression: string }) => {
        const error = navigationErrors.shift();
        if (error) throw new Error(error);
        return {
          result: { value: (await runInNewContext(expression, { document, location })) as unknown },
        };
      },
    },
    Input: {
      insertText: async ({ text }: { text: string }) => {
        editor.children = text.split("\n").map((textContent) => ({ textContent }));
      },
    },
    DOM: {
      getDocument: async () => ({ root: { nodeId: 1 } }),
      querySelector: async () => ({ nodeId: 2 }),
      setFileInputFiles: upload,
    },
  };
  openSession.mockResolvedValue({
    port: 9222,
    host: "127.0.0.1",
    targetId: "fixture",
    profileDir: "/fixture",
    close,
    client,
  });
  acquireLease.mockResolvedValue({ release, update });
  return {
    close,
    clickSend,
    clickPicker,
    navigate,
    upload,
    focus: client.Emulation.setFocusEmulationEnabled,
  };
}

describe("Gemini subscription browser", () => {
  afterEach(() => {
    vi.clearAllMocks();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  const run = async (
    withAttachment: boolean,
    model = "gemini-4-neon",
    overrides: Partial<BrowserRunOptions> = {},
  ) => {
    const execute = await resolveBrowserExecutor({
      model,
      geminiBrowserMode: "dom",
    });
    return execute({
      prompt: "Verify this\nreview",
      ...overrides,
      config: {
        resumeConversationUrl: "https://gemini.google.com/app/abc123",
        manualLoginProfileDir: "/fixture",
        remoteChrome: { host: "127.0.0.1", port: 9222 },
        inputTimeoutMs: 50,
        timeoutMs: 1_000,
        ...overrides.config,
      },
      attachments: withAttachment
        ? [{ path: "/fixture/evidence.txt", displayPath: "evidence.txt" }]
        : [],
    });
  };

  test("reselects Neon and High, waits for the exact attachment, and captures a new saved turn", async () => {
    const browser = browserFixture();
    const result = await run(true);
    expect(browser.navigate).toHaveBeenCalledWith({
      url: "https://gemini.google.com/app/abc123?hl=en",
    });
    expect(browser.upload).toHaveBeenCalledWith({ nodeId: 2, files: ["/fixture/evidence.txt"] });
    expect(browser.clickSend).toHaveBeenCalledOnce();
    expect(result).toMatchObject({
      extraction: { extraction_path: "dom", has_viewer_dom: false, copy_fallback: "no_viewer" },
      answerText: "New verified answer",
      conversationId: "abc123",
      modelSelection: {
        requestedModel: "gemini-4-neon",
        resolvedLabel: "Neon",
        verified: true,
        status: "switched",
      },
      promptSubmitted: true,
    });
    expect(update).toHaveBeenCalledWith({
      chromeHost: "127.0.0.1",
      chromePort: 9222,
      chromeTargetId: "fixture",
    });
    expect(browser.close).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
  });

  test("records the matched label below a picker badge", async () => {
    browserFixture({ modelLabel: "NEW\n4 Carbon\nDeep reasoning", attachment: false });
    expect((await run(false, "gemini-4-carbon")).modelSelection?.resolvedLabel).toBe("4 Carbon");
  });

  test("reopens the Carbon thinking submenu to verify High after selection", async () => {
    const browser = browserFixture({
      modelLabel: "Gemini 4 Carbon",
      nested: true,
      attachment: false,
    });
    const result = await run(false, "gemini-4-carbon");
    expect(browser.clickSend).toHaveBeenCalledOnce();
    expect(result.modelSelection).toMatchObject({
      requestedModel: "gemini-4-carbon",
      thinkingLevel: "high",
    });
  });

  test("declines to send if High is disabled and releases the owned tab and lease", async () => {
    const browser = browserFixture({ attachment: false, highDisabled: true });
    await expect(run(false)).rejects.toThrow("no High thinking level");
    expect(browser.clickSend).not.toHaveBeenCalled();
    expect(browser.close).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
  });

  test("waits for a streamed code block to finish before capturing the visible footer answer", async () => {
    browserFixture({ stream: true, attachment: false });
    await expect(run(false)).resolves.toMatchObject({ answerText: "New verified answer" });
  });

  test("captures a completed response with a visible footer copy button", async () => {
    browserFixture({ attachment: false });
    await expect(run(false)).resolves.toMatchObject({ answerText: "New verified answer" });
  });

  test("retries transient navigation contexts and accepts a numbered app and an initials avatar", async () => {
    vi.stubEnv("ORACLE_NEON_ACCOUNT", "fixture@example.test");
    browserFixture({
      attachment: false,
      appPath: "/u/0/app",
      conversationId: "chat-Ab_C9",
      navigationErrors: [
        "Execution context was destroyed",
        "Cannot find context with specified id",
        "Inspected target navigated or closed",
      ],
    });
    await expect(
      run(false, undefined, {
        config: { resumeConversationUrl: null, inputTimeoutMs: 1_500 },
      }),
    ).resolves.toMatchObject({ tabUrl: "https://gemini.google.com/u/0/app/chat-Ab_C9" });
  });

  test.each([
    ["loading", "Gemini page load timed out", true],
    ["signed-out", "Open Gemini and sign in", false],
    ["sign-in-cta", "Open Gemini and sign in", false],
  ] as const)("distinguishes initial page state %s", async (page, error, keepBrowser) => {
    const browser = browserFixture({ attachment: false, page });
    await expect(
      run(false, undefined, {
        config: { resumeConversationUrl: null, keepBrowser },
      }),
    ).rejects.toThrow(error);
    expect(browser.clickSend).not.toHaveBeenCalled();
    expect(browser.close).toHaveBeenCalledWith({ closeTarget: !keepBrowser });
  });

  test.each(["title", "aria-label", "description"])(
    "confirms an uploaded and sent chip through %s",
    async (receipt) => {
      browserFixture({ receipt });
      await expect(run(true)).resolves.toMatchObject({ promptSubmitted: true });
    },
  );

  test.each(["disabled", "stop"])("does not click a %s send-button", async (blockedSend) => {
    const browser = browserFixture({ attachment: false, blockedSend });
    await expect(run(false)).rejects.toThrow("enable Send");
    expect(browser.clickSend).not.toHaveBeenCalled();
  });

  test("waits for picker ARIA teardown after the rows disappear", async () => {
    const browser = browserFixture({ attachment: false, delayedPickerClose: true });
    await expect(run(false)).resolves.toMatchObject({ answerText: "New verified answer" });
    expect(browser.clickPicker).toHaveBeenCalledTimes(3);
  });

  test("closes and reopens a picker that stays open after the model click", async () => {
    const browser = browserFixture({ attachment: false, stuckPicker: true });
    await expect(run(false)).resolves.toMatchObject({
      modelSelection: { resolvedLabel: "Neon", status: "switched" },
    });
    expect(browser.clickPicker).toHaveBeenCalledTimes(4);
  });

  test.each(["hidden", "disabled", "aria-disabled", "active-stop"])(
    "keeps waiting when a footer is %s",
    async (inactiveFooter) => {
      browserFixture({ attachment: false, inactiveFooter });
      await expect(run(false, undefined, { config: { timeoutMs: 50 } })).rejects.toThrow(
        "did not complete a new answer",
      );
    },
  );

  test("reports streaming even when structured extraction sees no viewer DOM", async () => {
    const body = { querySelectorAll: () => [] };
    const turn = {
      querySelector: (selector: string) => (selector === "message-content" ? body : {}),
    };
    const result = await runInNewContext(`${readPickerAnswer}(turn, "Partial code")`, {
      turn,
      document: { querySelectorAll: () => [] },
    });
    expect(result).toMatchObject({ has_viewer_dom: false, copy_fallback: "unready" });
  });

  test("preserves a submitted tab when the answer times out with keepBrowser disabled", async () => {
    const browser = browserFixture({ attachment: false, neverComplete: true });
    await expect(
      run(false, undefined, {
        config: { keepBrowser: false, timeoutMs: 50 },
      }),
    ).rejects.toThrow("did not complete a new answer");
    expect(browser.clickSend).toHaveBeenCalledOnce();
    expect(browser.close).toHaveBeenCalledWith({ closeTarget: false });
  });

  test.each([true, false])("honors completion closeTarget=%s", async (closeTarget) => {
    const browser = browserFixture({ attachment: false });
    await run(false, undefined, {
      closeOwnedTabOnComplete: closeTarget,
      config: { keepBrowser: !closeTarget },
    });
    expect(browser.close).toHaveBeenCalledWith({ closeTarget });
  });

  test.each([true, false])("honors cancellation closeTarget=%s", async (closeTarget) => {
    const controller = new AbortController();
    const browser = browserFixture({ attachment: false, onSend: () => controller.abort() });
    await expect(
      run(false, undefined, {
        signal: controller.signal,
        closeOwnedTabOnCancel: closeTarget,
        config: { keepBrowser: !closeTarget },
      }),
    ).rejects.toThrow();
    expect(browser.close).toHaveBeenCalledWith({ closeTarget });
  });

  test("releases the lease and profile lock after wedged CDP cleanup", async () => {
    vi.useFakeTimers();
    const browser = browserFixture({ attachment: false });
    const pending = () => new Promise<never>(() => {});
    browser.focus.mockImplementation(async ({ enabled }: { enabled: boolean }) => {
      if (!enabled) await pending();
    });
    browser.close.mockImplementation(pending);
    const result = run(false, undefined, { config: { remoteChrome: null } });
    await vi.waitFor(() => expect(browser.focus).toHaveBeenCalledWith({ enabled: false }));
    await vi.advanceTimersByTimeAsync(10_000);
    await expect(result).resolves.toMatchObject({ promptSubmitted: true });
    expect(browser.close).toHaveBeenCalledOnce();
    expect(release).toHaveBeenCalledOnce();
    expect(releaseLock).toHaveBeenCalledOnce();
  });
});
