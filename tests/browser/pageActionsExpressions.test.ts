import { describe, expect, test } from "vitest";
import { readAssistantSnapshot } from "../../src/browser/actions/assistantResponse.js";
import {
  buildAssistantExtractorForTest,
  buildAssistantSnapshotExpressionForTest,
  buildConversationDebugExpressionForTest,
  buildMarkdownFallbackExtractorForTest,
  buildCopyExpressionForTest,
  buildUserTurnAttachmentExpressionForTest,
  isRetryAssistantUiErrorText,
} from "../../src/browser/pageActions.ts";
import {
  CONVERSATION_TURN_CONTAINER_SELECTOR,
  CONVERSATION_TURN_SELECTOR,
  ASSISTANT_ROLE_SELECTOR,
} from "../../src/browser/constants.ts";

describe("browser automation expressions", () => {
  test("classifies only a failed assistant turn with a visible Retry control", () => {
    expect(isRetryAssistantUiErrorText("Something went wrong.", true)).toBe(true);
    expect(isRetryAssistantUiErrorText("Something went wrong.", false)).toBe(false);
    expect(isRetryAssistantUiErrorText("Retry the calculation with another input.", true)).toBe(
      false,
    );
  });

  test("assistant extractor references constants", () => {
    const expression = buildAssistantExtractorForTest("capture");
    expect(expression).toContain(JSON.stringify(CONVERSATION_TURN_SELECTOR));
    expect(expression).toContain(JSON.stringify(ASSISTANT_ROLE_SELECTOR));
  });

  test("assistant extractor treats image-only ChatGPT turns as responses", () => {
    const expression = buildAssistantExtractorForTest("capture");
    expect(expression).toContain("/backend-api/estuary/content?id=file_");
    expect(expression).toContain("Generated image.");
    expect(expression).toContain("stopped thinking edit");
    expect(expression).toContain("thought for");
  });

  test.each(
    [0, 6, 100].flatMap((offset) => [
      { offset, failed: false },
      { offset, failed: true },
    ]),
  )(
    "assistant capture retains the turn boundary at offset $offset (failed=$failed)",
    async ({ offset, failed }) => {
      const answer = failed ? "Something went wrong." : "old answer";
      const expected = {
        text: answer,
        turnIndex: offset + 1,
        ...(failed ? { uiError: "temporary_unavailable" } : {}),
      };
      class FakeElement {
        readonly dataset: Record<string, string> = {};

        constructor(
          private readonly attributes: Record<string, string>,
          readonly innerText = "",
          private readonly children: FakeElement[] = [],
        ) {}

        get textContent(): string {
          return this.innerText;
        }

        get innerHTML(): string {
          return this.innerText;
        }

        getAttribute(name: string): string | null {
          return this.attributes[name] ?? null;
        }

        matches(): boolean {
          return false;
        }

        querySelector(selector: string): FakeElement | null {
          if (selector === ASSISTANT_ROLE_SELECTOR) {
            return (
              this.children.find(
                (child) => child.getAttribute("data-message-author-role") === "assistant",
              ) ?? null
            );
          }
          return null;
        }

        querySelectorAll(selector: string): FakeElement[] {
          return selector === 'button, [role="button"]'
            ? this.children.filter((child) => child.getAttribute("role") === "button")
            : [];
        }

        getBoundingClientRect() {
          return { width: 80, height: 24, top: 0, left: 0, right: 80, bottom: 24 };
        }
      }

      const nestedUser = new FakeElement({ "data-message-author-role": "user" }, "old prompt");
      const nestedAssistant = new FakeElement({ "data-message-author-role": "assistant" }, answer);
      const userTurn = new FakeElement(
        { "data-testid": `conversation-turn-${offset}` },
        "old prompt",
        [nestedUser],
      );
      const assistantTurn = new FakeElement(
        { "data-testid": `conversation-turn-${offset + 1}` },
        answer,
        [nestedAssistant, ...(failed ? [new FakeElement({ role: "button" }, "Retry")] : [])],
      );
      const document = {
        querySelector: () => null,
        querySelectorAll: (selector: string) => {
          if (selector === CONVERSATION_TURN_CONTAINER_SELECTOR) return [userTurn, assistantTurn];
          if (selector === CONVERSATION_TURN_SELECTOR) {
            return [userTurn, nestedUser, assistantTurn, nestedAssistant];
          }
          return [];
        },
      };
      const window = {
        innerHeight: 900,
        innerWidth: 1200,
        getComputedStyle: () => ({ display: "block", visibility: "visible", opacity: "1" }),
      };
      const expression = buildAssistantExtractorForTest("capture");
      const result = Function(
        "document",
        "HTMLElement",
        "window",
        `${expression}; return capture();`,
      )(document, FakeElement, window) as { text?: string; turnIndex?: number } | null;

      expect(result).toMatchObject(expected);
      const runtime = {
        evaluate: async ({ expression }: { expression: string }) => ({
          result: {
            value: Function(
              "document",
              "HTMLElement",
              "window",
              `return ${expression};`,
            )(document, FakeElement, window),
          },
        }),
      };
      expect(await readAssistantSnapshot(runtime as never, offset + 1)).toMatchObject(expected);
      expect(await readAssistantSnapshot(runtime as never, offset + 2)).toBeNull();
    },
  );

  test("conversation debug expression references conversation selector", () => {
    const expression = buildConversationDebugExpressionForTest();
    expect(expression).toContain(JSON.stringify(CONVERSATION_TURN_SELECTOR));
  });

  test("assistant snapshot expression guards against conversation drift", () => {
    const expression = buildAssistantSnapshotExpressionForTest(4, "conv-123");
    expect(expression).toContain('const EXPECTED_CONVERSATION_ID = "conv-123"');
    expect(expression).toContain("currentConversationId !== EXPECTED_CONVERSATION_ID");
    expect(expression).toContain("return null;");
  });

  test("markdown fallback filters user turns and respects assistant indicators", () => {
    const expression = buildMarkdownFallbackExtractorForTest("2");
    expect(expression).not.toContain("const MIN_TURN_INDEX = (MIN_TURN_INDEX");
    expect(expression).toContain("const __minTurn");
    expect(expression).toContain("role !== 'user'");
    expect(expression).toContain("copy-turn-action-button");
    expect(expression).toContain(CONVERSATION_TURN_SELECTOR);
    expect(expression).toContain("turn.contains?.(node)");
  });

  test("markdown fallback does not self-reference MIN_TURN_INDEX literal", () => {
    const expression = buildMarkdownFallbackExtractorForTest("MIN_TURN_INDEX");
    expect(expression).toContain("MIN_TURN_INDEX");
    expect(expression).not.toContain("const MIN_TURN_INDEX = (MIN_TURN_INDEX");
    expect(expression).toContain("const __minTurn");
  });

  test("copy expression scopes to assistant turn buttons", () => {
    const expression = buildCopyExpressionForTest({});
    expect(expression).toContain(JSON.stringify(CONVERSATION_TURN_SELECTOR));
    expect(expression).toContain(ASSISTANT_ROLE_SELECTOR);
    expect(expression).toContain("isAssistantTurn");
    expect(expression).toContain("copy-turn-action-button");
  });

  test("user-turn attachment expression requires non-empty prompt text for prefix fallback", () => {
    const expression = buildUserTurnAttachmentExpressionForTest({
      expectedPromptPrefix: "expected prompt text",
    });
    expect(expression).toContain("const textPrefix = text.slice");
    expect(expression).toContain("text.length > 0");
    expect(expression).toContain("textPrefix.length > 0");
  });
});
