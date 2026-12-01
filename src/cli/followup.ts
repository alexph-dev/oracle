import type { BrowserSessionConfig, SessionMetadata } from "../sessionStore.js";
import { CHATGPT_URL } from "../browser/constants.js";
import { buildConversationUrl } from "../browser/reattachHelpers.js";
import { resolveRecoveryUrl } from "../browser/recoverConversation.js";
import { isRecoverableChatGptConversationUrl } from "../browser/reattachability.js";
import { DEFAULT_MODEL } from "../oracle/config.js";
import type { ModelName } from "../oracle/types.js";
import { isGeminiWebModelId } from "../gemini-web/models.js";
import {
  geminiConversationUrl,
  requireGeminiChatMetadata,
  requireMatchingGeminiConversationUrl,
} from "../gemini-web/types.js";

export interface BrowserFollowupResolution {
  sessionId: string;
  resumeConversationUrl: string;
  model: ModelName;
  browserConfig: BrowserSessionConfig;
}

export interface FollowupSessionReader {
  readSession(sessionId: string): Promise<SessionMetadata | null>;
}

/**
 * Resolve the ChatGPT conversation URL to reopen for a browser follow-up.
 *
 * Reuses the same recoverable-URL gate as conversation recovery
 * (`resolveRecoveryUrl`): prefer the post-harvest URL, fall back to the
 * runtime tab URL, and reject home / project-shell / external URLs via
 * `isRecoverableChatGptConversationUrl`. Only when neither candidate is a
 * recoverable `chatgpt.com/c/<id>` URL do we rebuild from a stored
 * `conversationId` against the session's ChatGPT base — and that rebuilt URL is
 * gated too. This prevents a stale or attacker-controlled URL in session
 * metadata from navigating the signed-in browser profile somewhere unintended.
 */
export function resolveBrowserResumeConversationUrl(
  metadata: SessionMetadata,
  fallbackBaseUrl = CHATGPT_URL,
): string | null {
  const gatedUrl = resolveRecoveryUrl(metadata);
  if (gatedUrl) {
    return gatedUrl;
  }
  const conversationId = metadata.browser?.runtime?.conversationId?.trim();
  if (!conversationId) {
    return null;
  }
  const baseUrl = metadata.browser?.config?.url ?? fallbackBaseUrl;
  const built = buildConversationUrl({ conversationId }, baseUrl);
  if (built && isRecoverableChatGptConversationUrl(built)) {
    return built;
  }
  return null;
}

export async function resolveBrowserFollowupReference(
  value: string,
  store: FollowupSessionReader,
): Promise<BrowserFollowupResolution | null> {
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith("resp_")) {
    return null;
  }

  const metadata = await store.readSession(trimmed);
  if (!metadata) {
    return null;
  }
  const mode = metadata.mode ?? metadata.options?.mode;
  const hasBrowserMetadata = Boolean(
    metadata.browser?.runtime || metadata.browser?.config || metadata.options?.browserConfig,
  );
  if (mode !== "browser" && !hasBrowserMetadata) {
    return null;
  }

  const parentBrowserConfig = metadata.options?.browserConfig ?? metadata.browser?.config;
  const storedModel = metadata.options?.model ?? metadata.model;
  const runtime = metadata.browser?.runtime;
  const isGemini =
    (typeof storedModel === "string" && storedModel.startsWith("gemini")) ||
    runtime?.geminiChatMetadata != null ||
    runtime?.tabUrl?.startsWith("https://gemini.google.com/");
  if (isGemini) {
    if (!parentBrowserConfig) {
      throw new Error(`Session ${trimmed} is missing its stored browser configuration.`);
    }
    if (storedModel === "gemini-4-neon" || storedModel === "gemini-4-carbon") {
      const resumeConversationUrl = runtime?.tabUrl;
      if (
        !resumeConversationUrl ||
        !/^https:\/\/gemini\.google\.com\/app\/[a-f0-9]+$/.test(resumeConversationUrl)
      ) {
        throw new Error("The Neon session has no saved Gemini conversation URL.");
      }
      if (runtime?.conversationId !== resumeConversationUrl.split("/").at(-1)) {
        throw new Error("The saved Neon conversation ID does not match its URL.");
      }
      return {
        sessionId: metadata.id,
        model: storedModel,
        resumeConversationUrl,
        browserConfig: { ...parentBrowserConfig, browserTabRef: null, resumeConversationUrl },
      };
    }
    if (!isGeminiWebModelId(storedModel)) {
      throw new Error(`Session ${trimmed} is missing a supported saved Gemini model.`);
    }
    const model = metadata.browser?.modelSelection?.resolvedLabel ?? storedModel;
    if (!isGeminiWebModelId(model)) {
      throw new Error(`Session ${trimmed} has an unsupported effective Gemini model.`);
    }
    // The input config contains the parent's turn; only runtime owns the latest reply.
    const chatMetadata = requireGeminiChatMetadata(runtime?.geminiChatMetadata);
    requireMatchingGeminiConversationUrl(runtime?.tabUrl, chatMetadata);
    if (runtime?.conversationId != null && runtime.conversationId !== chatMetadata[0]) {
      throw new Error(`Session ${trimmed} has conflicting Gemini conversation metadata.`);
    }
    const resumeConversationUrl = geminiConversationUrl(chatMetadata);
    return {
      sessionId: metadata.id,
      resumeConversationUrl,
      model: model as ModelName,
      browserConfig: {
        ...parentBrowserConfig,
        browserTabRef: null,
        resumeConversationUrl,
        geminiChatMetadata: chatMetadata,
        researchMode: "off",
        archiveConversations: "never",
      },
    };
  }

  const resumeConversationUrl = resolveBrowserResumeConversationUrl(metadata);
  if (!resumeConversationUrl) {
    throw new Error(
      `Session ${trimmed} is a browser session but does not contain a ChatGPT conversation URL. Run "oracle status --hours 72 --limit 20" to list recent sessions.`,
    );
  }
  if (!parentBrowserConfig) {
    throw new Error(`Session ${trimmed} is missing its stored browser configuration.`);
  }
  const model =
    typeof storedModel === "string" && storedModel.startsWith("gpt-")
      ? (storedModel as ModelName)
      : DEFAULT_MODEL;
  return {
    sessionId: metadata.id,
    resumeConversationUrl,
    model,
    browserConfig: {
      ...parentBrowserConfig,
      browserTabRef: null,
      resumeConversationUrl,
      researchMode: "off",
      archiveConversations: "never",
    },
  };
}
