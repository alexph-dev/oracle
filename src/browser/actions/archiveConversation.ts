import type {
  BrowserArchiveMode,
  BrowserArchiveResult,
  BrowserLogger,
  BrowserResearchMode,
  ChromeClient,
} from "../types.js";
import { extractStableConversationIdFromUrl } from "../conversationUrl.js";
import { isRecoverableChatGptConversationUrl } from "../reattachability.js";
import {
  PRE_HYDRATION_PROMPT_SELECTOR,
  PROMPT_FALLBACK_SELECTOR,
  PROMPT_PRIMARY_SELECTOR,
} from "../constants.js";

export async function ensureChatGptConversationUnarchived(
  Runtime: ChromeClient["Runtime"],
  logger: BrowserLogger,
  expectedConversationUrl: string,
  timeoutMs = 30_000,
  deps: { now?: () => number; sleep?: (ms: number) => Promise<void> } = {},
): Promise<void> {
  if (!isRecoverableChatGptConversationUrl(expectedConversationUrl)) {
    throw new Error("Refusing to unarchive an invalid ChatGPT conversation URL.");
  }
  const expectedConversationId = extractStableConversationIdFromUrl(expectedConversationUrl);
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));
  const inspect = async () => {
    const evaluated = await Runtime.evaluate({
      expression: buildInspectConversationExpression(expectedConversationId as string),
      returnByValue: true,
    });
    return evaluated.result?.value as
      | { status: "ready" | "unarchive-control" | "waiting" | "url-mismatch"; url?: string }
      | undefined;
  };
  const waitForState = async (accepted: ReadonlySet<string>, timeoutReason: string) => {
    const deadline = now() + Math.max(0, timeoutMs);
    let readyObservations = 0;
    while (true) {
      const state = await inspect();
      if (state?.status === "url-mismatch") {
        throw new Error(
          "Unable to unarchive the saved ChatGPT conversation (conversation-url-mismatch).",
        );
      }
      if (state?.status === "ready") {
        readyObservations += 1;
        if (accepted.has("ready") && readyObservations >= 3) return "ready";
      } else {
        readyObservations = 0;
        if (state && accepted.has(state.status)) return state.status;
      }
      if (now() >= deadline) {
        throw new Error(`Unable to unarchive the saved ChatGPT conversation (${timeoutReason}).`);
      }
      await sleep(150);
    }
  };

  const initialState = await waitForState(
    new Set(["ready", "unarchive-control"]),
    "composer-or-unarchive-control-timeout",
  );
  if (initialState === "ready") {
    // ChatGPT's Chat/Work layout keeps the composer on archived conversations and only
    // exposes Unarchive in the conversation header menu.
    const unarchiveFromMenu = async () => {
      const evaluated = await Runtime.evaluate({
        expression: buildMenuUnarchiveExpression(expectedConversationId as string),
        awaitPromise: true,
        returnByValue: true,
      });
      return (
        evaluated.result?.value as
          | { status: "not-archived" | "unarchived" | "menu-missing" | "url-mismatch" }
          | undefined
      )?.status;
    };
    const menuStatus = await unarchiveFromMenu();
    if (menuStatus === "url-mismatch") {
      throw new Error(
        "Unable to unarchive the saved ChatGPT conversation (conversation-url-mismatch).",
      );
    }
    if (menuStatus === "not-archived") return;
    if (menuStatus !== "unarchived") {
      throw new Error(
        "Unable to unarchive the saved ChatGPT conversation (archive-state-unknown).",
      );
    }
    let confirmed = false;
    for (let attempt = 0; attempt < 6 && !confirmed; attempt += 1) {
      await sleep(800);
      confirmed = (await unarchiveFromMenu()) === "not-archived";
    }
    if (!confirmed) {
      throw new Error(
        "Unable to unarchive the saved ChatGPT conversation (unarchive-not-confirmed).",
      );
    }
    logger("[browser] Unarchived the exact saved ChatGPT conversation for follow-up.");
    return;
  }

  const clicked = await Runtime.evaluate({
    expression: buildClickUnarchiveExpression(expectedConversationId as string),
    returnByValue: true,
  });
  const clickResult = clicked.result?.value as
    | { status: "clicked" | "url-mismatch" | "control-missing" }
    | undefined;
  if (clickResult?.status !== "clicked") {
    const reason =
      clickResult?.status === "url-mismatch"
        ? "conversation-url-mismatch"
        : "unarchive-control-not-found";
    throw new Error(`Unable to unarchive the saved ChatGPT conversation (${reason}).`);
  }
  await waitForState(new Set(["ready"]), "composer-not-restored");
  logger("[browser] Unarchived the exact saved ChatGPT conversation for follow-up.");
}

