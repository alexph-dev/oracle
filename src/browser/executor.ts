import type { RunOracleOptions } from "../oracle/types.js";
import type { BrowserRunOptions, BrowserRunResult } from "./types.js";
import { isGeminiPickerModel } from "../gemini-web/models.js";
import { enforceGeminiOnly, resolveBrowserProvider } from "./provider.js";

export type BrowserExecutor = (options: BrowserRunOptions) => Promise<BrowserRunResult>;

export type BrowserExecutorOptions = Pick<
  RunOracleOptions,
  | "model"
  | "youtube"
  | "generateImage"
  | "editImage"
  | "outputPath"
  | "aspectRatio"
  | "geminiShowThoughts"
  | "geminiAllowModelFallback"
  | "geminiBrowserMode"
>;

export async function resolveBrowserExecutor(
  options: BrowserExecutorOptions,
  remote?: { host: string; token?: string },
): Promise<BrowserExecutor> {
  const provider = resolveBrowserProvider(options.model);
  enforceGeminiOnly("browser", [options.model]);
  if (!provider) {
    throw new Error(`Unsupported browser model: ${options.model}. Use a GPT or Gemini model.`);
  }
  if (options.geminiBrowserMode && options.geminiBrowserMode !== "auto" && provider !== "gemini") {
    throw new Error("Explicit Gemini browser transport requires a Gemini model.");
  }
  if (remote) {
    if (options.geminiBrowserMode && options.geminiBrowserMode !== "auto") {
      throw new Error(
        "Explicit Gemini browser transport is supported with local Chrome only; omit --remote-host.",
      );
    }
    const { createRemoteBrowserExecutor } = await import("../remote/client.js");
    return createRemoteBrowserExecutor({ ...remote, runOptions: options });
  }
  if (isGeminiPickerModel(options.model)) {
    if (options.geminiBrowserMode === "http") {
      throw new Error(`The verified ${options.model} web route requires the browser model picker.`);
    }
    if (options.generateImage || options.editImage || options.youtube) {
      throw new Error(
        `The ${options.model} browser picker route supports text reviews and file attachments.`,
      );
    }
    const { runNeonBrowser } = await import("../gemini-web/neonBrowser.js");
    const model = options.model;
    return (runOptions) => runNeonBrowser({ ...runOptions, model });
  }
  if (provider === "gemini") {
    const { createGeminiWebExecutor } = await import("../gemini-web/index.js");
    return createGeminiWebExecutor({
      youtube: options.youtube,
      generateImage: options.generateImage,
      editImage: options.editImage,
      outputPath: options.outputPath,
      aspectRatio: options.aspectRatio,
      showThoughts: options.geminiShowThoughts,
      allowModelFallback: options.geminiAllowModelFallback,
      browserMode: options.geminiBrowserMode,
    });
  }
  return (await import("../browserMode.js")).runBrowserMode;
}
