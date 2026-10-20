import { describe, expect, test, vi } from "vitest";
import { chatgptDomProvider } from "../../src/browser/providers/chatgptDomProvider.js";
import { FakeDocument, FakeElement } from "./domFixture.js";

const prompt = "Continue the saved review with the same acceptance criteria.";
const longPrompt =
  "Review the saved design against the agreed acceptance criteria, explain any remaining blocker, and identify the evidence needed to resolve each open question. " +
  "Include the detailed implementation findings, relevant failure modes, and recommended corrections for every affected component.";

// Chat/Work's observed shape: an exchange UUID wraps nested search units,
// without data-message-author-role, data-message-id, or conversation test IDs.
function exchange(key: string, index: number, user = prompt, assistant = "Completed answer") {
  const unit = `fallback-turn-${index}`;
  return new FakeElement("div", { "data-turn-key": key }, [
    new FakeElement("div", { "data-content-search-turn-key": unit }, [
      new FakeElement(
        "div",
        {
          "data-chatgpt-search-unit-key": `${unit}:0:user`,
          "data-chatgpt-search-message-ids": key,
        },
        [new FakeElement("div", { "data-content-search-unit-key": `${unit}:0:user` }, [], user)],
      ),
      new FakeElement(
        "div",
        {
          "data-chatgpt-search-unit-key": `${unit}:2:assistant`,
          "data-chatgpt-search-message-ids": `answer-${key}`,
        },
        [],
        assistant,
      ),
    ]),
  ]);
}

