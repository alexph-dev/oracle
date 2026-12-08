import vm from "node:vm";
import { describe, expect, test, vi } from "vitest";
import {
  archiveChatGptConversation,
  buildArchiveConversationExpressionForTest,
  buildMenuUnarchiveExpressionForTest,
  buildUnarchiveConversationExpressionsForTest,
  ensureChatGptConversationUnarchived,
  isProjectChatgptUrl,
  isTemporaryChatgptUrl,
  resolveBrowserArchiveDecision,
} from "../../src/browser/actions/archiveConversation.js";

async function runArchiveMenuFixture(headerLabel?: string) {
  const clicks: string[] = [];
  const location = {
    href: "https://chatgpt.com/c/conversation-id",
    pathname: "/c/conversation-id",
  };
  let menuOpen = false;
  class Element {
    constructor(
      readonly textContent: string,
      readonly top: number,
      readonly right: number,
    ) {}
    id = "";
    getAttribute(name: string) {
      return name === "aria-controls" && this === header ? "header-menu" : null;
    }
    closest() {
      return null;
    }
    getBoundingClientRect() {
      return { top: this.top, right: this.right, left: this.right - 30, width: 30, height: 30 };
    }
    dispatchEvent(event: { type: string }) {
      if (event.type !== "click") return true;
      clicks.push(this.textContent);
      if (this === header) menuOpen = true;
      if (this === archive) location.href = "https://chatgpt.com/";
      return true;
    }
    querySelectorAll() {
      return [archive];
    }
  }
  class Event {
    constructor(readonly type: string) {}
  }
  const composer = new Element("Add files and more", 700, 1200);
  const sidebar = new Element("Chat actions", 100, 200);
  const legacySidebar = new Element("More", 300, 200);
  const header = headerLabel ? new Element(headerLabel, 8, 1314) : undefined;
  const archive = new Element("Archive", 50, 1300);
  const menu = new Element("", 40, 1300);
  menu.id = "header-menu";
  const document = {
    querySelectorAll(selector: string) {
      if (selector === 'button,[role="button"]') {
        return [composer, sidebar, legacySidebar, ...(header ? [header] : [])];
      }
      if (selector === '[role="menu"]') return menuOpen ? [menu] : [];
      return [];
    },
    dispatchEvent() {},
  };
  const result = await vm.runInNewContext(buildArchiveConversationExpressionForTest(), {
    document,
    location,
    window: { innerWidth: 1366 },
    HTMLElement: Element,
    MouseEvent: Event,
    KeyboardEvent: Event,
    getComputedStyle: () => ({ visibility: "visible", display: "block" }),
    setTimeout: (callback: () => void) => callback(),
  });
  return { result, clicks };
}

describe("archive menu ownership", () => {
  test.each(["Chat actions", "More"])("archives through the header %s control", async (label) => {
    const { result, clicks } = await runArchiveMenuFixture(label);
    expect(result.status).toBe("archived");
    expect(clicks).toEqual([label, "Archive"]);
  });

  test("does not open composer or sidebar menus when the header control is absent", async () => {
    const { result, clicks } = await runArchiveMenuFixture();
    expect(result).toMatchObject({ status: "skipped", reason: "conversation-menu-not-found" });
    expect(clicks).toEqual([]);
  });
});

