// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../api";
import { PromptEditor } from "./PromptEditor";
import { promptEditorView, setPromptDocument } from "./promptEditor.testSupport";
import { installPopoverFake } from "./anchoredPopup.testSupport";

installPopoverFake();

const editors: PromptEditor[] = [];

afterEach(() => {
  for (const editor of editors) editor.remove();
  editors.length = 0;
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe("PromptEditor command completions", () => {
  it("maps slash commands, including argument hints, to completion items", async () => {
    vi.spyOn(api, "commands").mockResolvedValue([
      { name: "pr", source: "prompt", description: "Review PRs from URLs", argumentHint: "<PR-URL>" },
      { name: "tree", source: "builtin", description: "Navigate session tree" },
    ]);
    const editor = await mount("/");

    expect(currentCompletions(editor)).toEqual([
      { kind: "command", replaceFrom: 1, replaceTo: 2, insertText: "/pr", detail: "prompt", description: "Review PRs from URLs", argumentHint: "<PR-URL>" },
      { kind: "command", replaceFrom: 1, replaceTo: 2, insertText: "/tree", detail: "builtin", description: "Navigate session tree" },
    ]);
  });

  it("keeps all matching skills beyond twelve and still filters by name", async () => {
    const skills = Array.from({ length: 40 }, (_, index) => ({
      name: `skill:example-${String(index + 1).padStart(2, "0")}`,
      source: "skill" as const,
    }));
    vi.spyOn(api, "commands").mockResolvedValue([
      { name: "tree", source: "builtin" },
      ...skills,
    ]);
    const editor = await mount("/skill:");

    expect(currentCompletions(editor)).toEqual(skills.map((skill) => ({
      kind: "command", replaceFrom: 1, replaceTo: 8,
      insertText: `/${skill.name}`, detail: "skill",
    })));

    setPromptDocument(editor, "/skill:example-40");
    await vi.waitFor(() => {
      expect(currentCompletions(editor)).toEqual([
        { kind: "command", replaceFrom: 1, replaceTo: 18, insertText: "/skill:example-40", detail: "skill" },
      ]);
    });
  });

  it("filters commands by the typed query", async () => {
    vi.spyOn(api, "commands").mockResolvedValue([
      { name: "pr", source: "prompt", argumentHint: "<PR-URL>" },
      { name: "tree", source: "builtin" },
    ]);
    const editor = await mount("/t");

    expect(currentCompletions(editor)).toEqual([
      { kind: "command", replaceFrom: 1, replaceTo: 3, insertText: "/tree", detail: "builtin" },
    ]);
  });
});

/** A mounted composer holding `draft`, once the completion request it triggers has landed. */
async function mount(draft: string): Promise<PromptEditor> {
  const editor = new PromptEditor();
  editor.sessionId = "session-1";
  editor.cwd = "/repo";
  editors.push(editor);
  document.body.append(editor);
  await promptEditorView(editor);
  setPromptDocument(editor, draft);
  await vi.waitFor(() => { expect(currentCompletions(editor).length).toBeGreaterThan(0); });
  return editor;
}

function currentCompletions(editor: PromptEditor): readonly unknown[] {
  const completions: unknown = Reflect.get(editor, "completions");
  if (!Array.isArray(completions)) throw new Error("Expected the completion list");
  return completions;
}