function buildInspectConversationExpression(expectedConversationId: string): string {
  const expected = JSON.stringify(expectedConversationId);
  const unarchiveLabelPredicate = buildUnarchiveLabelPredicate("text", "archivedPage");
  const archivedPagePredicate = buildArchivedPagePredicate("pageText");
  return `(() => {
    const expectedId = ${expected};
    const conversationId = () => location.pathname.match(/\\/c\\/([a-zA-Z0-9-]+)(?=[/?#]|$)/)?.[1] ?? null;
    const visible = (element) => {
      if (!(element instanceof HTMLElement)) return false;
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    };
    const composerReady = () => Array.from(document.querySelectorAll([
      ${JSON.stringify(PROMPT_PRIMARY_SELECTOR)},
      '[data-testid="prompt-textarea"]',
      'textarea[data-id="prompt-textarea"]',
      ${JSON.stringify(PROMPT_FALLBACK_SELECTOR)},
    ].join(','))).some((element) => {
      if (!visible(element) || element.getAttribute('aria-disabled') === 'true') return false;
      if (element.matches(${JSON.stringify(PRE_HYDRATION_PROMPT_SELECTOR)})) return false;
      if (element instanceof HTMLTextAreaElement) return !element.disabled && !element.readOnly;
      return element.isContentEditable && element.getAttribute('contenteditable') !== 'false';
    });
    const label = (element) => [
      element.getAttribute?.('aria-label'),
      element.getAttribute?.('title'),
      element.textContent,
    ].filter(Boolean).join(' ').replace(/\\s+/g, ' ').trim().toLowerCase();
    const pageText = String(document.body?.innerText ?? '').replace(/\\s+/g, ' ').trim().toLowerCase();
    const archivedPage = ${archivedPagePredicate};
    const isUnarchiveLabel = (text) => ${unarchiveLabelPredicate};
    if (conversationId() !== expectedId) return { status: 'url-mismatch', url: location.href };
    const control = Array.from(document.querySelectorAll('button, [role="button"]'))
      .filter(visible)
      .find((element) => isUnarchiveLabel(label(element)));
    if (control) return { status: 'unarchive-control', url: location.href };
    return { status: composerReady() ? 'ready' : 'waiting', url: location.href };
  })()`;
}

function buildClickUnarchiveExpression(expectedConversationId: string): string {
  const expected = JSON.stringify(expectedConversationId);
  const unarchiveLabelPredicate = buildUnarchiveLabelPredicate("text", "archivedPage");
  const archivedPagePredicate = buildArchivedPagePredicate("pageText");
  return `(() => {
    const expectedId = ${expected};
    const conversationId = location.pathname.match(/\\/c\\/([a-zA-Z0-9-]+)(?=[/?#]|$)/)?.[1] ?? null;
    if (conversationId !== expectedId) return { status: 'url-mismatch' };
    const visible = (element) => {
      if (!(element instanceof HTMLElement)) return false;
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    };
    const label = (element) => [element.getAttribute?.('aria-label'), element.getAttribute?.('title'), element.textContent]
      .filter(Boolean).join(' ').replace(/\\s+/g, ' ').trim().toLowerCase();
    const pageText = String(document.body?.innerText ?? '').replace(/\\s+/g, ' ').trim().toLowerCase();
    const archivedPage = ${archivedPagePredicate};
    const isUnarchiveLabel = (text) => ${unarchiveLabelPredicate};
    const control = Array.from(document.querySelectorAll('button, [role="button"]'))
      .filter(visible)
      .find((element) => isUnarchiveLabel(label(element)));
    if (!control) return { status: 'control-missing' };
    control.click();
    return { status: 'clicked' };
  })()`;
}