describe("browser conversation archive policy", () => {
  test("archives successful non-project one-shots in auto mode", () => {
    expect(
      resolveBrowserArchiveDecision({
        mode: "auto",
        chatgptUrl: "https://chatgpt.com/",
        conversationUrl: "https://chatgpt.com/c/abc",
        researchMode: "off",
        followUpCount: 0,
      }),
    ).toMatchObject({
      mode: "auto",
      shouldArchive: true,
      reason: "successful-one-shot",
    });
  });

  test("does not auto-archive project, Temporary Chat, Deep Research, multi-turn, or missing-url runs", () => {
    expect(
      resolveBrowserArchiveDecision({
        mode: "auto",
        chatgptUrl: "https://chatgpt.com/g/g-p-demo/project",
        conversationUrl: "https://chatgpt.com/c/abc",
      }),
    ).toMatchObject({ shouldArchive: false, reason: "project-conversation" });
    expect(
      resolveBrowserArchiveDecision({
        mode: "auto",
        chatgptUrl: "https://chatgpt.com/",
        conversationUrl: "https://chatgpt.com/g/g-p-demo/project/c/abc",
      }),
    ).toMatchObject({ shouldArchive: false, reason: "project-conversation" });
    expect(
      resolveBrowserArchiveDecision({
        mode: "auto",
        chatgptUrl: "https://chatgpt.com/?temporary-chat=true",
        conversationUrl: "https://chatgpt.com/?temporary-chat=true",
      }),
    ).toMatchObject({ shouldArchive: false, reason: "temporary-chat" });
    expect(
      resolveBrowserArchiveDecision({
        mode: "auto",
        conversationUrl: "https://chatgpt.com/c/abc",
        researchMode: "deep",
      }),
    ).toMatchObject({ shouldArchive: false, reason: "deep-research" });
    expect(
      resolveBrowserArchiveDecision({
        mode: "auto",
        conversationUrl: "https://chatgpt.com/c/abc",
        followUpCount: 1,
      }),
    ).toMatchObject({ shouldArchive: false, reason: "multi-turn" });
    expect(resolveBrowserArchiveDecision({ mode: "auto" })).toMatchObject({
      shouldArchive: false,
      reason: "missing-conversation-url",
    });
  });

  test("honors explicit always and never modes", () => {
    expect(resolveBrowserArchiveDecision({ mode: "never", conversationUrl: "x" })).toMatchObject({
      shouldArchive: false,
      reason: "disabled",
    });
    expect(
      resolveBrowserArchiveDecision({
        mode: "always",
        chatgptUrl: "https://chatgpt.com/g/g-p-demo/project",
        conversationUrl: "https://chatgpt.com/c/abc",
        researchMode: "deep",
        followUpCount: 2,
      }),
    ).toMatchObject({ shouldArchive: true, reason: "forced" });
  });

  test("detects ChatGPT project URLs", () => {
    expect(isProjectChatgptUrl("https://chatgpt.com/g/g-p-demo/project")).toBe(true);
    expect(isProjectChatgptUrl("https://chatgpt.com/g/g-p-demo/project?model=gpt-5")).toBe(true);
    expect(isProjectChatgptUrl("https://chatgpt.com/c/abc")).toBe(false);
  });

  test("detects ChatGPT temporary chat URLs", () => {
    expect(isTemporaryChatgptUrl("https://chatgpt.com/?temporary-chat=true")).toBe(true);
    expect(isTemporaryChatgptUrl("https://chatgpt.com/?temporary-chat=false")).toBe(false);
    expect(isTemporaryChatgptUrl("https://chatgpt.com/c/abc")).toBe(false);
  });
});

