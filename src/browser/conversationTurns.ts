import {
  ASSISTANT_ROLE_SELECTOR,
  CONVERSATION_TURN_CONTAINER_SELECTOR,
  CONVERSATION_TURN_SELECTOR,
} from "./constants.js";

/** An exchange can contain progress messages before its final assistant message. */
export function buildLastAssistantMessageExpression(turnExpression = "turn"): string {
  return `(() => {
    const root = ${turnExpression};
    if (!root) return null;
    const selector = ${JSON.stringify(ASSISTANT_ROLE_SELECTOR)};
    const messages = Array.from(root.querySelectorAll(selector)).filter(node => {
      const owner = node.parentElement?.closest(selector);
      return !owner || owner === root;
    });
    return messages.at(-1) ?? root.querySelector(selector) ?? (root.matches?.(selector) ? root : null);
  })()`;
}

/** Build a browser-context expression that returns one DOM node per conversation turn. */
export function buildConversationTurnListExpression(rootExpression = "document"): string {
  const containerSelector = JSON.stringify(CONVERSATION_TURN_CONTAINER_SELECTOR);
  const fallbackSelector = JSON.stringify(CONVERSATION_TURN_SELECTOR);
  return `(() => {
    const root = ${rootExpression};
    const containers = Array.from(root.querySelectorAll(${containerSelector})).filter(
      node => !node.parentElement?.closest(${containerSelector}),
    );
    return containers.length > 0
      ? containers
      : Array.from(root.querySelectorAll(${fallbackSelector}));
  })()`;
}

export function buildConversationTurnCountExpression(rootExpression = "document"): string {
  return `(() => {
    const turns = ${buildConversationTurnListExpression(rootExpression)};
    return turns.reduce((count, turn, index) =>
      Math.max(count, ${buildConversationTurnIndexExpression("turn", "index")} + 1), 0);
  })()`;
}

/** ChatGPT virtualizes older turns; their stable ordinal survives DOM removal. */
export function buildConversationTurnIndexExpression(node: string, fallback: string): string {
  return `(() => {
    const id = ${node}?.getAttribute?.('data-testid') ?? '';
    const match = /^conversation-turn-(\\d+)$/.exec(id);
    const parsedIndex = match ? Number(match[1]) : NaN;
    return Number.isSafeInteger(parsedIndex) ? parsedIndex : ${fallback};
  })()`;
}
