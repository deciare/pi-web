// @vitest-environment happy-dom
import { afterEach, expect, it } from "vitest";
import { PromptEditor } from "./PromptEditor";
import { promptEditorMessages as messages } from "../promptEditorMessages";
import { promptDocumentText, promptEditorView, settleComposer } from "./promptEditor.testSupport";

const editors: PromptEditor[] = [];
afterEach(() => {
  for (const editor of editors) editor.remove();
  editors.length = 0;
  document.body.replaceChildren();
  localStorage.clear();
});

it("keeps the empty prompt hint out of the editable line and restores it after clearing", async () => {
  const editor = new PromptEditor();
  editors.push(editor);
  document.body.append(editor);
  const view = await promptEditorView(editor);

  // The hint is the composer's own element beside the editor, not a widget
  // inside the document: the text it draws is CSS-generated, so it can never be
  // selected, sent, or read back as content.
  const assertEmptyHint = () => {
    expect(promptDocumentText(editor)).toBe("");
    expect(view.dom.textContent).toBe("");
    const hint = editor.renderRoot.querySelector(".prompt-placeholder");
    expect(hint?.getAttribute("data-placeholder")).toBe(messages.t("placeholder"));
    expect(hint?.getAttribute("data-placeholder")).toContain("# for models");
    expect(hint?.textContent).toBe("");
  };
  assertEmptyHint();

  editor.replaceText("Hello");
  await settleComposer();
  expect(promptDocumentText(editor)).toBe("Hello");
  expect(view.dom.textContent).toBe("Hello");
  expect(editor.renderRoot.querySelector(".prompt-placeholder")).toBeNull();

  editor.replaceText("");
  await settleComposer();
  assertEmptyHint();
});