describe("ensureChatGptConversationUnarchived", () => {
  test("recognizes every supported restore label in inspect and click paths", () => {
    const expressions = buildUnarchiveConversationExpressionsForTest();
    for (const expression of Object.values(expressions)) {
      expect(expression).toContain("includes('unarchive')");
      expect(expression).toContain("includes('restore')");
      expect(expression).toContain("includes('przywróć')");
      expect(expression).toContain("includes('przywroc')");
      expect(expression).toContain("includes('アーカイブを解除')");
      expect(expression).toContain("archivedPage &&");
      expect(expression).toContain("includes('conversation is archived')");
    }
  });

  test("accepts an already-ready exact conversation", async () => {
    const runtime = {
      evaluate: vi.fn(async ({ expression }: { expression: string }) => ({
        result: {
          value: expression.includes("ownedMenus")
            ? { status: "not-archived" }
            : { status: "ready", url: "https://chatgpt.com/c/abc" },
        },
      })),
    };
    await expect(
      ensureChatGptConversationUnarchived(
        runtime as never,
        vi.fn() as never,
        "https://chatgpt.com/c/abc",
      ),
    ).resolves.toBeUndefined();
  });

  test("reports a confirmed exact-conversation unarchive", async () => {
    const logger = vi.fn();
    const runtime = {
      evaluate: vi
        .fn()
        .mockResolvedValueOnce({ result: { value: { status: "unarchive-control" } } })
        .mockResolvedValueOnce({ result: { value: { status: "clicked" } } })
        .mockResolvedValueOnce({ result: { value: { status: "ready" } } })
        .mockResolvedValueOnce({ result: { value: { status: "ready" } } })
        .mockResolvedValueOnce({ result: { value: { status: "ready" } } }),
    };
    await ensureChatGptConversationUnarchived(
      runtime as never,
      logger as never,
      "https://chatgpt.com/c/abc",
    );
    expect(logger).toHaveBeenCalledWith(expect.stringContaining("exact saved"));
  });

  test("fails closed when the loaded conversation differs", async () => {
    const runtime = {
      evaluate: vi.fn().mockResolvedValue({
        result: {
          value: {
            status: "url-mismatch",
            url: "https://chatgpt.com/c/other",
          },
        },
      }),
    };
    await expect(
      ensureChatGptConversationUnarchived(
        runtime as never,
        vi.fn() as never,
        "https://chatgpt.com/c/abc",
      ),
    ).rejects.toThrow(/conversation-url-mismatch/);
  });

  test("rejects unsafe expected URLs before touching the browser", async () => {
    const runtime = { evaluate: vi.fn() };
    await expect(
      ensureChatGptConversationUnarchived(
        runtime as never,
        vi.fn() as never,
        "https://example.com/c/abc",
      ),
    ).rejects.toThrow(/invalid ChatGPT conversation URL/);
    expect(runtime.evaluate).not.toHaveBeenCalled();
  });

  test("waits through delayed hydration until the exact composer appears", async () => {
    const runtime = {
      evaluate: vi
        .fn()
        .mockResolvedValueOnce({ result: { value: { status: "waiting" } } })
        .mockResolvedValueOnce({ result: { value: { status: "waiting" } } })
        .mockResolvedValueOnce({ result: { value: { status: "ready" } } })
        .mockResolvedValueOnce({ result: { value: { status: "ready" } } })
        .mockResolvedValueOnce({ result: { value: { status: "ready" } } })
        .mockResolvedValueOnce({ result: { value: { status: "not-archived" } } }),
    };
    let time = 0;
    await expect(
      ensureChatGptConversationUnarchived(
        runtime as never,
        vi.fn() as never,
        "https://chatgpt.com/c/abc",
        1000,
        {
          now: () => time,
          sleep: async (ms) => {
            time += ms;
          },
        },
      ),
    ).resolves.toBeUndefined();
    expect(runtime.evaluate).toHaveBeenCalledTimes(6);
  });

  test("unarchives from the conversation menu when the composer stays visible", async () => {
    const logger = vi.fn();
    const ready = { result: { value: { status: "ready" } } };
    const runtime = {
      evaluate: vi
        .fn()
        .mockResolvedValueOnce(ready)
        .mockResolvedValueOnce(ready)
        .mockResolvedValueOnce(ready)
        .mockResolvedValueOnce({ result: { value: { status: "unarchived" } } })
        .mockResolvedValueOnce({ result: { value: { status: "not-archived" } } }),
    };
    await ensureChatGptConversationUnarchived(
      runtime as never,
      logger as never,
      "https://chatgpt.com/c/abc",
      1000,
      { sleep: async () => {} },
    );
    expect(logger).toHaveBeenCalledWith(expect.stringContaining("exact saved"));
  });

  test("fails closed when the conversation menu still offers Unarchive", async () => {
    const ready = { result: { value: { status: "ready" } } };
    const runtime = {
      evaluate: vi
        .fn()
        .mockResolvedValueOnce(ready)
        .mockResolvedValueOnce(ready)
        .mockResolvedValueOnce(ready)
        .mockResolvedValue({ result: { value: { status: "unarchived" } } }),
    };
    await expect(
      ensureChatGptConversationUnarchived(
        runtime as never,
        vi.fn() as never,
        "https://chatgpt.com/c/abc",
        1000,
        { sleep: async () => {} },
      ),
    ).rejects.toThrow(/unarchive-not-confirmed/);
  });

  test("does not accept a transient composer before the archived state hydrates", async () => {
    const runtime = {
      evaluate: vi
        .fn()
        .mockResolvedValueOnce({ result: { value: { status: "ready" } } })
        .mockResolvedValueOnce({ result: { value: { status: "waiting" } } })
        .mockResolvedValueOnce({ result: { value: { status: "unarchive-control" } } })
        .mockResolvedValueOnce({ result: { value: { status: "clicked" } } })
        .mockResolvedValue({ result: { value: { status: "ready" } } }),
    };
    let time = 0;
    await expect(
      ensureChatGptConversationUnarchived(
        runtime as never,
        vi.fn() as never,
        "https://chatgpt.com/c/abc",
        2000,
        {
          now: () => time,
          sleep: async (ms) => {
            time += ms;
          },
        },
      ),
    ).resolves.toBeUndefined();
    expect(runtime.evaluate).toHaveBeenCalledTimes(7);
  });

  test("prefers an archived-state control over a simultaneous prompt-like element", async () => {
    const runtime = {
      evaluate: vi
        .fn()
        .mockResolvedValueOnce({
          result: {
            value: {
              status: "unarchive-control",
              fixture: { archivedBanner: true, promptLikeElement: true },
            },
          },
        })
        .mockResolvedValueOnce({ result: { value: { status: "clicked" } } })
        .mockResolvedValue({ result: { value: { status: "ready" } } }),
    };
    let time = 0;
    await ensureChatGptConversationUnarchived(
      runtime as never,
      vi.fn() as never,
      "https://chatgpt.com/c/abc",
      2000,
      {
        now: () => time,
        sleep: async (ms) => {
          time += ms;
        },
      },
    );
    expect(runtime.evaluate).toHaveBeenCalledTimes(5);
    expect(runtime.evaluate.mock.calls[1]?.[0]?.expression).toContain("control.click()");
  });

  test("times out clearly when neither composer nor control appears", async () => {
    const runtime = {
      evaluate: vi.fn().mockResolvedValue({ result: { value: { status: "waiting" } } }),
    };
    let time = 0;
    await expect(
      ensureChatGptConversationUnarchived(
        runtime as never,
        vi.fn() as never,
        "https://chatgpt.com/c/abc",
        300,
        {
          now: () => time,
          sleep: async (ms) => {
            time += ms;
          },
        },
      ),
    ).rejects.toThrow(/composer-or-unarchive-control-timeout/);
  });
});

