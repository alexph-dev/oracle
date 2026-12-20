import { geminiStopButton } from "./pickerControls.js";

const answerBody =
  "message-content,.response-body,code-block,.code-block,[data-test-id=code-block],pre,code";

export const geminiAnswerStreaming = `(turn =>
    Boolean(turn?.querySelector('thinking-dots-animation,.thinking-dots-animation')) ||
    [...document.querySelectorAll('button')].some(button =>
        button.offsetWidth > 0 && !button.disabled && button.getAttribute('aria-disabled') !== 'true' &&
        !button.closest(${JSON.stringify(answerBody)}) && (${geminiStopButton})(button))
)`;

export const geminiFooterCopyButton = `(turn =>
    [...(turn?.querySelectorAll('.response-footer button,footer button,message-actions button') || [])].find(button =>
        !button.closest(${JSON.stringify(answerBody)}) &&
        button.offsetWidth > 0 && !button.disabled && button.getAttribute('aria-disabled') !== 'true' &&
        (button.getAttribute('data-test-id') === 'copy-button' ||
            /^(Copy response|Copy)$/.test((button.getAttribute('aria-label') || button.title || button.innerText || '').trim())))
)`;

export const geminiCompletedAnswer = `(turn => {
    if ((${geminiAnswerStreaming})(turn)) return '';
    const marker = turn.querySelector('.response-footer.complete');
    if (!(marker?.offsetWidth > 0 && !marker.closest(${JSON.stringify(answerBody)})) &&
        !(${geminiFooterCopyButton})(turn)) return '';
    return turn.querySelector('message-content')?.innerText.trim();
})`;

// Gemini can render JSON and YAML as interactive trees. Prefer their code view or the
// turn-scoped copy action when a plain DOM read would lose the original payload.
export const readPickerAnswer = String.raw`(async function readGeminiAnswer(last, text) {
    const body = last?.querySelector('message-content');
    const all = (root, selector) => [...(root?.querySelectorAll(selector) || [])];
    const blockSelector = 'code-block,.code-block,[data-test-id="code-block"],pre';
    const controls = 'button,[role=tab]';
    const tabs = all(body, controls).filter(tab => {
        const segmented = tab.matches('gem-segmented-button[data-value="code"] button');
        if (tab.closest('pre,code') || (!segmented && tab.innerText.trim() !== 'Code')) return false;
        const group = tab.closest('gem-segmented-button-row,[role=group],[role=tablist],header') || tab.parentElement;
        return group.querySelector('gem-segmented-button[data-value="tree"]') || all(group, controls).some(t => t.innerText.trim() === 'Tree');
    });
    const signals = all(body, 'json-yaml-tree-view,.tree-row[role=row],.copy-path-button,[aria-label^="Copy JSONPath"]').concat(tabs);
    const blocks = () => all(body, blockSelector).filter(b => !b.parentElement.closest(blockSelector));
    const zeroSize = ({width, height}) => !width || !height;
    const hidden = b => zeroSize((b.querySelector('.code-block') || b).getBoundingClientRect());
    const visible = blocks().filter(b => !hidden(b)), boxes = visible.filter(b => signals.some(w => b.contains(w)));
    const empty = visible.filter(b => !(b.matches('pre') ? [b] : all(b, 'pre,code,textarea')).some(n => (n.value ?? n.textContent).trim()));
    const has_viewer_dom = !!(signals.length || empty.length);
    const result = (extraction_path, text, copy_fallback = null) => ({text, extraction_path, has_viewer_dom, copy_fallback});
    const dom = reason => result('dom', text, reason);
    if ((${geminiAnswerStreaming})(last)) return dom('unready');
    if (!has_viewer_dom) return dom('no_viewer');
    const settle = () => new Promise(resolve => setTimeout(resolve, 250));
    const source = b => [b.querySelector('code.code-container'), b.querySelector('pre.only-show-to-message-actions')].find(n => n?.textContent.trim());
    async function readCode() {
        if (!boxes.length || [...signals, ...empty].some(w => !boxes.some(b => b.contains(w)))) return;
        const swaps = [];
        try {
            for (const box of boxes) {
                const tab = tabs.find(t => box.contains(t));
                if (!source(box) && tab && tab.getAttribute('aria-pressed') !== 'true') tab.click();
            }
            for (let i = 0; i < 12 && !boxes.every(source); i++) await settle();
            for (const box of boxes) {
                const raw = source(box), code = box.querySelector('code.code-container');
                if (!raw || !body.contains(box) || hidden(box)) return;
                const lang = (box.querySelector('[data-code-language]')?.dataset.codeLanguage ||
                    code?.className.match(/\blanguage-([\w-]+)/)?.[1] || box.querySelector('.type-label')?.textContent || '').trim().toLowerCase();
                if (lang === 'json') JSON.parse(raw.textContent);
                else if (lang !== 'yaml' && lang !== 'yml') return;
                const pre = document.createElement('pre');
                pre.textContent = '\x60\x60\x60' + lang + '\n' + raw.textContent + '\n\x60\x60\x60';
                swaps.push([box, pre, box.style.display]);
            }
            for (const b of blocks().filter(hidden)) swaps.push([b, null, b.style.display]);
            for (const [box, pre] of swaps) {
                if (pre) box.before(pre);
                box.style.display = 'none';
            }
            return result('code', body.innerText);
        } catch { return null; }
        finally { for (const [box, pre, display] of swaps) { pre?.remove(); box.style.display = display; } }
    }
    const answer = await readCode();
    if (answer) return answer;
    const execution = 'code-execution,code-execution-result,code-execution-output,tool-output,tool-result,' +
        '[class*="code-execution"],[data-test-id*="code-execution"],[class*="tool-output"],[data-test-id*="tool-output"],' + blockSelector;
    const hasExecution = () => blocks().some(hidden) || all(last, execution).some(node => !body.contains(node));
    if (hasExecution()) return dom('codeexec');
    const units = [...visible, ...signals];
    const blockCount = units.filter(b => !units.some(other => other !== b && other.contains(b))).length;
    const button = (${geminiFooterCopyButton})(last);
    if (!button) return dom('no_footer');
    const clip = navigator.clipboard, restore = [];
    let copied;
    const capture = value => { if (value?.trim()) copied = value; };
    const onCopy = event => {
        event.preventDefault();
        const field = document.activeElement;
        capture(event.clipboardData?.getData('text/plain') ||
            (field?.tagName === 'TEXTAREA' ? field.value.slice(field.selectionStart, field.selectionEnd) : ''));
    };
    try {
        for (const [key, value] of Object.entries({
            writeText: async value => capture(value),
            write: async items => {
                const item = items.find(i => i.types.includes('text/plain'));
                if (item) capture(await (await item.getType('text/plain')).text());
            },
        })) {
            if (!clip) break;
            const prior = Object.getOwnPropertyDescriptor(clip, key);
            Object.defineProperty(clip, key, {configurable: true, value});
            restore.push(() => prior ? Object.defineProperty(clip, key, prior) : delete clip[key]);
        }
        window.addEventListener('copy', onCopy);
        button.click();
        if (!copied) await settle();
        if (!copied) return dom('empty');
        const fences = copied.match(/^[ \t]*(?:\x60{3,}|~{3,})/gm);
        if (hasExecution() || fences?.length > 2 * blockCount) return dom('codeexec');
        const length = body.innerText.length;
        if (length > 600 && copied.length + 250 * blockCount + 200 < 0.4 * length) return dom('short');
        return result('copy', copied);
    } catch { return dom('exception'); } finally {
        window.removeEventListener('copy', onCopy);
        restore.forEach(fn => fn());
    }
})`;
