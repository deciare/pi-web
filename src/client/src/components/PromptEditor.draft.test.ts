// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { machineSessionKey } from "../machineKeys";
import { loadDraft, saveDraft } from "../promptDraftStorage";
import { PromptEditor } from "./PromptEditor";
import { promptDocumentText, promptEditorView, requiredView, settleComposer } from "./promptEditor.testSupport";

class MemoryStorage implements Storage {
  private readonly values = new Map<string, string>();

  get length(): number { return this.values.size; }
  clear(): void { this.values.clear(); }
  getItem(key: string): string | null { return this.values.get(key) ?? null; }
  key(index: number): string | null { return Array.from(this.values.keys())[index] ?? null; }
  removeItem(key: string): void { this.values.delete(key); }
  setItem(key: string, value: string): void { this.values.set(key, value); }
}

const editors: PromptEditor[] = [];

beforeEach(() => {
  Object.defineProperty(globalThis, "localStorage", { value: new MemoryStorage(), configurable: true });
});

afterEach(() => {
  for (const editor of editors) editor.remove();
  editors.length = 0;
  document.body.replaceChildren();
  Object.defineProperty(globalThis, "localStorage", { value: undefined, configurable: true });
});

/** A mounted composer whose editor has been given `text` and left with its caret at the end. */
async function mountedEditor(machineId: string, sessionId: string, text: string): Promise<PromptEditor> {
  const editor = new PromptEditor();
  editor.machineId = machineId;
  editor.sessionId = sessionId;
  editors.push(editor);
  document.body.append(editor);
  const view = await promptEditorView(editor);
  editor.replaceText(text);
  await settleComposer();
  view.focus();
  return editor;
}

describe("PromptEditor draft replacement", () => {
  it("replaces the durable draft and the document, moves the caret, and resets completion state", async () => {
    const key = machineSessionKey("remote-a", "session-1");
    const editor = await mountedEditor("remote-a", "session-1", "/old");
    Reflect.set(editor, "currentInputMode", { kind: "command" });
    Reflect.set(editor, "completions", [{ kind: "command", insertText: "/tree", replaceFrom: 0, replaceTo: 4 }]);
    Reflect.set(editor, "selectedIndex", 3);
    Reflect.set(editor, "requestVersion", 7);

    editor.replaceText("!pwd");
    await settleComposer();

    expect(editor.text).toBe("!pwd");
    expect(promptDocumentText(editor)).toBe("!pwd");
    expect(loadDraft(key)).toBe("!pwd");
    expect(Reflect.get(editor, "currentInputMode")).toEqual({ kind: "shell", excludeFromContext: false });
    expect(Reflect.get(editor, "completions")).toEqual([]);
    expect(Reflect.get(editor, "selectedIndex")).toBe(0);
    expect(Reflect.get(editor, "requestVersion")).toBe(8);
    // Replacing the text leaves the caret after it, ready to continue typing.
    const view = requiredView(editor);
    expect(view.state.selection.from).toBe(view.state.doc.content.size - 1);
  });

  it("clears an existing durable draft and the document", async () => {
    const key = machineSessionKey("local", "session-2");
    const editor = await mountedEditor("local", "session-2", "stale text");
    saveDraft(key, "stale text");

    editor.replaceText("");
    await settleComposer();

    expect(loadDraft(key)).toBe("");
    expect(promptDocumentText(editor)).toBe("");
    expect(Reflect.get(editor, "currentInputMode")).toEqual({ kind: "normal" });
  });
});
