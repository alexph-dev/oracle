export const GEMINI_CONVERSATION_URL =
  /^https:\/\/gemini\.google\.com\/(?:u\/\d+\/)?app\/[a-zA-Z0-9_-]+$/;

/** Gemini's continuation tuple; retain opaque trailing fields exactly as returned. */
export type GeminiChatMetadata = [string, string, string, ...unknown[]];

export function requireGeminiChatMetadata(value: unknown): GeminiChatMetadata {
  if (
    !Array.isArray(value) ||
    !/^c_[a-zA-Z0-9_-]+$/.test(typeof value[0] === "string" ? value[0] : "") ||
    !/^r_[a-zA-Z0-9_-]+$/.test(typeof value[1] === "string" ? value[1] : "") ||
    !/^rc_[a-zA-Z0-9_-]+$/.test(typeof value[2] === "string" ? value[2] : "")
  ) {
    throw new Error(
      "Gemini conversation metadata is missing or invalid; cannot continue this conversation.",
    );
  }
  return value as GeminiChatMetadata;
}

export function geminiConversationUrl(metadata: GeminiChatMetadata): string {
  return `https://gemini.google.com/app/${metadata[0].slice(2)}`;
}

export function requireMatchingGeminiConversationUrl(
  value: string | null | undefined,
  metadata: GeminiChatMetadata,
): void {
  if (value != null && value !== geminiConversationUrl(metadata)) {
    throw new Error("Gemini conversation URL does not match its saved conversation metadata.");
  }
}

export interface GeminiWebOptions {
  allowModelFallback?: boolean;
  browserMode?: "auto" | "http" | "dom";
  youtube?: string;
  generateImage?: string;
  editImage?: string;
  outputPath?: string;
  showThoughts?: boolean;
  aspectRatio?: string;
}

export interface GeminiWebResponse {
  text: string | null;
  thoughts: string | null;
  has_images: boolean;
  image_count: number;
  error?: string;
}
