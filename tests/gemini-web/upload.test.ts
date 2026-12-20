import { afterEach, describe, expect, it, vi } from "vitest";
import os from "node:os";
import path from "node:path";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { runGeminiWebOnce } from "../../src/gemini-web/client.js";

function makeRawResponseWithBody(body: unknown): string {
  const responseJson = [[null, null, JSON.stringify(body)]];
  return `)]}'\n\n${JSON.stringify(responseJson)}`;
}

describe("gemini-web uploads", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each([
    { model: "gemini-3.5-flash", hash: "56fdd199312815e2", modelCode: 1, thinkingCode: 1 },
    { model: "gemini-4-argon", hash: "95a4c0abcba24364", modelCode: 8, thinkingCode: 2 },
  ] as const)("serializes mime metadata and model selection for $model", async (spec) => {
    const { model, hash, modelCode, thinkingCode } = spec;
    const tempDir = await mkdtemp(path.join(os.tmpdir(), "oracle-gemini-upload-"));
    const imagePath = path.join(tempDir, "input.png");
    const textPath = path.join(tempDir, "notes.txt");
    await writeFile(
      imagePath,
      Buffer.from(
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/Pm2zXwAAAABJRU5ErkJggg==",
        "base64",
      ),
    );
    await writeFile(textPath, "hello from oracle", "utf8");

    const uploadBodies: Array<{ name: string; type: string }> = [];
    let requestPayload: unknown[] | null = null;
    let modelHeader: string | null = null;
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === "https://gemini.google.com/app") {
        return new Response('<html>"SNlM0e":"test-access-token"</html>', { status: 200 });
      }
      if (url === "https://content-push.googleapis.com/upload") {
        const form = init?.body as FormData;
        const file = form.get("file");
        expect(file).toBeInstanceOf(Blob);
        uploadBodies.push({
          name: file instanceof File ? file.name : "",
          type: file instanceof Blob ? file.type : "",
        });
        return new Response(`upload-${uploadBodies.length}`, { status: 200 });
      }
      if (url.includes("/StreamGenerate")) {
        modelHeader = new Headers(init?.headers).get("x-goog-ext-525001261-jspb");
        const params = new URLSearchParams(String(init?.body ?? ""));
        const fReq = params.get("f.req");
        expect(fReq).toBeTruthy();
        const outer = JSON.parse(fReq ?? "[]") as [unknown, string];
        requestPayload = JSON.parse(outer[1]) as unknown[];
        const candidate: unknown[] = [];
        candidate[0] = "rcid-1";
        candidate[1] = ["Upload ok"];
        const body: unknown[] = [];
        body[1] = ["cid", "rid", "rcid-1"];
        body[4] = [candidate];
        return new Response(makeRawResponseWithBody(body), { status: 200 });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });

    try {
      const result = await runGeminiWebOnce({
        prompt: "Describe the attachments.",
        files: [imagePath, textPath],
        model,
        cookieMap: { sid: "cookie" },
      });

      expect(result.text).toBe("Upload ok");
      expect(uploadBodies).toEqual([
        { name: "input.png", type: "image/png" },
        { name: "notes.txt", type: "application/octet-stream" },
      ]);
      expect(requestPayload).toHaveLength(97);
      expect(requestPayload?.[0]).toEqual([
        "Describe the attachments.",
        0,
        null,
        [
          [["upload-1", 1, null, "image/png"], "input.png"],
          [["upload-2", 1, null, "application/octet-stream"], "notes.txt"],
        ],
        null,
        null,
        0,
      ]);
      expect(requestPayload?.[79]).toBe(modelCode);
      expect.soft(requestPayload?.[80]).toBe(thinkingCode);
      expect(JSON.parse(modelHeader ?? "null")).toEqual([
        1,
        null,
        null,
        null,
        hash,
        null,
        null,
        1,
        [4, 5, 6, 8],
        null,
        null,
        2,
        null,
        null,
        modelCode,
        thinkingCode,
        expect.stringMatching(/^[0-9A-F-]{36}$/),
      ]);
      expect(fetchMock).toHaveBeenCalledTimes(4);
    } finally {
      await rm(tempDir, { recursive: true, force: true });
    }
  });
});
