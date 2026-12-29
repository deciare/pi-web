// @vitest-environment happy-dom
import { afterEach, it, expect } from "vitest";
import { PromptEditor } from "./PromptEditor";
import { promptEditorView } from "./promptEditor.testSupport";

afterEach(() => {
  const active = document.activeElement;
  if (active instanceof HTMLElement) active.blur();
  document.body.replaceChildren();
  localStorage.clear();
});

function status(tools: { active: number; total: number }) {
  return {
    sessionId: "test",
    isStreaming: false,
    isCompacting: false,
    isBashRunning: false,
    pendingMessageCount: 0,
    queuedMessages: [],
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    cost: 0,
    tools,
  };
}

it("re-renders the tools indicator when only the tools summary changes", async () => {
  const editor = new PromptEditor();
  editor.onSelectTools = () => undefined;
  editor.status = status({ active: 2, total: 2 });
  document.body.append(editor);
  await promptEditorView(editor);
  const filled = () => editor.renderRoot.querySelector(".select-tools svg")?.classList.contains("prompt-action-icon-filled") ?? false;
  expect(filled()).toBe(true);

  editor.status = status({ active: 1, total: 2 });
  await editor.updateComplete;
  expect(filled()).toBe(false);

  editor.status = status({ active: 2, total: 2 });
  await editor.updateComplete;
  expect(filled()).toBe(true);
});
