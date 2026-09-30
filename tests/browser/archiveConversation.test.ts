import { describe, expect, test, vi } from "vitest";
import {
  archiveChatGptConversation,
  buildArchiveConversationExpressionForTest,
  buildUnarchiveConversationExpressionsForTest,
  ensureChatGptConversationUnarchived,
  isProjectChatgptUrl,
  isTemporaryChatgptUrl,
  resolveBrowserArchiveDecision,
} from "../../src/browser/actions/archiveConversation.js";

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
      evaluate: vi.fn().mockResolvedValue({
        result: { value: { status: "ready", url: "https://chatgpt.com/c/abc" } },
      }),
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
