// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, type SessionModel } from "../api";
import { PromptEditor } from "./PromptEditor";
import { promptEditorView, setPromptDocument } from "./promptEditor.testSupport";
import { installPopoverFake } from "./anchoredPopup.testSupport";

installPopoverFake();

const sonnet: SessionModel = { provider: "anthropic", id: "claude-sonnet-4-5", name: "Claude Sonnet 4.5" };
const gpt: SessionModel = { provider: "openai", id: "gpt-5.2" };

const editors: PromptEditor[] = [];

afterEach(() => {
  for (const editor of editors) editor.remove();
  editors.length = 0;
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("PromptEditor model completions", () => {
  it("requests models for the session and maps a # token to model completions", async () => {
    const models = vi.spyOn(api, "models").mockResolvedValue({ models: [sonnet, gpt] });
    const editor = await mount("please use #cla", "remote-a");

    expect(models).toHaveBeenCalledWith({ id: "session-1", cwd: "/repo" }, "remote-a");
    expect(currentCompletions(editor)).toEqual([
      { kind: "model", replaceFrom: 12, replaceTo: 16, insertText: "#anthropic/claude-sonnet-4-5", detail: "anthropic", description: "Claude Sonnet 4.5" },
    ]);
    expect(Reflect.get(editor, "selectedIndex")).toBe(0);
  });

  it("lists every model for a bare # token", async () => {
    vi.spyOn(api, "models").mockResolvedValue({ models: [sonnet, gpt] });
    const editor = await mount("#");

    expect(currentCompletions(editor)).toEqual([
      { kind: "model", replaceFrom: 1, replaceTo: 2, insertText: "#anthropic/claude-sonnet-4-5", detail: "anthropic", description: "Claude Sonnet 4.5" },
      { kind: "model", replaceFrom: 1, replaceTo: 2, insertText: "#openai/gpt-5.2", detail: "openai" },
    ]);
  });

  it("clears completions when the models request fails", async () => {
    vi.spyOn(api, "models").mockRejectedValue(new Error("models unavailable"));
    const editor = await mount("#cla", undefined, false);

    expect(currentCompletions(editor)).toEqual([]);
  });

  it("does not request models without session context", async () => {
    const models = vi.spyOn(api, "models").mockResolvedValue({ models: [sonnet] });
    const editor = new PromptEditor();
    editors.push(editor);
    document.body.append(editor);
    await promptEditorView(editor);
    setPromptDocument(editor, "#cla");
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(models).not.toHaveBeenCalled();
    expect(currentCompletions(editor)).toEqual([]);
  });
});

/**
 * A mounted composer holding `draft`, after the completion request it triggers
 * has landed. `expectItems` is false for the failing-request cases, where
 * "settled" has to mean "the rejection was handled".
 */
async function mount(draft: string, machineId?: string, expectItems = true): Promise<PromptEditor> {
  const editor = new PromptEditor();
  editor.sessionId = "session-1";
  editor.cwd = "/repo";
  if (machineId !== undefined) editor.machineId = machineId;
  editors.push(editor);
  document.body.append(editor);
  await promptEditorView(editor);
  setPromptDocument(editor, draft);
  if (expectItems) {
    await vi.waitFor(() => { expect(currentCompletions(editor).length).toBeGreaterThan(0); });
  } else {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  return editor;
}

function currentCompletions(editor: PromptEditor): readonly unknown[] {
  const completions: unknown = Reflect.get(editor, "completions");
  if (!Array.isArray(completions)) throw new Error("Expected the completion list");
  return completions;
}
