import { expect } from "vitest";
import type { EditorView } from "@milkdown/kit/prose/view";
import { TextSelection } from "@milkdown/kit/prose/state";
import type { PromptEditor } from "./PromptEditor";

/** Let the editor finish work it queued: `replaceText` and `setText` land a tick later. */
export function settleComposer(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/**
 * The composer's ProseMirror view, once Milkdown has created it.
 *
 * Mounting is asynchronous: `updateComplete` reports the element's first render,
 * which happens before the editor exists. One macrotask is enough — the same
 * tick that finishes `Editor.create()`.
 */
export async function promptEditorView(editor: PromptEditor): Promise<EditorView> {
  await editor.updateComplete;
  await settleComposer();
  return requiredView(editor);
}

/** The mounted view, for the many assertions made after mounting has been awaited. */
export function requiredView(editor: PromptEditor): EditorView {
  const view = editor.view;
  expect(view).toBeDefined();
  if (view === undefined) throw new Error("Prompt editor did not mount");
  return view;
}

/**
 * The document as the reader would read it: block boundaries become blank
 * lines, which is also what the composer puts on the wire.
 */
export function promptDocumentText(editor: PromptEditor): string {
  const { doc } = requiredView(editor).state;
  return doc.textBetween(0, doc.content.size, "\n\n");
}

/** A keydown where ProseMirror's own handlers and the composer both see it. */
export function pressKey(editor: PromptEditor, key: string, modifiers: KeyboardEventInit = {}): KeyboardEvent {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, composed: true, cancelable: true, ...modifiers });
  requiredView(editor).dom.dispatchEvent(event);
  return event;
}

/**
 * Replace the document and put the caret where the text says.
 *
 * `caret` is an offset into the plain text of the document, which is what the
 * composer's own callers think in; ProseMirror counts a paragraph's opening
 * token as position 1, hence the shift. Blocks are separated by a blank line,
 * matching what the composer serialises.
 */
export function setPromptDocument(editor: PromptEditor, text: string, caret = text.length): void {
  const view = requiredView(editor);
  const { state } = view;
  const blocks = text.split("\n\n").map((block) => state.schema.node("paragraph", null, block === "" ? [] : [state.schema.text(block)]));
  const transaction = state.tr.replaceWith(0, state.doc.content.size, blocks);
  const position = Math.max(1, Math.min(caret + 1, transaction.doc.content.size - 1));
  transaction.setSelection(TextSelection.create(transaction.doc, position));
  view.dispatch(transaction);
}
