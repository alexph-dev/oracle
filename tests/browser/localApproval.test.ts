import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { startLocalBrowserApproval } from "../../src/browser/localApproval.js";

const spawnMock = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn: spawnMock }));
const endpoint = "ws://127.0.0.1:9222/devtools/browser/abc";
const platform = Object.getOwnPropertyDescriptor(process, "platform")!;

function child(pid = 32001) {
  return Object.assign(new EventEmitter(), { pid, stdout: new PassThrough() });
}

beforeEach(() => {
  vi.useFakeTimers();
  Object.defineProperty(process, "platform", { value: "darwin" });
  vi.spyOn(process, "kill").mockReturnValue(true);
  spawnMock.mockReset();
});
afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  Object.defineProperty(process, "platform", platform);
});

describe("pending local browser approval", () => {
  test("does not probe a handshake that settles immediately", async () => {
    const stop = startLocalBrowserApproval(endpoint, vi.fn<(message: string) => void>());
    stop();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(spawnMock).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  test("passes the exact websocket to one bounded helper and stops its entire process group", async () => {
    vi.stubEnv("BU_CDP_WS", "ws://unrelated.example:9222/devtools/browser/other");
    vi.stubEnv("BU_CDP_URL", "http://unrelated.example:9222");
    const owned = child();
    spawnMock.mockReturnValue(owned);
    const logger = vi.fn();
    const stop = startLocalBrowserApproval(endpoint, logger);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(spawnMock).toHaveBeenCalledOnce();
    expect(spawnMock).toHaveBeenCalledWith("browser-harness", ["mac-approve"], {
      env: expect.objectContaining({ BU_CDP_WS: endpoint, BU_CDP_URL: "" }),
      detached: true,
      stdio: ["ignore", "pipe", "ignore"],
    });
    stop();
    expect(process.kill).toHaveBeenCalledWith(-owned.pid, "SIGTERM");
    owned.stdout.write("ready\n");
    owned.emit("close", 0);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(logger).not.toHaveBeenCalled();
    expect(spawnMock).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  test("retries an absent sheet sequentially and does not equate an accepted sheet with connection success", async () => {
    const first = child();
    const second = child(32002);
    spawnMock.mockReturnValueOnce(first).mockReturnValueOnce(second);
    const logger = vi.fn();
    const stop = startLocalBrowserApproval(endpoint, logger);
    await vi.advanceTimersByTimeAsync(300);
    first.stdout.write("not-found: pending sheet\n");
    first.emit("close", 1);
    await vi.advanceTimersByTimeAsync(299);
    expect(spawnMock).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    second.stdout.write("ready\n");
    second.emit("close", 0);
    expect(logger).toHaveBeenCalledWith(expect.stringContaining("sheet accepted"));
    expect(vi.getTimerCount()).toBe(1);
    stop();
    expect(vi.getTimerCount()).toBe(0);
  });

  test("bounds a hung probe and terminates descendants", async () => {
    const owned = child();
    spawnMock.mockReturnValue(owned);
    const logger = vi.fn();
    startLocalBrowserApproval(endpoint, logger);
    await vi.advanceTimersByTimeAsync(6_300);
    expect(process.kill).toHaveBeenCalledWith(-owned.pid, "SIGTERM");
    expect(logger).toHaveBeenCalledWith(expect.stringContaining("manual browser approval"));
    expect(vi.getTimerCount()).toBe(0);
  });

  test.each(["setup-required", "accessibility-required", "error"])(
    "stops probing on %s without failing the caller's handshake",
    async (status) => {
      const owned = child();
      spawnMock.mockReturnValue(owned);
      startLocalBrowserApproval(endpoint, vi.fn<(message: string) => void>());
      await vi.advanceTimersByTimeAsync(300);
      owned.stdout.write(`${status}: unavailable\n`);
      owned.emit("close", 1);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(spawnMock).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  test("missing helper leaves manual approval available", async () => {
    const owned = child();
    spawnMock.mockReturnValue(owned);
    const logger = vi.fn();
    startLocalBrowserApproval(endpoint, logger);
    await vi.advanceTimersByTimeAsync(300);
    owned.emit("error", Object.assign(new Error("missing"), { code: "ENOENT" }));
    owned.emit("close", -2);
    expect(logger).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  test.each([
    "ws://remote.example:9222/devtools/browser/abc",
    "ws://100.64.1.2:9222/devtools/browser/abc",
    "wss://127.0.0.1:9222/devtools/browser/abc",
    "ws://127.0.0.1:9222/devtools/page/abc",
    "ws://127.0.0.1:9222/devtools/browser/abc?token=value",
    "ws://user@127.0.0.1:9222/devtools/browser/abc",
    "not-a-url",
  ])("never starts native approval for %s", async (url) => {
    const stop = startLocalBrowserApproval(url, vi.fn<(message: string) => void>());
    await vi.advanceTimersByTimeAsync(10_000);
    expect(spawnMock).not.toHaveBeenCalled();
    stop();
  });

  test("does not use macOS approval on other platforms", async () => {
    Object.defineProperty(process, "platform", { value: "linux" });
    const stop = startLocalBrowserApproval(endpoint, vi.fn<(message: string) => void>());
    await vi.advanceTimersByTimeAsync(10_000);
    expect(spawnMock).not.toHaveBeenCalled();
    stop();
  });
});