describe("archiveChatGptConversation", () => {
  test("returns archived result when the DOM action succeeds", async () => {
    const runtime = {
      evaluate: vi.fn().mockResolvedValue({
        result: { value: { status: "archived", conversationUrl: "https://chatgpt.com/c/abc" } },
      }),
    };
    const logger = vi.fn();

    await expect(
      archiveChatGptConversation(runtime as never, logger as never, {
        mode: "auto",
        conversationUrl: "https://chatgpt.com/c/abc",
      }),
    ).resolves.toMatchObject({
      mode: "auto",
      attempted: true,
      archived: true,
      conversationUrl: "https://chatgpt.com/c/abc",
    });
    expect(runtime.evaluate).toHaveBeenCalledWith(
      expect.objectContaining({ awaitPromise: true, returnByValue: true }),
    );
  });

  test("returns a non-archived result when the DOM action is not confirmed", async () => {
    const runtime = {
      evaluate: vi.fn().mockResolvedValue({
        result: {
          value: {
            status: "skipped",
            reason: "archive-not-confirmed",
            conversationUrl: "https://chatgpt.com/c/abc",
          },
        },
      }),
    };

    await expect(
      archiveChatGptConversation(runtime as never, vi.fn() as never, {
        mode: "always",
        conversationUrl: "https://chatgpt.com/c/abc",
      }),
    ).resolves.toMatchObject({
      mode: "always",
      attempted: true,
      archived: false,
      reason: "archive-not-confirmed",
      conversationUrl: "https://chatgpt.com/c/abc",
    });
  });

  test("keeps the archive expression scoped to Archive actions", () => {
    const expression = buildArchiveConversationExpressionForTest();
    expect(expression).toContain("findConversationMenuButton");
    expect(expression).toContain("visibleMenuCandidates");
    expect(expression).toContain("findArchiveMenuItem");
    expect(expression).toContain("findArchiveConfirmationButton");
    expect(expression).toContain("hasUnarchiveMenuItem");
    expect(expression).toContain("PointerEvent");
    expect(expression).toContain("waitForArchiveConfirmation");
    expect(expression).toContain("archive-not-confirmed");
    expect(expression).toContain("archive");
    expect(expression).not.toContain("delete");
  });

  test("recognizes Japanese ChatGPT archive controls", () => {
    const expression = buildArchiveConversationExpressionForTest();
    expect(expression).toContain("その他");
    expect(expression).toContain("会話オプション");
    expect(expression).toContain("アーカイブ");
    expect(expression).toContain("アーカイブを解除");
    expect(expression).toContain("アーカイブしました");
  });
});

