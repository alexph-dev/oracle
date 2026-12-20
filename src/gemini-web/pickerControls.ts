import type { BrowserAttachment, ChromeClient } from "../browser/types.js";

export interface GeminiPickerContext {
  evaluate: <T>(expression: string) => Promise<T>;
  waitFor: <T>(expression: string, failure: string, timeout?: number) => Promise<T>;
}

const geminiUploadMenu =
  'button[aria-label="Upload & tools"],button[aria-label="Upload and tools"]';
const geminiFileInput = 'images-files-uploader input[type="file"]';
const composerFileChips = "uploader-file-preview-container .file-preview-container";

// Use the same filename evidence in the composer and the submitted user turn.
export const geminiFileChipNames = String.raw`(chips => chips.flatMap(chip => {
    const nodes = [chip, ...chip.querySelectorAll('[title],[aria-label],[aria-describedby]')];
    return nodes.flatMap(node => [
        node.getAttribute('title')?.trim(),
        node.getAttribute('aria-label')?.trim(),
        ...(node.getAttribute('aria-describedby') || '').split(/\s+/)
            .map(id => document.getElementById(id)?.textContent?.trim()),
    ].filter(Boolean));
}))`;

export function missingGeminiFiles(filenames: string[]) {
  return `(() => {
        const chips = [...document.querySelectorAll(${JSON.stringify(composerFileChips)})]
            .filter(chip => chip.offsetWidth && !chip.closest('user-query'));
        const ready = chips.filter(chip => chip.querySelector('.gem-attachment-content:not(.loading)') &&
            !chip.querySelector('.loading,[role="progressbar"],[aria-busy="true"]'));
        const expected = ${JSON.stringify(filenames)};
        const readNames = ${geminiFileChipNames};
        const names = new Set(ready.map(chip => readNames([chip]).find(name => expected.includes(name))));
        if (chips.length > expected.length) return ['unexpected attachment chips'];
        return expected.filter(name => !names.has(name));
    })()`;
}

export const geminiStopButton = String.raw`(button =>
    /^stop\b/i.test((button.getAttribute('aria-label') || button.getAttribute('title') || '').trim()) ||
    button.matches('.stop-button,[data-test-id="stop-button"],[data-test-id="stop-response-button"]') ||
    [...button.querySelectorAll('mat-icon,[data-mat-icon-name]')].some(icon =>
        /^stop(?:_circle)?$/i.test((icon.getAttribute('data-mat-icon-name') || icon.textContent || '').trim()))
)`;

export async function uploadGeminiFiles({
  files,
  filenames,
  missing,
  DOM,
  evaluate,
  waitFor,
  abort,
}: GeminiPickerContext & {
  files: BrowserAttachment[];
  filenames: string[];
  missing: string;
  DOM: ChromeClient["DOM"];
  abort: () => void;
}): Promise<void> {
  const limit = 10;
  if (files.length > limit)
    throw new Error(
      `Gemini upload has ${files.length} files. Gemini accepts up to ${limit} files per message.`,
    );
  if (new Set(filenames).size !== files.length)
    throw new Error("Gemini upload requires distinct attachment filenames.");
  if (
    await evaluate(`[...document.querySelectorAll(${JSON.stringify(composerFileChips)})]
        .some(chip => chip.offsetWidth && !chip.closest('user-query'))`)
  )
    throw new Error("Gemini has unrelated file attachments in its unsent draft.");

  const selector = JSON.stringify(geminiFileInput);
  if (!(await evaluate(`Boolean(document.querySelector(${selector}))`))) {
    await waitFor(
      `(() => {
            const menu = document.querySelector(${JSON.stringify(geminiUploadMenu)});
            if (!menu?.offsetWidth || menu.disabled) return false;
            menu.click();
            return true;
        })()`,
      "Gemini's Upload & tools menu is unavailable.",
    );
  }
  const { multiple, accept } = await waitFor<{ multiple: boolean; accept: string }>(
    `(() => {
        const input = document.querySelector(${selector});
        return input && { multiple: input.multiple, accept: input.accept };
    })()`,
    "Gemini's Upload & tools menu did not expose a local file picker.",
  );
  if (files.length > 1 && !multiple)
    throw new Error(
      `Gemini's file picker only allows one file, but ${files.length} were requested.`,
    );
  const accepted = accept
    .toLowerCase()
    .split(",")
    .map((token) => token.trim())
    .filter(Boolean);
  if (accepted.length && accepted.every((token) => token.startsWith("."))) {
    const unsupported = filenames.filter(
      (name) => !accepted.some((ext) => name.toLowerCase().endsWith(ext)),
    );
    if (unsupported.length)
      throw new Error(
        `Gemini's file picker does not support these file types: ${unsupported.join(", ")}.`,
      );
  }

  const messages = `[...document.querySelectorAll('mat-snack-bar-container,[role="alert"],[role="status"]')]
        .filter(node => node.offsetWidth).map(node => node.innerText.trim())
        .filter(text => /upload|attach|files?/i.test(text) &&
            /limit|only|too (?:many|large)|unsupported|not supported|couldn.t|failed|cannot|can.t|unable|error|try again/i.test(text))`;
  const oldMessages = await evaluate<string[]>(messages);
  const { root } = await DOM.getDocument({});
  const { nodeId } = await DOM.querySelector({ nodeId: root.nodeId, selector: geminiFileInput });
  if (!nodeId) throw new Error("Gemini's local file picker disappeared before upload.");
  abort();
  await DOM.setFileInputFiles({ nodeId, files: files.map((file) => file.path) });
  const incomplete = "Gemini did not finish uploading all evidence files.";
  const status = await waitFor<{ rejection?: string }>(
    `(() => {
        const rejection = (${messages}).find(text => !${JSON.stringify(oldMessages)}.includes(text));
        return rejection ? { rejection } : !${missing}.length && { ready: true };
    })()`,
    incomplete,
  ).catch(async (error) => {
    if (error.message !== incomplete) throw error;
    const remaining = await evaluate<string[]>(missing).catch(() => filenames);
    throw new Error(
      `Gemini did not finish uploading ${files.length} files. Missing or incomplete: ${remaining.join(", ")}.`,
    );
  });
  if (status.rejection) throw new Error(`Gemini rejected the file upload: ${status.rejection}`);
  await evaluate(`(() => {
        const item = document.querySelector('[data-test-id="local-images-files-uploader-button"]');
        if (item?.offsetWidth) document.querySelector(${JSON.stringify(geminiUploadMenu)})?.click();
    })()`);
}