function buildUnarchiveLabelPredicate(
  labelExpression: string,
  archivedPageExpression: string,
): string {
  return `${labelExpression}.includes('unarchive') ||
      ${labelExpression}.includes('アーカイブを解除') ||
      (${archivedPageExpression} && (
        ${labelExpression}.includes('restore') ||
        ${labelExpression}.includes('przywróć') ||
        ${labelExpression}.includes('przywroc')
      ))`;
}

// A menu belongs to a trigger only through agreeing aria-controls / aria-labelledby links.
// Any explicit link that points elsewhere rejects the menu. A menu without links is accepted
// only for a legacy header: trigger expanded and the menu inside the trigger's own header.
function buildOwnedMenusSource(visibleHelper: string): string {
  return `const ownedMenus = (button) => {
      if (button.getAttribute('aria-expanded') === 'false') return [];
      const controls = button.getAttribute('aria-controls');
      const header = button.closest('header,[role="banner"]');
      return Array.from(document.querySelectorAll('[role="menu"]'))
        .filter(${visibleHelper})
        .filter((menu) => {
          const labelledBy = menu.getAttribute('aria-labelledby');
          if (controls && menu.id !== controls) return false;
          if (labelledBy && !(button.id && labelledBy.split(/\\s+/).includes(button.id))) return false;
          if (controls || labelledBy) return true;
          return button.getAttribute('aria-expanded') === 'true' && Boolean(header) && header.contains(menu);
        });
    };`;
}

function buildMenuUnarchiveExpression(expectedConversationId: string): string {
  const expected = JSON.stringify(expectedConversationId);
  const unarchiveLabelPredicate = buildUnarchiveLabelPredicate("text", "false");
  return `(async () => {
    const expectedId = ${expected};
    const conversationId = location.pathname.match(/\\/c\\/([a-zA-Z0-9-]+)(?=[/?#]|$)/)?.[1] ?? null;
    if (conversationId !== expectedId) return { status: 'url-mismatch' };
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const visible = (element) => {
      if (!(element instanceof HTMLElement)) return false;
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    };
    const label = (element) => [element.getAttribute?.('aria-label'), element.getAttribute?.('title'), element.textContent]
      .filter(Boolean).join(' ').replace(/\\s+/g, ' ').trim().toLowerCase();
    const isUnarchiveLabel = (text) => ${unarchiveLabelPredicate};
    const press = (element) => {
      const rect = element.getBoundingClientRect();
      const init = { bubbles: true, cancelable: true, view: window, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2, button: 0 };
      element.dispatchEvent(new PointerEvent('pointerdown', { ...init, buttons: 1, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
      element.dispatchEvent(new MouseEvent('mousedown', { ...init, buttons: 1 }));
      element.dispatchEvent(new PointerEvent('pointerup', { ...init, buttons: 0, pointerId: 1, pointerType: 'mouse', isPrimary: true }));
      element.dispatchEvent(new MouseEvent('mouseup', { ...init, buttons: 0 }));
      element.dispatchEvent(new MouseEvent('click', { ...init, buttons: 0 }));
    };
    ${buildOwnedMenusSource("visible")}
    // ChatGPT's Chat layout puts the conversation actions in a header menu labelled with the chat title.
    const chatTitle = String(document.title ?? '').replace(/\\s+/g, ' ').trim().toLowerCase();
    const menuButton = Array.from(document.querySelectorAll('button[aria-haspopup="menu"]'))
      .filter(visible)
      .map((element) => ({ element, text: label(element), rect: element.getBoundingClientRect() }))
      .filter(({ text, rect }) =>
        ((text === 'chat actions' || text === 'more' || text.includes('conversation options') || text === 'その他' || text.includes('会話オプション') || text.includes('więcej')) &&
        rect.top < 180 && rect.right > window.innerWidth - 420) ||
        (Boolean(chatTitle) && text === chatTitle && rect.top < 60))
      .sort((a, b) => Number(b.text === 'chat actions') - Number(a.text === 'chat actions') || b.rect.right - a.rect.right)[0]?.element;
    if (!menuButton) return { status: 'menu-missing' };
    const ownedItems = () => ownedMenus(menuButton)
      .flatMap((menu) => Array.from(menu.querySelectorAll('[role="menuitem"]')))
      .filter(visible);
    press(menuButton);
    const deadline = Date.now() + 3000;
    let items = ownedItems();
    while (items.length === 0 && Date.now() < deadline) {
      await sleep(150);
      items = ownedItems();
    }
    const unarchive = items.find((element) => isUnarchiveLabel(label(element)));
    if (unarchive) {
      press(unarchive);
      return { status: 'unarchived' };
    }
    // Not archived is only reported after the owned menu showed an Archive control.
    const archiveControlObserved = items.some((element) => {
      const text = label(element);
      return text.includes('archive') || text.includes('archiwizuj') || text.includes('アーカイブ');
    });
    document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    await sleep(150);
    return { status: archiveControlObserved ? 'not-archived' : 'menu-missing' };
  })()`;
}