// Every locale label this matcher relies on, one line per literal, checked against the
// SPECIFIC matcher function that consumes it (not the whole serialized expression) — a
// global `expression.toContain(label)` would still pass if a label were deleted from one
// matcher while an identical label happened to survive in a sibling matcher, since several
// of these labels (e.g. "archive", "アーカイブ") are deliberately repeated across matchers.
// Labels are matched as quoted literals (`'label'`), not bare substrings: "アーカイブ" is
// itself a substring of "アーカイブする", so a bare check would stay green even after the
// standalone "アーカイブ" literal is deleted, as long as "アーカイブする" still exists.
// A future PR that silently drops or renames a label now fails here instead of only
// showing up as a live-account regression report — see docs/browser-mode.md's "self check"
// ask and the localized-controls history in #407/#405.
describe("archive expression locale label inventory", () => {
  const expression = buildArchiveConversationExpressionForTest();
  const quoted = (label: string) => `'${label}'`;

  // Slice out one matcher function's own source, bounded by the next function's start,
  // so an assertion against the slice can only be satisfied by that matcher's own labels.
  const matcherSlice = (startMarker: string, endMarker: string): string => {
    const start = expression.indexOf(startMarker);
    if (start === -1) {
      throw new Error(`matcher start marker not found in expression: ${startMarker}`);
    }
    const end = expression.indexOf(endMarker, start + startMarker.length);
    if (end === -1) {
      throw new Error(`matcher end marker not found in expression: ${endMarker}`);
    }
    return expression.slice(start, end);
  };

  const menuButtonSlice = matcherSlice("findConversationMenuButton", "visibleMenuCandidates");
  const archiveItemSlice = matcherSlice("findArchiveMenuItem", "findArchiveConfirmationButton");
  const confirmButtonSlice = matcherSlice("findArchiveConfirmationButton", "hasUnarchiveMenuItem");
  const unarchiveMenuSlice = matcherSlice("hasUnarchiveMenuItem", "hasArchiveConfirmation");
  const confirmationToastSlice = matcherSlice(
    "hasArchiveConfirmation",
    "waitForArchiveConfirmation",
  );

  test("conversation menu ('more options') labels are present", () => {
    for (const label of [
      "more",
      "chat actions",
      "conversation options",
      "open menu",
      "więcej",
      "opcje",
      "その他",
      "会話オプション",
    ]) {
      expect(menuButtonSlice).toContain(quoted(label));
    }
  });

  test("archive menu-item labels are present", () => {
    for (const label of ["archive", "archiwizuj", "アーカイブ", "アーカイブする"]) {
      expect(archiveItemSlice).toContain(quoted(label));
    }
  });

  test("archive confirmation-button labels are present", () => {
    for (const label of [
      "archive",
      "archiwizuj",
      "アーカイブ",
      "アーカイブする",
      "archive conversation",
    ]) {
      expect(confirmButtonSlice).toContain(quoted(label));
    }
  });

  test("unarchive/restore exclusion labels are present in every matcher that excludes them", () => {
    for (const label of ["unarchive", "restore", "アーカイブを解除"]) {
      expect(archiveItemSlice).toContain(quoted(label));
      expect(confirmButtonSlice).toContain(quoted(label));
      expect(unarchiveMenuSlice).toContain(quoted(label));
    }
    // Polish restore/unarchive words only appear in the standalone unarchive-detection matcher.
    for (const label of ["przywróć", "przywroc"]) {
      expect(unarchiveMenuSlice).toContain(quoted(label));
    }
  });

  test("post-archive confirmation toast labels are present", () => {
    for (const label of [
      "archived",
      "conversation archived",
      "chat archived",
      "zarchiwizowano",
      "archiwum",
      "アーカイブしました",
      "アーカイブされました",
    ]) {
      expect(confirmationToastSlice).toContain(quoted(label));
    }
  });
});

test("fails closed on a wrong conversation, sidebar menus, and an unresolved URL", async () => {
  const expression = buildArchiveConversationExpressionForTest();
  expect(expression).toContain("conversation-url-mismatch");
  expect(expression).toContain("waitForArchiveMenuItem");
  expect(expression).not.toContain("[document]");
  expect(expression).not.toContain("headerCandidates[0] ??");
  const runtime = { evaluate: vi.fn() };
  await expect(
    archiveChatGptConversation(runtime as never, vi.fn() as never, {
      mode: "always",
      conversationUrl: "https://chatgpt.com/",
    }),
  ).resolves.toMatchObject({ archived: false, reason: "conversation-url-unresolved" });
  expect(runtime.evaluate).not.toHaveBeenCalled();
});

test("prefers the exact Chat actions header button and searches only its own menu", () => {
  const archive = buildArchiveConversationExpressionForTest();
  expect(archive).toContain("'chat actions'");
  expect(archive).toContain("ownedMenus(openedMenuButton)");
  expect(archive).toContain("aria-labelledby");
  expect(archive).toContain("aria-controls");
  expect(archive).toContain("'conversation options'");
  expect(archive).not.toContain("Project sidebar");
  expect(() => new Function(`return ${archive}`)).not.toThrow();
});