describe("prompt commit in virtualized Chat/Work conversations", () => {
  test.each([
    {
      name: "completed answer after 5 to 4 mounted exchanges",
      keys: ["old-2", "old-3", "old-4", "new"],
      accepted: true,
    },
    {
      name: "completed answer at unchanged mounted count",
      keys: ["old-1", "old-2", "old-3", "old-4", "new"],
      accepted: true,
    },
    {
      name: "matching new user turn with an answer but one non-whitespace character remains staged",
      keys: ["old-2", "old-3", "old-4", "new"],
      remainingComposer: "x",
      accepted: false,
    },
    {
      name: "collapsed long user prompt retains its meaningful prefix",
      keys: ["old-2", "old-3", "old-4", "new"],
      submittedPrompt: longPrompt,
      user: "Review the saved design against the agreed acceptance criteria, explain any remaining blocker, and identify the evidence needed to resolve each open question. Show more",
      accepted: true,
    },
    {
      name: "old identical long prompt remains uncommitted without a new exchange",
      keys: ["old-1", "old-2", "old-3", "old-4"],
      submittedPrompt: longPrompt,
      accepted: false,
    },
    {
      name: "new keyed exchange with empty user text and assistant echo",
      keys: ["old-2", "old-3", "old-4", "new"],
      submittedPrompt: longPrompt,
      user: "",
      accepted: false,
    },
    {
      name: "same conversation after project URL normalization",
      keys: ["old-2", "old-3", "old-4", "new"],
      afterUrl: "https://chatgpt.com/g/project/c/saved/?mode=chat#tail",
      accepted: true,
    },
    {
      name: "different conversation with copied exchange keys",
      keys: ["old-2", "old-3", "old-4", "new"],
      afterUrl: "https://chatgpt.com/c/other",
      accepted: false,
    },
    {
      name: "snapshot evaluation exception before dispatch",
      keys: ["old-2", "old-3", "old-4", "new"],
      snapshotFailure: "exception",
      accepted: false,
    },
    {
      name: "unavailable snapshot before dispatch",
      keys: ["old-2", "old-3", "old-4", "new"],
      snapshotFailure: "missing",
      accepted: false,
    },
    {
      name: "old identical prompt remounted with fewer exchanges",
      keys: ["old-1", "old-2", "old-3", "old-4"],
      accepted: false,
    },
    {
      name: "old identical prompt remounted with a larger count",
      keys: ["older", "old-0", "old-1", "old-2", "old-3", "old-4"],
      accepted: false,
    },
    {
      name: "previously unmounted old prompt before retained tail",
      keys: ["older", "old-2", "old-3", "old-4"],
      accepted: false,
    },
    {
      name: "lost pre-send tail anchor",
      keys: ["old-0", "old-1", "old-2", "new"],
      accepted: false,
    },
    {
      name: "new assistant echo with a different user prompt",
      keys: ["old-2", "old-3", "old-4", "new"],
      user: "Unrelated request",
      accepted: false,
    },
  ])(
    "$name",
    async ({
      keys,
      user,
      submittedPrompt = prompt,
      afterUrl,
      snapshotFailure,
      remainingComposer = "\n",
      accepted,
    }) => {
      vi.useFakeTimers();
      try {
        let editorText = "";
        const editor = new FakeElement("div", {
          id: "prompt-textarea",
          contenteditable: "true",
          role: "textbox",
        });
        Object.defineProperty(editor, "innerText", { get: () => editorText });
        const conversation = new FakeElement(
          "main",
          {},
          Array.from({ length: 5 }, (_, index) => exchange(`old-${index}`, index, submittedPrompt)),
        );
        const document = Object.assign(
          new FakeDocument([conversation, new FakeElement("form", {}, [editor])]),
          { readyState: "complete" },
        );
        const location = { href: "https://chatgpt.com/c/saved", pathname: "/c/saved" };
        const window = {};
        const runtime = {
          evaluate: vi.fn(async ({ expression }: { expression: string }) => {
            // Only transport/focus are stubbed. Snapshot and commit predicates run
            // unchanged against the same DOM before and after the dispatched click.
            if (expression.includes("focused: true"))
              return { result: { value: { focused: true } } };
            if (expression.includes("button.scrollIntoView"))
              return { result: { value: { status: "point", x: 20, y: 20 } } };
            if (snapshotFailure && expression.includes("turnKeys: turns.map")) {
              return snapshotFailure === "exception"
                ? { result: {}, exceptionDetails: { text: "Uncaught" } }
                : { result: {} };
            }
            return {
              result: {
                value: Function(
                  "document",
                  "HTMLTextAreaElement",
                  "window",
                  "location",
                  "MutationObserver",
                  `return ${expression};`,
                )(
                  document,
                  class {},
                  window,
                  location,
                  class {
                    observe() {}
                    disconnect() {}
                  },
                ),
              },
            };
          }),
        };
        const input = {
          insertText: vi.fn(async ({ text }: { text: string }) => {
            editorText = text;
          }),
          dispatchKeyEvent: vi.fn(),
          dispatchMouseEvent: vi.fn(async ({ type }: { type: string }) => {
            if (type !== "mouseReleased") return;
            // A complete response can already be visible at the first commit poll.
            editorText = remainingComposer;
            if (afterUrl) location.href = afterUrl;
            while (conversation.children.length) conversation.children[0]?.remove();
            keys.forEach((key, index) =>
              conversation.append(
                exchange(
                  key,
                  index,
                  key === "new" ? (user ?? submittedPrompt) : submittedPrompt,
                  submittedPrompt,
                ),
              ),
            );
          }),
        };
        const state = {
          runtime,
          input,
          logger: Object.assign(vi.fn(), { verbose: false }),
          timeoutMs: 1_000,
          baselineTurns: 5,
          committedTurns: null as number | null,
        };
        const pending = chatgptDomProvider.submitPrompt({
          prompt: submittedPrompt,
          state,
          evaluate: async () => undefined,
          delay: async () => {},
        });
        const result = pending.then(
          () => ({ error: null }),
          (error: unknown) => ({ error }),
        );
        await vi.advanceTimersByTimeAsync(61_000);
        const outcome = await result;
        if (accepted) {
          expect(outcome.error).toBeNull();
          expect(state.committedTurns).toBe(keys.length);
          expect(state.baselineTurns).toBe(keys.length - 1);
        } else {
          expect(outcome.error).toMatchObject({
            details: {
              code: snapshotFailure
                ? "prompt-commit-baseline-unavailable"
                : "prompt-commit-timeout",
            },
          });
          if (remainingComposer === "x") {
            expect(outcome.error).toMatchObject({
              details: {
                commitProbe: { newUserMatched: true, composerCleared: false, editorLength: 1 },
              },
            });
          }
        }
        expect(input.dispatchMouseEvent).toHaveBeenCalledTimes(snapshotFailure ? 0 : 3);
        expect(input.dispatchKeyEvent).not.toHaveBeenCalled();
      } finally {
        vi.useRealTimers();
      }
    },
  );
});
