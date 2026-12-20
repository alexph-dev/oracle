export function resolveBrowserProvider(model: unknown): "chatgpt" | "gemini" | undefined {
  if (typeof model !== "string") return undefined;
  const normalized = model.trim().toLowerCase();
  if (normalized.startsWith("gemini")) return "gemini";
  if (normalized.startsWith("gpt-")) return "chatgpt";
  return undefined;
}

export function resolveRemoteBrowserModel(
  model: unknown,
  desiredModel: unknown,
): string | undefined {
  if (model !== undefined) {
    if (typeof model === "string" && resolveBrowserProvider(model)) return model;
    throw new Error(`Unsupported browser model: ${String(model)}. Use a GPT or Gemini model.`);
  }
  if (typeof desiredModel === "string" && resolveBrowserProvider(desiredModel)) return desiredModel;
  // Older ChatGPT clients send only a picker label, or omit the selection entirely.
  if (
    desiredModel == null ||
    (typeof desiredModel === "string" &&
      /^(?:|latest|auto|pro|thinking|instant)(?:\s.*)?$/i.test(desiredModel.trim()))
  )
    return undefined;
  throw new Error(`Unsupported browser model: ${String(desiredModel)}. Use a GPT or Gemini model.`);
}

export function enforceGeminiOnly(mode: string, models: readonly unknown[]): void {
  if (
    process.env.ORACLE_GEMINI_ONLY === "1" &&
    (mode !== "browser" ||
      models.length === 0 ||
      models.some((model) => resolveBrowserProvider(model) !== "gemini"))
  ) {
    throw new Error("Oracle is configured for Gemini web only. Use native Codex for Astra.");
  }
}
