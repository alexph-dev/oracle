import { afterEach, expect, test, vi } from "vitest";
import { readFile } from "node:fs/promises";
import { createRemoteServer } from "../../src/remote/server.js";
import { resolveBrowserExecutor } from "../../src/browser/executor.js";

const getCookies = vi.hoisted(() =>
  vi.fn(async () => ({
    cookies: [
      { name: "__Secure-1PSID", value: "synthetic-host-session", domain: ".google.com" },
      { name: "__Secure-1PSIDTS", value: "synthetic-host-timestamp", domain: ".google.com" },
    ],
    warnings: [],
  })),
);
vi.mock("@steipete/sweet-cookie", () => ({ getCookies }));

afterEach(() => vi.restoreAllMocks());

test("remote Gemini continues the returned conversation through the real web protocol using host cookies", async () => {
  // Synthetic content in the same wire envelope used by the Gemini parser fixtures.
  const response = await readFile(
    new URL("../fixtures/gemini-web/remote-response.txt", import.meta.url),
    "utf8",
  );
  const requests: string[] = [];
  const continuationMetadata: unknown[] = [];
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
    const url = String(input);
    requests.push(url);
    const cookies = new Headers(init?.headers).get("cookie");
    expect(cookies).toContain("synthetic-host-session");
    expect(cookies).not.toContain("synthetic-client-session");
    if (url === "https://gemini.google.com/app")
      return new Response('<html>"SNlM0e":"synthetic-access-token"</html>');
    if (url.includes("/StreamGenerate")) {
      expect(String(init?.body)).toContain("fixture");
      const envelope = JSON.parse(new URLSearchParams(String(init?.body)).get("f.req")!);
      const payload = JSON.parse(envelope[1]);
      continuationMetadata.push(payload[2]);
      return new Response(response);
    }
    throw new Error(`Unexpected fixture request: ${url}`);
  });
  const server = await createRemoteServer({
    host: "127.0.0.1",
    cookieSyncDefault: true,
    logger: () => {},
  });
  try {
    const execute = await resolveBrowserExecutor(
      { model: "gemini-3.5-flash", geminiAllowModelFallback: false },
      { host: `127.0.0.1:${server.port}`, token: server.token },
    );
    const result = await execute({
      prompt: "fixture",
      model: "gemini-3.5-flash",
      config: {
        inlineCookies: [
          { name: "__Secure-1PSID", value: "synthetic-client-session", domain: ".google.com" },
        ],
      },
    });
    expect(result.answerText).toBe("ORACLE_REMOTE_GEMINI_392_OK");
    expect(result.geminiChatMetadata).toEqual(["c_synthetic", "r_synthetic", "rc_synthetic"]);
    expect(result.tabUrl).toBe("https://gemini.google.com/app/synthetic");
    const followup = await execute({
      prompt: "fixture follow-up",
      model: "gemini-3.5-flash",
      config: {
        resumeConversationUrl: result.tabUrl,
        geminiChatMetadata: result.geminiChatMetadata,
      },
    });
    expect(followup.answerText).toBe("ORACLE_REMOTE_GEMINI_392_OK");
    expect(continuationMetadata[1]).toEqual(["c_synthetic", "r_synthetic", "rc_synthetic"]);
    expect(getCookies).toHaveBeenCalledTimes(2);
    expect(requests).toHaveLength(4);
    expect(requests.every((url) => url.startsWith("https://gemini.google.com/"))).toBe(true);
  } finally {
    await server.close();
  }
});
