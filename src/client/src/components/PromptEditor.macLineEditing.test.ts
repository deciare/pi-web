// @vitest-environment happy-dom
// macOS regression: CodeMirror's defaultKeymap binds block comment to Alt-A, whose macOS
// spelling is Ctrl-A. Its shifted-letter fallback made Ctrl-Shift-A insert an HTML comment
// instead of selecting to the start of the line, which is the platform's own behaviour.
import { afterEach, describe, expect, it, vi } from "vitest";

// @codemirror/view reads the platform once, at import time, so set it before importing the
// editor and everything it pulls in.
Object.defineProperty(navigator, "platform", { value: "MacIntel", configurable: true });
Object.defineProperty(navigator, "userAgent", {
  value: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:140.0) Gecko/20100101 Firefox/140.0",
  configurable: true,
});

const { PromptEditor } = await import("./PromptEditor");
const { installPopoverFake } = await import("./anchoredPopup.testSupport");
const { COMPOSER_SEND_DESKTOP } = await import("../composerShortcuts");
installPopoverFake();

afterEach(() => {
  document.body.replaceChildren();
  localStorage.clear();
  vi.restoreAllMocks();
});

async function mountWithText(text: string) {
  const editor = new PromptEditor();
  editor.shortcuts = { [COMPOSER_SEND_DESKTOP]: "enter" };
  document.body.append(editor);
  await editor.updateComplete;
  editor.replaceText(text);
  return editor;
}

function press(editor: InstanceType<typeof PromptEditor>, key: string, modifiers: KeyboardEventInit = {}) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, composed: true, cancelable: true, ...modifiers });
  editor.view?.contentDOM.dispatchEvent(event);
  return event;
}

describe("macOS line editing in the composer", () => {
  it("leaves Ctrl-Shift-A to the platform instead of inserting a block comment", async () => {
    const editor = await mountWithText("hello world");
    const event = press(editor, "A", { ctrlKey: true, shiftKey: true });
    expect(editor.view?.state.doc.toString()).toBe("hello world");
    expect(event.defaultPrevented).toBe(false);
  });

  it("still toggles a block comment from the documented shortcut", async () => {
    const editor = await mountWithText("hello world");
    press(editor, "/", { metaKey: true });
    expect(editor.view?.state.doc.toString()).toBe("<!-- hello world -->");
  });
});
