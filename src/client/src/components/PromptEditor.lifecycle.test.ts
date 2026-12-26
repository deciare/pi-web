// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionStatus, SlashCommand } from "../api";
import { api } from "../api";
import type { PromptEditor as PromptEditorElement } from "./PromptEditor";
import { PromptEditor } from "./PromptEditor";
import { installPopoverFake } from "./anchoredPopup.testSupport";
import { deepActiveElement } from "./modalLayerRegistry";
installPopoverFake();
import type { AutocompleteMenu } from "./AutocompleteMenu";
import { pressKey, promptDocumentText, promptEditorView, setPromptDocument, settleComposer } from "./promptEditor.testSupport";


afterEach(() => {
  document.body.replaceChildren();
  localStorage.clear();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("PromptEditor focus readiness", () => {
  it("applies a deferred focus when the pending update only carries a render-equal status", async () => {
    const editor = new PromptEditor();
    editor.status = idleStatus();
    document.body.append(editor);
    await editor.updateComplete;

    // Streaming replaces status with equal copies; that update skips rendering.
    editor.status = idleStatus();
    editor.focusInput();
    await editor.updateComplete;

    await settleComposer();
    expect(deepActiveElement(document)).toBe(editor.view?.dom);
  });
});

function idleStatus(): SessionStatus {
  return {
    sessionId: "session-a", isStreaming: false, isCompacting: false, isBashRunning: false, pendingMessageCount: 0, queuedMessages: [],
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 }, cost: 0,
  };
}

describe("PromptEditor completion reset lifecycle", () => {
  it.each(["session", "machine"] as const)("synchronizes an empty %s draft without a redundant host update", async (change) => {
    const editor = new PromptEditor();
    editor.sessionId = "session-a";
    editor.cwd = "/repo";
    document.body.append(editor);
    const view = await promptEditorView(editor);
    editor.replaceText("Hello");
    await settleComposer();
    await editor.updateComplete;
    expect(promptDocumentText(editor)).toBe("Hello");

    if (change === "session") editor.sessionId = "session-b";
    else editor.machineId = "remote-b";
    await editor.updateComplete;
    await settleComposer();

    expect(promptDocumentText(editor)).toBe("");
    // ProseMirror keeps a document of at least one block, so "empty" is a lone
    // paragraph with the caret at its start.
    expect(view.state.selection.from).toBe(1);
    expect(editor.isUpdatePending).toBe(false);
    expect(completionMenu(editor).items).toEqual([]);

    // The original machine/session draft survives switching away and back.
    if (change === "session") editor.sessionId = "session-a";
    else editor.machineId = "local";
    await editor.updateComplete;
    await settleComposer();
    expect(promptDocumentText(editor)).toBe("Hello");
    expect(editor.isUpdatePending).toBe(false);
  });

  it("clears a populated menu and resets selection when the document has no trigger", async () => {
    vi.spyOn(api, "commands").mockResolvedValue([
      { name: "tree", source: "builtin" },
      { name: "trim", source: "prompt" },
    ]);
    const editor = new PromptEditor();
    editor.sessionId = "session-a";
    editor.cwd = "/repo";
    document.body.append(editor);
    await promptEditorView(editor);
    editDocument(editor, "/tr");
    await vi.waitFor(() => {
      expect(completionMenu(editor).shadowRoot?.querySelectorAll("button")).toHaveLength(2);
    });
    pressKey(editor, "ArrowDown");
    await editor.updateComplete;
    expect(completionMenu(editor).selectedIndex).toBe(1);

    editDocument(editor, "Hello");
    await editor.updateComplete;
    expect(editor.isUpdatePending).toBe(false);
    expect(completionMenu(editor).items).toEqual([]);
    expect(completionMenu(editor).selectedIndex).toBe(0);
    await completionMenu(editor).updateComplete;
    expect(completionMenu(editor).shadowRoot?.querySelector("button")).toBeNull();
    expect(promptDocumentText(editor)).toBe("Hello");
  });

  it("starts the command request immediately, shares it while in flight, and then filters locally", async () => {
    let resolveCommands!: (commands: SlashCommand[]) => void;
    const pending = new Promise<SlashCommand[]>((resolve) => { resolveCommands = resolve; });
    const commands = vi.spyOn(api, "commands").mockReturnValue(pending);
    const editor = new PromptEditor();
    editor.sessionId = "session-a";
    editor.cwd = "/repo";
    document.body.append(editor);
    await promptEditorView(editor);
    editDocument(editor, "/");
    expect(commands).toHaveBeenCalledOnce();
    editDocument(editor, "/t");
    editDocument(editor, "/tre");
    expect(commands).toHaveBeenCalledOnce();
    resolveCommands([{ name: "tree", source: "builtin" }, { name: "trim", source: "prompt" }]);
    await pending;
    await Promise.resolve();
    await editor.updateComplete;
    expect(completionMenu(editor).items.map((item) => item.insertText)).toEqual(["/tree"]);

    editDocument(editor, "/tri");
    await editor.updateComplete;
    expect(completionMenu(editor).items).toEqual([
      { kind: "command", replaceFrom: 1, replaceTo: 5, insertText: "/trim", detail: "prompt" },
    ]);
    expect(commands).toHaveBeenCalledOnce();
  });

  it("reuses the command list across searches and refreshes it only on a new search after expiry", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(0);
    const commands = vi.spyOn(api, "commands")
      .mockResolvedValueOnce([{ name: "tree", source: "builtin" }])
      .mockResolvedValueOnce([{ name: "trim", source: "prompt" }]);
    const editor = new PromptEditor();
    editor.sessionId = "session-a";
    editor.cwd = "/repo";
    document.body.append(editor);
    await promptEditorView(editor);
    editDocument(editor, "/tr");
    await vi.waitFor(() => {
      expect(completionMenu(editor).items.map((item) => item.insertText)).toEqual(["/tree"]);
    });

    vi.setSystemTime(30_000);
    editDocument(editor, "");
    editDocument(editor, "/t");
    await editor.updateComplete;
    expect(completionMenu(editor).items.map((item) => item.insertText)).toEqual(["/tree"]);
    expect(commands).toHaveBeenCalledOnce();

    vi.setSystemTime(61_000);
    editDocument(editor, "/tr");
    expect(commands).toHaveBeenCalledOnce();
    editDocument(editor, "");
    editDocument(editor, "/tr");
    expect(commands).toHaveBeenCalledTimes(2);
    await vi.waitFor(() => {
      expect(completionMenu(editor).items.map((item) => item.insertText)).toEqual(["/trim"]);
    });
  });

  it.each(["document", "session", "machine"] as const)("invalidates an in-flight command request when the %s changes to a no-trigger draft", async (change) => {
    let resolveCommands!: (commands: SlashCommand[]) => void;
    const pending = new Promise<SlashCommand[]>((resolve) => { resolveCommands = resolve; });
    const commands = vi.spyOn(api, "commands").mockReturnValue(pending);
    const editor = new PromptEditor();
    editor.sessionId = "session-a";
    editor.cwd = "/repo";
    document.body.append(editor);
    await promptEditorView(editor);
    editDocument(editor, "/tr");
    expect(commands.mock.calls).toEqual([[{ id: "session-a", cwd: "/repo" }, "local"]]);

    if (change === "document") editDocument(editor, "Hello");
    else if (change === "session") editor.sessionId = "session-b";
    else editor.machineId = "remote-b";
    await editor.updateComplete;
    await settleComposer();
    expect(promptDocumentText(editor)).toBe(change === "document" ? "Hello" : "");
    expect(editor.isUpdatePending).toBe(false);
    expect(completionMenu(editor).items).toEqual([]);

    resolveCommands([{ name: "tree", source: "builtin" }]);
    await pending;
    await Promise.resolve();
    await editor.updateComplete;
    await completionMenu(editor).updateComplete;
    expect(completionMenu(editor).items).toEqual([]);
    expect(completionMenu(editor).shadowRoot?.querySelector("button")).toBeNull();
    expect(promptDocumentText(editor)).toBe(change === "document" ? "Hello" : "");
    expect(editor.isUpdatePending).toBe(false);
  });
});

function editDocument(editor: PromptEditorElement, text: string): void {
  const view = editor.view;
  if (view === undefined) throw new Error("Expected a mounted editor");
  setPromptDocument(editor, text);
}

function completionMenu(editor: PromptEditorElement): AutocompleteMenu {
  const menu = editor.shadowRoot?.querySelector<AutocompleteMenu>("autocomplete-menu");
  if (menu === null || menu === undefined) throw new Error("Expected the rendered completion menu");
  return menu;
}
