import { rm } from "node:fs/promises";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { runBrowserMode } from "../../src/browser/index.js";
import { BrowserAutomationError } from "../../src/oracle/errors.js";

const mocks = vi.hoisted(() => ({
  enableNetwork: vi.fn(),
  navigate: vi.fn(),
  closeTab: vi.fn(),
  closeRemote: vi.fn(),
  closeClient: vi.fn(),
  killChrome: vi.fn(),
  profileDirs: [] as string[],
}));

vi.mock("../../src/browser/chromeLifecycle.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../../src/browser/chromeLifecycle.js")>();
  const client = {
    on: vi.fn(),
    close: mocks.closeClient,
    Network: { enable: mocks.enableNetwork, clearBrowserCookies: vi.fn() },
    Page: { enable: vi.fn() },
    Runtime: { enable: vi.fn() },
    Target: {
      getTargets: vi.fn(async () => ({
        targetInfos: [{ targetId: "other-run", type: "page" }],
      })),
    },
  };
  return {
    ...original,
    launchChrome: vi.fn(async (_config, profileDir: string) => {
      mocks.profileDirs.push(profileDir);
      return { port: 9222, pid: 1234, kill: mocks.killChrome };
    }),
    registerTerminationHooks: vi.fn(() => vi.fn()),
    connectWithNewTab: vi.fn(async () => ({ client, targetId: "owned-run" })),
    connectToRemoteChrome: vi.fn(async () => ({
      client,
      targetId: "owned-run",
      close: mocks.closeRemote,
    })),
    closeTab: mocks.closeTab,
    ensureChromePageTargetAfterClose: vi.fn(async () => "other-run"),
  };
});

vi.mock("../../src/browser/pageActions.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/browser/pageActions.js")>()),
  navigateToChatGPT: mocks.navigate,
  installJavaScriptDialogAutoDismissal: vi.fn(() => vi.fn()),
}));

vi.mock("../../src/browser/cookies.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../src/browser/cookies.js")>()),
  clearStaleChatGptConversationCookies: vi.fn(),
}));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.enableNetwork.mockResolvedValue(undefined);
  mocks.closeTab.mockResolvedValue(true);
  mocks.navigate.mockRejectedValue(new Error("Navigation failed"));
});

afterEach(async () => {
  await Promise.all(
    mocks.profileDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })),
  );
});

describe.each(["local", "remote"] as const)("%s failed-run target cleanup", (mode) => {
  test.each([
    { failure: "before navigation", cleanup: true, close: true },
    { failure: "before navigation", cleanup: false, close: false },
    { failure: "after navigation starts", cleanup: true, close: false },
    { failure: "recoverable challenge", cleanup: true, close: false },
  ])(
    "$failure, cleanup=$cleanup retains recovery or closes only the unused target",
    async ({ failure, cleanup, close }) => {
      const error =
        failure === "recoverable challenge"
          ? new BrowserAutomationError("Cloudflare challenge", { stage: "cloudflare-challenge" })
          : new Error("Setup failed");
      if (failure === "after navigation starts") {
        mocks.navigate.mockRejectedValue(error);
      } else {
        mocks.enableNetwork.mockRejectedValue(error);
      }
      await expect(
        runBrowserMode({
          prompt: "A cleanup regression prompt",
          config: {
            manualLogin: false,
            keepBrowser: true,
            headless: failure !== "recoverable challenge",
            ...(mode === "remote" ? { remoteChrome: { host: "127.0.0.1", port: 9222 } } : {}),
          },
          closeOwnedTabOnComplete: cleanup,
        }),
      ).rejects.toThrow(
        failure === "recoverable challenge" ? /Cloudflare challenge/ : error.message,
      );

      if (mode === "local") {
        if (close)
          expect(mocks.closeTab).toHaveBeenCalledExactlyOnceWith(
            9222,
            "owned-run",
            expect.any(Function),
            "127.0.0.1",
          );
        else expect(mocks.closeTab).not.toHaveBeenCalled();
      } else {
        expect(mocks.closeRemote).toHaveBeenCalledExactlyOnceWith({ preserveTarget: !close });
      }
      expect(mocks.killChrome).not.toHaveBeenCalled();
    },
  );
});
