import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test, vi } from "vitest";
import { setOracleHomeDirOverrideForTest } from "../../src/oracleHome.js";
import { sessionStore } from "../../src/sessionStore.js";
import { performSessionRun } from "../../src/cli/sessionRunner.js";
import { resolveBrowserFollowupReference } from "../../src/cli/followup.js";
import type { BrowserSessionConfig } from "../../src/sessionStore.js";
import type { RunOracleOptions } from "../../src/oracle/types.js";

const { runGeminiWebWithFallback } = vi.hoisted(() => ({
  runGeminiWebWithFallback: vi.fn(),
}));
vi.mock("../../src/gemini-web/client.js", () => ({
  runGeminiWebWithFallback,
  saveFirstGeminiImageFromOutput: vi.fn(),
}));
vi.mock("../../src/cli/notifier.js", () => ({
  sendSessionNotification: vi.fn(),
  deriveNotificationSettingsFromMetadata: vi.fn(() => ({ enabled: false, sound: false })),
}));

let root: string | undefined;
afterEach(async () => {
  setOracleHomeDirOverrideForTest(null);
  if (root) await fs.rm(root, { recursive: true, force: true });
  runGeminiWebWithFallback.mockReset();
});

test.each(["gemini-3.5-flash", "gemini-3.1-flash-lite"] as const)(
  "persists Gemini replies and resumes the parent's effective model %s",
  async (effectiveModel) => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), "oracle-gemini-session-"));
    setOracleHomeDirOverrideForTest(root);
    const firstMetadata = ["c_abc123", "r_first", "rc_first", null, "opaque"];
    const secondMetadata = ["c_abc123", "r_second", "rc_second", null, "opaque-next"];
    const browserConfig: BrowserSessionConfig = {
      manualLogin: true,
      manualLoginProfileDir: "/tmp/gemini-profile",
      hideWindow: true,
      inlineCookies: [
        { name: "__Secure-1PSID", value: "fixture", domain: ".google.com" },
        { name: "__Secure-1PSIDTS", value: "fixture", domain: ".google.com" },
      ],
    };
    const options = {
      model: "gemini-3.5-flash" as const,
      mode: "browser" as const,
      prompt: "Remember the color blue.",
      browserConfig,
    };
    const first = await sessionStore.createSession(options, root);
    runGeminiWebWithFallback.mockResolvedValueOnce({
      text: "Remembered.",
      thoughts: null,
      images: [],
      metadata: firstMetadata,
      effectiveModel,
      rawResponseText: "",
    });
    const run = async (
      sessionMeta: typeof first,
      runOptions: RunOracleOptions & { browserConfig: BrowserSessionConfig },
    ) => {
      await performSessionRun({
        sessionMeta,
        runOptions,
        mode: "browser",
        browserConfig: runOptions.browserConfig,
        cwd: root!,
        log: () => {},
        write: () => true,
        version: "test",
        notifications: { enabled: false, sound: false },
        muteStdout: true,
      });
    };
    const updateSession = vi.spyOn(sessionStore, "updateSession");
    try {
      await run(first, options);
      const savedFirst = await sessionStore.readSession(first.id);
      expect(savedFirst?.browser?.runtime).toMatchObject({
        geminiChatMetadata: firstMetadata,
        conversationId: "c_abc123",
        tabUrl: "https://gemini.google.com/app/abc123",
      });
      expect(updateSession).toHaveBeenCalledWith(
        first.id,
        expect.objectContaining({
          status: "running",
          browser: expect.objectContaining({
            runtime: expect.objectContaining({ geminiChatMetadata: firstMetadata }),
          }),
        }),
      );
      const followup = await resolveBrowserFollowupReference(first.id, sessionStore);
      expect(followup?.model).toBe(effectiveModel);
      expect(followup?.browserConfig).toMatchObject({
        manualLoginProfileDir: "/tmp/gemini-profile",
        hideWindow: true,
      });
      const nextOptions = {
        ...options,
        prompt: "Which color?",
        model: followup!.model,
        browserConfig: followup!.browserConfig,
        followupSessionId: followup!.sessionId,
        browserResumeConversationUrl: followup!.resumeConversationUrl,
      };
      const second = await sessionStore.createSession(nextOptions, root);
      runGeminiWebWithFallback.mockImplementationOnce(async (input) => {
        expect(input.chatMetadata).toEqual(firstMetadata);
        expect(input.model).toBe(effectiveModel);
        expect(input.allowModelFallback).toBe(false);
        return {
          text: "Blue.",
          thoughts: null,
          images: [],
          metadata: secondMetadata,
          effectiveModel,
          rawResponseText: "",
        };
      });
      await run(second, nextOptions);
      const savedSecond = await sessionStore.readSession(second.id);
      expect(savedSecond?.status).toBe("completed");
      expect(savedSecond?.options.followupSessionId).toBe(first.id);
      expect(savedSecond?.browser?.runtime?.geminiChatMetadata).toEqual(secondMetadata);
      expect(
        (await resolveBrowserFollowupReference(second.id, sessionStore))?.browserConfig
          .geminiChatMetadata,
      ).toEqual(secondMetadata);
      expect(
        (await sessionStore.readSession(first.id))?.browser?.runtime?.geminiChatMetadata,
      ).toEqual(firstMetadata);
    } finally {
      updateSession.mockRestore();
    }
  },
);