export async function ensureGeminiHighThinking({
  button,
  evaluate,
  waitFor,
  missing,
  unconfirmed = "Gemini did not confirm the High thinking level.",
}: GeminiPickerContext & {
  button: string;
  missing: string;
  unconfirmed?: string;
}): Promise<boolean> {
  const helpers = `
        const menuItemSelector = '[role=menuitemradio],[role=menuitem],[role=menuitemcheckbox]';
        const isShown = el => Boolean(el && el.offsetWidth > 0);
        const hasDisabledClass = el => {
            const cls = el?.getAttribute?.('class') || (typeof el?.className === 'string' ? el.className : '');
            return Boolean(
                el?.classList?.contains?.('mat-mdc-menu-item-disabled')
                || el?.classList?.contains?.('disabled')
                || /(?:^|\\s)(?:mat-mdc-menu-item-disabled|disabled)(?:\\s|$)/.test(cls)
            );
        };
        const isDisabled = el => Boolean(!el || el.disabled || el.getAttribute?.('aria-disabled') === 'true' || hasDisabledClass(el));
        const vis = el => isShown(el) && !isDisabled(el);
        const noMode = el => !el.getAttribute?.('data-mode-id') && !el.dataset?.modeId;
        const firstLine = el => (el.innerText ?? el.textContent ?? '').trim().split(/\\r?\\n/)[0].trim();
        const controlled = el => {
            const id = el?.getAttribute?.('aria-controls');
            return id ? document.getElementById(id) : null;
        };
        const hasVisibleItems = root => Boolean(root && Array.from(root.querySelectorAll(menuItemSelector)).some(isShown));
        const btn = ${button};
        const mainMenu = controlled(btn);
        const mainScope = hasVisibleItems(mainMenu) ? mainMenu : document;
        const findHighMatchIn = root => {
            const matches = Array.from(root.querySelectorAll(menuItemSelector))
                .filter(el => isShown(el) && noMode(el) && /^High\\b/.test(firstLine(el)));
            return matches.find(el => !isDisabled(el)) || matches[0] || null;
        };
        const findHighIn = root => {
            const match = findHighMatchIn(root);
            return match && !isDisabled(match) ? match : null;
        };
        const findTrigger = () => Array.from(mainScope.querySelectorAll('[role=menuitem][aria-haspopup="true"]'))
            .find(el => vis(el) && noMode(el) && /^Thinking level\\b/i.test(firstLine(el))) || null;
        const findSubHighMatch = () => {
            const trigger = findTrigger();
            if (trigger?.getAttribute?.('aria-expanded') === 'false') return null;
            const sub = controlled(trigger);
            if (hasVisibleItems(sub)) return findHighMatchIn(sub);
            return findHighMatchIn(document);
        };
        const findSubHigh = () => {
            const match = findSubHighMatch();
            return match && !isDisabled(match) ? match : null;
        };
        const findLiveHigh = () => findTrigger() ? findSubHigh() : findHighIn(mainScope);
        const hasVisibleSubRows = () => {
            const trigger = findTrigger();
            const sub = controlled(trigger);
            if (hasVisibleItems(sub)) return true;
            return Array.from(document.querySelectorAll(menuItemSelector)).some(el =>
                isShown(el) && noMode(el) && /^(?:Low|Medium|High)\\b/i.test(firstLine(el))
            );
        };
        const hasVisiblePickerRows = () => {
            if (hasVisibleItems(mainMenu)) return true;
            if (hasVisibleSubRows()) return true;
            return Array.from(document.querySelectorAll(menuItemSelector)).some(el =>
                isShown(el) && (!noMode(el) || /^Thinking level\\b/i.test(firstLine(el)))
            );
        };
        const isMenuOpen = () => {
            const expanded = btn?.getAttribute?.('aria-expanded') ?? null;
            return expanded !== null ? expanded === 'true' : hasVisiblePickerRows();
        };
    `;

  const entry = await waitFor<{ kind: string; expanded?: boolean }>(
    `(() => {
        ${helpers}
        const flatHigh = findHighMatchIn(mainScope);
        if (flatHigh) return { kind: isDisabled(flatHigh) ? 'disabled' : 'flat' };
        const trigger = findTrigger();
        if (trigger) return { kind: 'submenu', expanded: trigger.getAttribute('aria-expanded') === 'true' };
        return null;
    })()`,
    missing,
  );
  if (entry.kind === "disabled") throw new Error(missing);

  if (entry.kind === "submenu") {
    if (!entry.expanded) {
      await evaluate(`(() => {
                ${helpers}
                const trigger = findTrigger();
                if (trigger && trigger.getAttribute('aria-expanded') !== 'true') trigger.click();
            })()`);
    }
    const subStatus = await waitFor(
      `(() => {
            ${helpers}
            const high = findSubHighMatch();
            if (!high) return null;
            return isDisabled(high) ? 'disabled' : 'ready';
        })()`,
      missing,
    );
    if (subStatus === "disabled") throw new Error(missing);
  }

  const state = await evaluate<{ levelWasHigh: boolean; hasAriaChecked: boolean } | null>(`(() => {
        ${helpers}
        const high = findLiveHigh();
        if (!high) return null;
        const checked = high.getAttribute('aria-checked');
        const levelWasHigh = checked === 'true';
        const hasAriaChecked = checked === 'true' || checked === 'false';
        if (!levelWasHigh) high.click();
        return { levelWasHigh, hasAriaChecked };
    })()`);
  if (!state) throw new Error(missing);
  const { levelWasHigh, hasAriaChecked } = state;

  if (hasAriaChecked) {
    if (!levelWasHigh) {
      const postClick = await waitFor(
        `(() => {
                ${helpers}
                if (!isMenuOpen()) return 'main-closed';
                const high = findLiveHigh();
                if (!high) return 'sub-closed';
                if (high.getAttribute('aria-checked') === 'true') return 'checked';
                return null;
            })()`,
        unconfirmed,
      );
      if (postClick !== "checked") {
        for (let attempt = 0; attempt < 5; attempt++) {
          const action = await evaluate(`(() => {
                        ${helpers}
                        if (!isMenuOpen()) {
                            if (hasVisiblePickerRows()) return 'wait-main-close';
                            btn?.click();
                            return 'reopening';
                        }
                        const trigger = findTrigger();
                        if (trigger) {
                            const subExpanded = trigger.getAttribute('aria-expanded');
                            if (subExpanded === 'false') {
                                if (hasVisibleSubRows()) return 'wait-sub-close';
                                trigger.click();
                                return 'expanding';
                            }
                            if (findSubHigh()) return 'ready';
                            if (subExpanded === 'true') return 'wait-sub-open';
                            trigger.click();
                            return 'expanding';
                        }
                        if (findHighIn(mainScope)) return 'ready';
                        return 'wait-main-open';
                    })()`);
          if (action === "ready") break;
          if (action === "wait-main-close") {
            await waitFor(
              `(() => {
                            ${helpers}
                            return isMenuOpen() || !hasVisiblePickerRows();
                        })()`,
              "Gemini did not close the model picker.",
            );
            continue;
          }
          if (action === "wait-sub-close") {
            await waitFor(
              `(() => {
                            ${helpers}
                            return !isMenuOpen() || !hasVisibleSubRows();
                        })()`,
              unconfirmed,
            );
            continue;
          }
          if (action === "reopening" || action === "wait-main-open") {
            await waitFor(
              `(() => {
                            ${helpers}
                            return isMenuOpen() && Boolean(findHighIn(mainScope) || findTrigger());
                        })()`,
              unconfirmed,
            );
            continue;
          }
          const subState = await waitFor(
            `(() => {
                        ${helpers}
                        if (!isMenuOpen()) return 'main-closed';
                        const trigger = findTrigger();
                        if (trigger?.getAttribute?.('aria-expanded') === 'false') return 'sub-closed';
                        if (findSubHigh()) return 'ready';
                        return null;
                    })()`,
            unconfirmed,
          );
          if (subState === "ready") break;
        }
        await waitFor(
          `(() => {
                    ${helpers}
                    return isMenuOpen() && findLiveHigh()?.getAttribute('aria-checked') === 'true';
                })()`,
          unconfirmed,
        );
      }
    }
  } else {
    await waitFor(`/\\bHigh\\b/.test(${button}?.innerText || '')`, unconfirmed);
  }

  if (await evaluate(`(() => { ${helpers} return isMenuOpen(); })()`)) {
    await evaluate(`${button}?.click()`);
  }
  await waitFor(
    `(() => {
        ${helpers}
        return !isMenuOpen() && !hasVisiblePickerRows();
    })()`,
    "Gemini did not close the model picker.",
  );
  return levelWasHigh;
}