test("unarchive menu expression prefers Chat actions and reads only its own menu", async () => {
  const runtime = {
    evaluate: vi
      .fn()
      .mockResolvedValue({ result: { value: { status: "ready" } } })
      .mockResolvedValueOnce({ result: { value: { status: "ready" } } }),
  };
  runtime.evaluate.mockImplementation(async ({ expression }: { expression: string }) => ({
    result: {
      value: expression.includes("ownedMenus") ? { status: "not-archived" } : { status: "ready" },
    },
  }));
  await ensureChatGptConversationUnarchived(
    runtime as never,
    vi.fn() as never,
    "https://chatgpt.com/c/abc",
  );
  const menuExpression = runtime.evaluate.mock.calls
    .map(([args]) => args.expression as string)
    .find((expression) => expression.includes("ownedMenus"));
  expect(menuExpression).toContain("'chat actions'");
  expect(menuExpression).toContain("ownedMenus(menuButton)");
  expect(() => new Function(`return ${menuExpression}`)).not.toThrow();
});

describe("header menu ownership against a simulated DOM", () => {
  type Handlers = { pointerdown?: () => void; click?: () => void };
  type Rect = { top: number; left: number; right: number; width: number; height: number };

  class FakeElement {
    children: FakeElement[] = [];
    parent: FakeElement | null = null;
    hidden = false;
    handlers: Handlers = {};
    constructor(
      readonly tag: string,
      public attrs: Record<string, string> = {},
      public text = "",
      readonly rect: Rect = { top: 20, left: 1000, right: 1150, width: 40, height: 40 },
    ) {}
    get id() {
      return this.attrs.id ?? "";
    }
    get textContent(): string {
      return [this.text, ...this.children.map((child) => child.textContent)].join(" ").trim();
    }
    get hiddenInTree(): boolean {
      return this.hidden || Boolean(this.parent?.hiddenInTree);
    }
    add(child: FakeElement) {
      child.parent = this;
      this.children.push(child);
      return child;
    }
    getAttribute(name: string) {
      return this.attrs[name] ?? null;
    }
    getBoundingClientRect() {
      return this.rect;
    }
    contains(other: FakeElement | null): boolean {
      return other === this || Boolean(other?.parent && this.contains(other.parent));
    }
    closest(selector: string): FakeElement | null {
      if (matchesSelector(this, selector)) return this;
      return this.parent?.closest(selector) ?? null;
    }
    descendants(): FakeElement[] {
      return this.children.flatMap((child) => [child, ...child.descendants()]);
    }
    querySelectorAll(selector: string) {
      return this.descendants().filter((node) => matchesSelector(node, selector));
    }
    dispatchEvent(event: { type: string }) {
      if (event.type === "pointerdown") this.handlers.pointerdown?.();
      if (event.type === "click") this.handlers.click?.();
    }
  }

  function matchesCompound(element: FakeElement, compound: string): boolean {
    const [, tag = "", attributes = ""] = compound.match(/^([a-z]*)((?:\[[^\]]+\])*)$/) ?? [];
    if (tag && element.tag !== tag) return false;
    for (const [, name, operator, value] of attributes.matchAll(
      /\[([\w-]+)(?:(\*?=)"([^"]*)")?\]/g,
    )) {
      const actual = element.attrs[name];
      if (actual === undefined) return false;
      if (operator === "=" && actual !== value) return false;
      if (operator === "*=" && !actual.includes(value)) return false;
    }
    return true;
  }

  function matchesSelector(element: FakeElement, selector: string): boolean {
    return selector.split(",").some((alternative) => {
      const chain = alternative.trim().split(/\s+/);
      if (!matchesCompound(element, chain[chain.length - 1])) return false;
      let ancestor = element.parent;
      for (let index = chain.length - 2; index >= 0; index -= 1) {
        while (ancestor && !matchesCompound(ancestor, chain[index])) ancestor = ancestor.parent;
        if (!ancestor) return false;
        ancestor = ancestor.parent;
      }
      return true;
    });
  }

  type MenuSpec = {
    id?: string;
    labelledBy?: string;
    items: string[];
    opensOnButtonPress: boolean;
    insideHeader?: boolean;
  };

  function buildPage(options: {
    buttonAttrs?: Record<string, string>;
    menus: MenuSpec[];
    unrelatedOpenMenuItems?: string[];
  }) {
    const clicks: string[] = [];
    const root = new FakeElement("div");
    const header = root.add(new FakeElement("header"));
    const button = header.add(
      new FakeElement("button", {
        "aria-label": "Chat actions",
        "aria-haspopup": "menu",
        "aria-expanded": "false",
        id: "chat-actions-button",
        ...options.buttonAttrs,
      }),
    );
    root.add(
      new FakeElement(
        "button",
        { "aria-label": "Project sidebar options", "aria-haspopup": "menu", id: "sidebar-button" },
        "",
        { top: 400, left: 100, right: 160, width: 40, height: 40 },
      ),
    );
    const addMenu = (parent: FakeElement, menu: FakeElement, name: string, labels: string[]) => {
      parent.add(menu);
      for (const label of labels) {
        const item = menu.add(new FakeElement("div", { role: "menuitem" }, label));
        item.handlers.click = () => {
          clicks.push(name + ":" + label);
          root.add(new FakeElement("div", { role: "status" }, "Archived"));
        };
      }
    };
    if (options.unrelatedOpenMenuItems) {
      const unrelated = new FakeElement("div", {
        role: "menu",
        id: "sidebar-menu",
        "aria-labelledby": "sidebar-button",
      });
      addMenu(root, unrelated, "unrelated", options.unrelatedOpenMenuItems);
    }
    const owned = options.menus.map((spec, index) => {
      const attrs: Record<string, string> = { role: "menu" };
      if (spec.id) attrs.id = spec.id;
      if (spec.labelledBy) attrs["aria-labelledby"] = spec.labelledBy;
      const menu = new FakeElement("div", attrs);
      menu.hidden = true;
      addMenu(spec.insideHeader ? header : root, menu, "menu" + index, spec.items);
      return { menu, opens: spec.opensOnButtonPress };
    });
    button.handlers.pointerdown = () => {
      if (!owned.some(({ opens }) => opens)) return;
      button.attrs["aria-expanded"] = "true";
      for (const { menu, opens } of owned) if (opens) menu.hidden = false;
    };
    return { root, clicks };
  }

  async function run(expression: string, root: FakeElement) {
    class FakeEvent {
      constructor(
        readonly type: string,
        init?: object,
      ) {
        Object.assign(this, init);
      }
    }
    const documentStub = {
      querySelectorAll: (selector: string) => root.querySelectorAll(selector),
      dispatchEvent: () => {},
      body: { innerText: "" },
    };
    const evaluate = new Function(
      "document",
      "location",
      "window",
      "getComputedStyle",
      "HTMLElement",
      "PointerEvent",
      "MouseEvent",
      "KeyboardEvent",
      "return " + expression,
    );
    vi.useFakeTimers();
    try {
      const pending = evaluate(
        documentStub,
        { pathname: "/c/conversation-id", href: "https://chatgpt.com/c/conversation-id" },
        { innerWidth: 1200 },
        (element: FakeElement) => ({
          visibility: "visible",
          display: element.hiddenInTree ? "none" : "block",
        }),
        FakeElement,
        FakeEvent,
        FakeEvent,
        FakeEvent,
      );
      await vi.advanceTimersByTimeAsync(10_000);
      return await pending;
    } finally {
      vi.useRealTimers();
    }
  }

  const archive = (root: FakeElement) => run(buildArchiveConversationExpressionForTest(), root);
  const unarchive = (root: FakeElement) => run(buildMenuUnarchiveExpressionForTest(), root);
  const linkedMenu = (overrides: Partial<MenuSpec> = {}): MenuSpec => ({
    id: "owned-menu",
    labelledBy: "chat-actions-button",
    items: ["Archive", "Rename"],
    opensOnButtonPress: true,
    ...overrides,
  });
  const linkedButton = { "aria-controls": "owned-menu" };

  test("archives through the positively owned menu while an unrelated menu is open", async () => {
    const { root, clicks } = buildPage({
      buttonAttrs: linkedButton,
      menus: [linkedMenu()],
      unrelatedOpenMenuItems: ["Archive"],
    });
    await expect(archive(root)).resolves.toMatchObject({ status: "archived" });
    expect(clicks).toEqual(["menu0:Archive"]);
  });

  test("does not click an unrelated open menu when the owned menu never opens", async () => {
    const { root, clicks } = buildPage({
      buttonAttrs: linkedButton,
      menus: [linkedMenu({ opensOnButtonPress: false })],
      unrelatedOpenMenuItems: ["Archive"],
    });
    await expect(archive(root)).resolves.toMatchObject({
      status: "skipped",
      reason: "archive-menu-item-not-found",
    });
    expect(clicks).toEqual([]);
  });

  test("rejects a visible menu whose aria-controls link disagrees", async () => {
    const { root, clicks } = buildPage({
      buttonAttrs: { "aria-controls": "some-other-menu" },
      menus: [linkedMenu()],
    });
    await expect(archive(root)).resolves.toMatchObject({ reason: "archive-menu-item-not-found" });
    expect(clicks).toEqual([]);
  });

  test("rejects a menu whose aria-labelledby points at another trigger", async () => {
    const { root, clicks } = buildPage({
      buttonAttrs: linkedButton,
      menus: [linkedMenu({ labelledBy: "sidebar-button" })],
    });
    await expect(archive(root)).resolves.toMatchObject({ reason: "archive-menu-item-not-found" });
    expect(clicks).toEqual([]);
  });

  test("rejects a linked menu while its trigger is not expanded", async () => {
    const { root, clicks } = buildPage({
      buttonAttrs: linkedButton,
      menus: [linkedMenu({ opensOnButtonPress: false })],
    });
    root.querySelectorAll('[role="menu"]')[0].hidden = false;
    await expect(archive(root)).resolves.toMatchObject({ reason: "archive-menu-item-not-found" });
    expect(clicks).toEqual([]);
  });

  test("accepts an unlinked legacy menu only inside the trigger's own header", async () => {
    const legacyInside = buildPage({
      menus: [{ items: ["Archive"], opensOnButtonPress: true, insideHeader: true }],
    });
    await expect(archive(legacyInside.root)).resolves.toMatchObject({ status: "archived" });
    expect(legacyInside.clicks).toEqual(["menu0:Archive"]);

    const legacyOutside = buildPage({
      menus: [{ items: ["Archive"], opensOnButtonPress: true }],
    });
    await expect(archive(legacyOutside.root)).resolves.toMatchObject({
      reason: "archive-menu-item-not-found",
    });
    expect(legacyOutside.clicks).toEqual([]);
  });

  test("unarchive reports not-archived only after seeing an Archive control", async () => {
    const page = buildPage({ buttonAttrs: linkedButton, menus: [linkedMenu()] });
    await expect(unarchive(page.root)).resolves.toEqual({ status: "not-archived" });
    expect(page.clicks).toEqual([]);
  });

  test("unarchive clicks Unarchive in the owned menu and ignores an unrelated menu", async () => {
    const page = buildPage({
      buttonAttrs: linkedButton,
      menus: [linkedMenu({ items: ["Unarchive", "Rename"] })],
      unrelatedOpenMenuItems: ["Unarchive"],
    });
    await expect(unarchive(page.root)).resolves.toEqual({ status: "unarchived" });
    expect(page.clicks).toEqual(["menu0:Unarchive"]);
  });

  test("unarchive reports menu-missing for unrecognized, unopened, or mis-bound menus", async () => {
    const unrecognized = buildPage({
      buttonAttrs: linkedButton,
      menus: [linkedMenu({ items: ["Rename", "Delete"] })],
    });
    await expect(unarchive(unrecognized.root)).resolves.toEqual({ status: "menu-missing" });

    const unopened = buildPage({
      buttonAttrs: linkedButton,
      menus: [linkedMenu({ opensOnButtonPress: false })],
      unrelatedOpenMenuItems: ["Unarchive"],
    });
    await expect(unarchive(unopened.root)).resolves.toEqual({ status: "menu-missing" });
    expect(unopened.clicks).toEqual([]);

    const misbound = buildPage({
      buttonAttrs: { "aria-controls": "elsewhere" },
      menus: [linkedMenu({ items: ["Unarchive"] })],
    });
    await expect(unarchive(misbound.root)).resolves.toEqual({ status: "menu-missing" });
    expect(misbound.clicks).toEqual([]);
  });

  test("ensureChatGptConversationUnarchived fails closed when the archive state is unknown", async () => {
    const ready = { result: { value: { status: "ready" } } };
    const runtime = {
      evaluate: vi
        .fn()
        .mockResolvedValueOnce(ready)
        .mockResolvedValueOnce(ready)
        .mockResolvedValueOnce(ready)
        .mockResolvedValueOnce({ result: { value: { status: "menu-missing" } } }),
    };
    await expect(
      ensureChatGptConversationUnarchived(
        runtime as never,
        vi.fn() as never,
        "https://chatgpt.com/c/abc",
        1000,
        { sleep: async () => {} },
      ),
    ).rejects.toThrow(/archive-state-unknown/);
  });
});
