import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, test, vi } from "vitest";
import { resolveBrowserExecutor } from "../../src/browser/executor.js";

const { openSession, acquireLease, release, update } = vi.hoisted(() => ({
  openSession: vi.fn(),
  acquireLease: vi.fn(),
  release: vi.fn(),
  update: vi.fn(),
}));

vi.mock("../../src/gemini-web/browserSessionManager.js", () => ({
  openGeminiBrowserSession: openSession,
}));
vi.mock("../../src/browser/tabLeaseRegistry.js", () => ({
  acquireBrowserTabLease: acquireLease,
}));

function browserFixture({
  attachment = true,
  highDisabled = false,
  modelLabel = "Neon",
  nested = false,
} = {}) {
  const origin = "https://gemini.google.com";
  const pathname = "/app/abc123";
  const location = { origin, pathname };
  let menuOpen = false;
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
  });
  const picker = {
    offsetWidth: 1,
    click: () => {
      menuOpen = !menuOpen;
      if (!menuOpen) submenuOpen = false;
    },
    getAttribute: (name: string) => (name === "aria-expanded" ? String(menuOpen) : null),
  };
  const modelRow = {
    offsetWidth: 1,
    innerText: `Fast subscription model\n${modelLabel}`,
    dataset: { modeId: modelLabel.toLowerCase() },
    getAttribute: (name: string) => (name === "aria-checked" ? String(modelSelected) : null),
    click: () => {
      modelSelected = true;
      menuOpen = false;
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
  const fileName = { getAttribute: (name: string) => (name === "title" ? "evidence.txt" : null) };
  const chip = {
    offsetWidth: 1,
    closest: () => null,
    querySelector: (selector: string) =>
      selector.startsWith(".gem-attachment-content") ? {} : null,
    getAttribute: () => "filename secondary-label",
  };
  const newQuery = {
    querySelectorAll: (selector: string) =>
      selector === ".query-text-line" ? editor.children : attachment ? [fileName] : [],
  };
  const newResponse = {
    querySelector: (selector: string) =>
      selector === "message-content"
        ? { innerText: "New verified answer", querySelectorAll: () => [] }
        : {},
  };
  const document = {
    getElementById: (id: string) => (id === "filename" ? { textContent: "evidence.txt" } : null),
    querySelector: (selector: string) => {
      if (selector.includes("bard-mode-menu-button")) return picker;
      if (selector.startsWith("rich-textarea")) return editor;
      if (selector.startsWith("button.send-button")) return { offsetWidth: 1, click: clickSend };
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
      if (selector === "model-response") return submitted ? [{}, newResponse] : [{}];
      return [];
    },
  };
  const close = vi.fn();
  const navigate = vi.fn(async () => ({}));
  const upload = vi.fn(async () => {
    uploaded = true;
  });
  const client = {
    Page: { enable: vi.fn(), navigate },
    Emulation: { setFocusEmulationEnabled: vi.fn(async () => undefined) },
    Runtime: {
      evaluate: async ({ expression }: { expression: string }) => ({
        result: { value: (await runInNewContext(expression, { document, location })) as unknown },
      }),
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
  return { close, clickSend, navigate, upload };
}

describe("Gemini subscription browser", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  const run = async (withAttachment: boolean, model = "gemini-4-neon") => {
    const execute = await resolveBrowserExecutor({
      model,
      geminiBrowserMode: "dom",
    });
    return execute({
      prompt: "Verify this\nreview",
      config: {
        resumeConversationUrl: "https://gemini.google.com/app/abc123",
        manualLoginProfileDir: "/fixture",
        remoteChrome: { host: "127.0.0.1", port: 9222 },
        inputTimeoutMs: 50,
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
      answerText: "New verified answer",
      conversationId: "abc123",
      modelSelection: { requestedModel: "gemini-4-neon", verified: true, status: "switched" },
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
});