function buildArchivedPagePredicate(pageTextExpression: string): string {
  return `${pageTextExpression}.includes('conversation is archived') ||
      ${pageTextExpression}.includes('conversation has been archived') ||
      ${pageTextExpression}.includes('chat is archived') ||
      ${pageTextExpression}.includes('zarchiwizowan') ||
      ${pageTextExpression}.includes('アーカイブされ')`;
}

export function buildUnarchiveConversationExpressionsForTest(
  expectedConversationId = "conversation-id",
): { inspect: string; click: string } {
  return {
    inspect: buildInspectConversationExpression(expectedConversationId),
    click: buildClickUnarchiveExpression(expectedConversationId),
  };
}

export function buildMenuUnarchiveExpressionForTest(
  expectedConversationId = "conversation-id",
): string {
  return buildMenuUnarchiveExpression(expectedConversationId);
}

export interface BrowserArchiveDecision {
  mode: BrowserArchiveMode;
  shouldArchive: boolean;
  reason: string;
}

export function isProjectChatgptUrl(url?: string | null): boolean {
  return /\/project(?:[/?#]|$)/i.test(url ?? "");
}

export function isTemporaryChatgptUrl(url?: string | null): boolean {
  try {
    const parsed = new URL(url ?? "");
    return (parsed.searchParams.get("temporary-chat") ?? "").trim().toLowerCase() === "true";
  } catch {
    return false;
  }
}

export function resolveBrowserArchiveDecision({
  mode = "auto",
  chatgptUrl,
  conversationUrl,
  researchMode,
  followUpCount,
}: {
  mode?: BrowserArchiveMode;
  chatgptUrl?: string | null;
  conversationUrl?: string | null;
  researchMode?: BrowserResearchMode;
  followUpCount?: number;
}): BrowserArchiveDecision {
  if (mode === "never") {
    return { mode, shouldArchive: false, reason: "disabled" };
  }
  if (!conversationUrl) {
    return { mode, shouldArchive: false, reason: "missing-conversation-url" };
  }
  if (isTemporaryChatgptUrl(chatgptUrl) || isTemporaryChatgptUrl(conversationUrl)) {
    return { mode, shouldArchive: false, reason: "temporary-chat" };
  }
  if (mode === "always") {
    return { mode, shouldArchive: true, reason: "forced" };
  }
  if (isProjectChatgptUrl(chatgptUrl) || isProjectChatgptUrl(conversationUrl)) {
    return { mode, shouldArchive: false, reason: "project-conversation" };
  }
  if (researchMode === "deep") {
    return { mode, shouldArchive: false, reason: "deep-research" };
  }
  if ((followUpCount ?? 0) > 0) {
    return { mode, shouldArchive: false, reason: "multi-turn" };
  }
  return { mode, shouldArchive: true, reason: "successful-one-shot" };
}

export async function archiveChatGptConversation(
  Runtime: ChromeClient["Runtime"],
  logger: BrowserLogger,
  {
    mode,
    conversationUrl,
  }: {
    mode: BrowserArchiveMode;
    conversationUrl?: string | null;
  },
): Promise<BrowserArchiveResult> {
  const expectedConversationId = conversationUrl
    ? extractStableConversationIdFromUrl(conversationUrl)
    : undefined;
  if (!expectedConversationId) {
    logger("[browser] ChatGPT archive skipped (conversation-url-unresolved).");
    return {
      mode,
      attempted: true,
      archived: false,
      reason: "conversation-url-unresolved",
      conversationUrl: conversationUrl ?? undefined,
    };
  }
  const evaluated = await Runtime.evaluate({
    expression: buildArchiveConversationExpression(expectedConversationId),
    awaitPromise: true,
    returnByValue: true,
  });
  const value = evaluated.result?.value as
    | { status: "archived"; conversationUrl?: string | null }
    | { status: "skipped"; reason: string; conversationUrl?: string | null }
    | { status: "failed"; error: string; conversationUrl?: string | null }
    | undefined;
  const resolvedUrl = value?.conversationUrl ?? conversationUrl ?? undefined;
  if (value?.status === "archived") {
    logger("[browser] Archived ChatGPT conversation after saving local artifacts.");
    return { mode, attempted: true, archived: true, conversationUrl: resolvedUrl };
  }
  const reason = value?.status === "skipped" ? value.reason : "archive-failed";
  const error = value?.status === "failed" ? value.error : undefined;
  logger(`[browser] ChatGPT archive skipped (${error ?? reason}).`);
  return {
    mode,
    attempted: true,
    archived: false,
    reason,
    conversationUrl: resolvedUrl,
    error,
  };
}

export function buildArchiveConversationExpressionForTest(): string {
  return buildArchiveConversationExpression("conversation-id");
}

function buildArchiveConversationExpression(expectedConversationId: string): string {
  const expected = JSON.stringify(expectedConversationId);
  return `(() => {
    const expectedId = ${expected};
    const conversationUrl = typeof location === 'object' ? location.href : null;
    const currentConversationId = () => location.pathname.match(/\\/c\\/([a-zA-Z0-9-]+)(?=[/?#]|$)/)?.[1] ?? null;
    const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
    const normalize = (value) =>
      String(value ?? '')
        .replace(/\\s+/g, ' ')
        .trim()
        .toLowerCase();
    const isVisible = (element) => {
      if (!element || !(element instanceof HTMLElement)) return false;
      const rect = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      return rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    };
    const labelFor = (element) =>
      normalize([
        element.getAttribute?.('aria-label'),
        element.getAttribute?.('title'),
        element.textContent,
      ].filter(Boolean).join(' '));
	    const click = (element) => {
	      const rect = element.getBoundingClientRect();
	      const eventInit = {
	        bubbles: true,
	        cancelable: true,
	        view: window,
	        clientX: rect.left + rect.width / 2,
	        clientY: rect.top + rect.height / 2,
	        button: 0,
	      };
	      if (typeof PointerEvent === 'function') {
	        element.dispatchEvent(new PointerEvent('pointerdown', {
	          ...eventInit,
	          buttons: 1,
	          pointerId: 1,
	          pointerType: 'mouse',
	          isPrimary: true,
	        }));
	      }
	      element.dispatchEvent(new MouseEvent('mousedown', { ...eventInit, buttons: 1 }));
	      if (typeof PointerEvent === 'function') {
	        element.dispatchEvent(new PointerEvent('pointerup', {
	          ...eventInit,
	          buttons: 0,
	          pointerId: 1,
	          pointerType: 'mouse',
	          isPrimary: true,
	        }));
	      }
	      element.dispatchEvent(new MouseEvent('mouseup', { ...eventInit, buttons: 0 }));
	      element.dispatchEvent(new MouseEvent('click', { ...eventInit, buttons: 0 }));
	    };
    const findConversationMenuButton = () => {
      const buttons = Array.from(document.querySelectorAll('button,[role="button"]'))
        .filter((element) => element instanceof HTMLElement && isVisible(element));
      // ChatGPT's Chat layout puts the conversation actions in a header menu labelled with the chat title.
      const chatTitle = normalize(document.title);
      const labelled = buttons
        .map((element) => ({ element, label: labelFor(element), rect: element.getBoundingClientRect() }))
        .filter(({ label }) =>
          (chatTitle !== '' && label === chatTitle) ||
          label === 'chat actions' ||
          label.includes('more') ||
          label.includes('chat actions') ||
          label.includes('conversation options') ||
          label.includes('open menu') ||
          label.includes('więcej') ||
          label.includes('opcje') ||
          label === 'その他' ||
          label.includes('会話オプション')
        );
      // Only the conversation header menu is acceptable: a sidebar row menu would archive another chat.
      const headerCandidates = labelled
        .filter(({ rect, label }) =>
          (rect.top < 180 && rect.right > window.innerWidth - 420) ||
          (chatTitle !== '' && label === chatTitle && rect.top < 60))
        .sort((a, b) => {
          const aExact = a.label === 'chat actions' ? 1 : 0;
          const bExact = b.label === 'chat actions' ? 1 : 0;
          const aMenu = a.element.getAttribute('aria-haspopup') === 'menu' ? 1 : 0;
          const bMenu = b.element.getAttribute('aria-haspopup') === 'menu' ? 1 : 0;
          return bExact - aExact || bMenu - aMenu || b.rect.right - a.rect.right;
        });
      return headerCandidates[0]?.element ?? null;
    };
	    ${buildOwnedMenusSource("isVisible")}
	    let openedMenuButton = null;
	    const visibleMenuCandidates = () => {
	      // Only menus opened by the selected header button are searched.
	      const menuRoots = openedMenuButton ? ownedMenus(openedMenuButton) : [];
	      return menuRoots.flatMap((root) =>
	        Array.from(root.querySelectorAll('[role="menuitem"],[role="menuitemradio"],[role="option"],button,div[tabindex],a')),
	      ).filter((element) => element instanceof HTMLElement && isVisible(element));
	    };
	    const waitForArchiveMenuItem = async () => {
	      const deadline = Date.now() + 3000;
	      while (Date.now() < deadline) {
	        const item = findArchiveMenuItem();
	        if (item) return item;
	        await sleep(150);
	      }
	      return null;
	    };
	    const findArchiveMenuItem = () => {
	      const candidates = visibleMenuCandidates();
	      return candidates.find((element) => {
	        const label = labelFor(element);
	        if (!label) return false;
	        if (
	          label.includes('unarchive') ||
	          label.includes('restore') ||
	          label.includes('アーカイブを解除')
	        ) return false;
	        return (
	          label.includes('archive') ||
	          label.includes('archiwizuj') ||
	          label === 'アーカイブ' ||
	          label.includes('アーカイブする')
	        );
	      }) ?? null;
	    };
	    const findArchiveConfirmationButton = () => {
	      const candidates = Array.from(document.querySelectorAll('[role="dialog"] button,[role="dialog"] [role="button"]'))
	        .filter((element) => element instanceof HTMLElement && isVisible(element));
	      return candidates.find((element) => {
	        const label = labelFor(element);
	        if (!label) return false;
	        if (
	          label.includes('unarchive') ||
	          label.includes('restore') ||
	          label.includes('アーカイブを解除')
	        ) return false;
	        return (
	          label === 'archive' ||
	          label === 'archiwizuj' ||
	          label.includes('archive conversation') ||
	          label === 'アーカイブ' ||
	          label.includes('アーカイブする')
	        );
	      }) ?? null;
	    };
	    const hasUnarchiveMenuItem = () => {
	      const candidates = visibleMenuCandidates();
	      return candidates.some((element) => {
	        const label = labelFor(element);
	        return (
	          label.includes('unarchive') ||
	          label.includes('restore') ||
	          label.includes('przywróć') ||
	          label.includes('przywroc') ||
	          label.includes('アーカイブを解除')
	        );
	      });
	    };
	    const hasArchiveConfirmation = () => {
	      const visibleText = Array.from(document.querySelectorAll('[role="status"],[role="alert"],[data-testid*="toast"],[class*="toast"],[class*="snackbar"]'))
	        .filter((element) => element instanceof HTMLElement && isVisible(element))
	        .map((element) => labelFor(element))
	        .join(' ');
	      return (
	        visibleText.includes('archived') ||
	        visibleText.includes('conversation archived') ||
	        visibleText.includes('chat archived') ||
	        visibleText.includes('zarchiwizowano') ||
	        visibleText.includes('archiwum') ||
	        visibleText.includes('アーカイブしました') ||
	        visibleText.includes('アーカイブされました')
	      );
	    };
	    const waitForArchiveConfirmation = async () => {
	      const deadline = Date.now() + 3000;
	      while (Date.now() < deadline) {
	        if (conversationUrl && location.href !== conversationUrl) return true;
	        if (hasArchiveConfirmation()) return true;
	        await sleep(150);
	      }
	      return false;
	    };
	    const verifyArchivedStateFromMenu = async () => {
	      const menuButton = findConversationMenuButton();
	      if (!menuButton) return false;
	      openedMenuButton = menuButton;
	      click(menuButton);
	      await sleep(300);
	      const archived = hasUnarchiveMenuItem();
	      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
	      return archived;
	    };
	    return (async () => {
	      if (currentConversationId() !== expectedId) {
	        return { status: 'skipped', reason: 'conversation-url-mismatch', conversationUrl };
	      }
	      const menuButton = findConversationMenuButton();
      if (!menuButton) {
        return { status: 'skipped', reason: 'conversation-menu-not-found', conversationUrl };
      }
      openedMenuButton = menuButton;
      click(menuButton);
      const archiveItem = await waitForArchiveMenuItem();
      if (!archiveItem) {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        return { status: 'skipped', reason: 'archive-menu-item-not-found', conversationUrl };
	      }
	      if (currentConversationId() !== expectedId) {
	        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
	        return { status: 'skipped', reason: 'conversation-url-mismatch', conversationUrl };
	      }
	      click(archiveItem);
	      await sleep(350);
	      const confirmButton = findArchiveConfirmationButton();
	      if (confirmButton) {
	        click(confirmButton);
	        await sleep(500);
	      }
	      if (await waitForArchiveConfirmation()) {
	        return { status: 'archived', conversationUrl };
	      }
	      if (await verifyArchivedStateFromMenu()) {
	        return { status: 'archived', conversationUrl };
	      }
	      return { status: 'skipped', reason: 'archive-not-confirmed', conversationUrl };
	    })().catch((error) => ({
      status: 'failed',
      error: error instanceof Error ? error.message : String(error),
      conversationUrl,
    }));
  })()`;
}
