// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from "vitest";
import { installPopoverFake } from "./anchoredPopup.testSupport";
installPopoverFake();
import type { NavigationTreeSnapshot } from "../../../shared/navigationTree";
import { SessionFolderTree } from "./SessionFolderTree";

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

function session(id: string, modified: string, extra: Record<string, unknown> = {}) {
  return {
    id, path: `/sessions/${id}.jsonl`, cwd: "/work", created: modified, modified,
    messageCount: 1, firstMessage: id, ...extra,
  };
}

const tree: NavigationTreeSnapshot = {
  revision: 3,
  folders: [
    { id: "f1", parentId: null, name: "Project work" },
    { id: "f2", parentId: "f1", name: "Ideas" },
  ],
  placements: { root: ["f1"], child: ["f1"] },
  sessionIds: ["pinned"],
  sessions: [
    session("root", "2026-11-01T00:00:00Z", { name: "Root session", projectId: "p1", workspaceId: "w1" }),
    session("child", "2026-11-02T00:00:00Z", { name: "Child session", projectId: "p1", workspaceId: "w1", parentSessionPath: "/sessions/root.jsonl", agentSubsession: true }),
    session("pinned", "2026-10-01T00:00:00Z", { name: "Pinned session", projectId: "p1", workspaceId: "w1" }),
    session("loose", "2026-11-03T00:00:00Z", { name: "Loose session" }),
    session("old", "2026-01-01T00:00:00Z", { name: "Old session", archived: true, archivedAt: "2026-02-01T00:00:00Z", projectId: "p1", workspaceId: "w1" }),
  ],
};

async function mount(overrides: Partial<SessionFolderTree> = {}): Promise<SessionFolderTree> {
  const element = Object.assign(new SessionFolderTree(), { tree, currentProjectId: "p1", currentWorkspaceId: "w1" }, overrides);
  document.body.append(element);
  await element.updateComplete;
  return element;
}

function rows(element: SessionFolderTree): HTMLElement[] {
  return [...element.renderRoot.querySelectorAll<HTMLElement>(".session-row")];
}

function folderRows(element: SessionFolderTree): HTMLElement[] {
  return [...element.renderRoot.querySelectorAll<HTMLElement>(".folder-row")];
}

describe("session folder tree", () => {
  it("renders folders, pinned-first rows, nested subsessions and Ungrouped", async () => {
    const element = await mount();
    expect(folderRows(element).map((row) => row.dataset["folderId"])).toEqual(["f1", "f2", "ungrouped", "archived"]);
    const ids = rows(element).map((row) => row.dataset["sessionId"]);
    expect(ids).toEqual(["root", "pinned", "loose"]);
    expect(folderRows(element)[0]?.querySelector(".folder-count")?.textContent).toContain("2 sessions");
    // The child row is hidden behind the subsession disclosure, not sorted as a root.
    expect(ids).not.toContain("child");
    const toggle = [...element.renderRoot.querySelectorAll<HTMLButtonElement>(".subsession-toggle")][0];
    toggle?.click();
    await element.updateComplete;
    expect(rows(element).map((row) => row.dataset["sessionId"])).toContain("child");
  });

  it("selects a row and ignores clicks on its menu toggle", async () => {
    const onSelect = vi.fn();
    const element = await mount({ onSelect });
    const row = rows(element).find((candidate) => candidate.dataset["sessionId"] === "root");
    if (row === undefined) throw new Error("Missing row");
    row.click();
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ id: "root", projectId: "p1" }));
    onSelect.mockClear();
    row.querySelector<HTMLElement>(".action-menu-toggle")?.click();
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("moves a session into a folder through the row menu dialog", async () => {
    const onSetPlacement = vi.fn().mockResolvedValue(undefined);
    const element = await mount({ onSetPlacement });
    const row = rows(element).find((candidate) => candidate.dataset["sessionId"] === "loose");
    if (row === undefined) throw new Error("Missing row");
    row.querySelector<HTMLElement>(".action-menu-toggle")?.click();
    await element.updateComplete;
    const move = [...element.renderRoot.querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent.trim() === "Move to folder…");
    if (move === undefined) throw new Error("Missing move action");
    move.click();
    await element.updateComplete;
    const options = [...element.renderRoot.querySelectorAll<HTMLButtonElement>(".ui-selection-option")];
    const target = options.find((button) => button.textContent.includes("Ideas"));
    if (target === undefined) throw new Error("Missing folder target");
    expect(target.classList.contains("nested")).toBe(true);
    expect(options.find((button) => button.textContent.includes("Project work"))?.classList.contains("nested")).toBe(false);
    target.click();
    await element.updateComplete;
    expect(onSetPlacement).toHaveBeenCalledWith("loose", ["f2"]);
  });

  it("creates, renames and deletes folders through the folder menu", async () => {
    const onWriteFolders = vi.fn().mockResolvedValue(undefined);
    const prompt = vi.fn(() => "New folder");
    const confirm = vi.fn(() => true);
    vi.stubGlobal("prompt", prompt);
    vi.stubGlobal("confirm", confirm);
    const element = await mount({ onWriteFolders });
    folderRows(element)[0]?.querySelector<HTMLElement>(".action-menu-toggle")?.click();
    await element.updateComplete;
    const buttons = [...element.renderRoot.querySelectorAll<HTMLButtonElement>(".action-menu-panel button")];
    buttons.find((button) => button.textContent.trim() === "New folder inside")?.click();
    await element.updateComplete;
    expect(onWriteFolders).toHaveBeenCalledWith([{ type: "create", parentId: "f1", name: "New folder" }]);

    folderRows(element)[0]?.querySelector<HTMLElement>(".action-menu-toggle")?.click();
    await element.updateComplete;
    [...element.renderRoot.querySelectorAll<HTMLButtonElement>(".action-menu-panel button")].find((button) => button.textContent.trim() === "Rename folder…")?.click();
    await element.updateComplete;
    expect(onWriteFolders).toHaveBeenLastCalledWith([{ type: "rename", id: "f1", name: "New folder" }]);

    folderRows(element)[0]?.querySelector<HTMLElement>(".action-menu-toggle")?.click();
    await element.updateComplete;
    [...element.renderRoot.querySelectorAll<HTMLButtonElement>(".action-menu-panel button")].find((button) => button.textContent.trim() === "Delete folder")?.click();
    await element.updateComplete;
    expect(confirm).toHaveBeenCalled();
    expect(onWriteFolders).toHaveBeenLastCalledWith([{ type: "delete", id: "f1" }]);
    vi.unstubAllGlobals();
  });

  it("reparents a folder through the menu instead of a drag", async () => {
    const onWriteFolders = vi.fn().mockResolvedValue(undefined);
    const element = await mount({ onWriteFolders });
    const ideas = folderRows(element).find((row) => row.dataset["folderId"] === "f2");
    ideas?.querySelector<HTMLElement>(".action-menu-toggle")?.click();
    await element.updateComplete;
    [...element.renderRoot.querySelectorAll<HTMLButtonElement>(".action-menu-panel button")].find((button) => button.textContent.trim() === "Move folder…")?.click();
    await element.updateComplete;
    const destinations = [...element.renderRoot.querySelectorAll<HTMLButtonElement>(".ui-selection-option")];
    expect(destinations.map((button) => button.textContent.trim())).toEqual(["Top level", "Project work"]);
    destinations[0]?.click();
    await element.updateComplete;
    expect(onWriteFolders).toHaveBeenCalledWith([{ type: "move", id: "f2", parentId: null }]);
  });

  it("filters to the selected project and shows archived sessions on demand", async () => {
    const element = await mount();
    expect(rows(element).map((row) => row.dataset["sessionId"])).toContain("loose");
    const allSessions = element.renderRoot.querySelector<HTMLInputElement>(".tree-filter input");
    if (allSessions === null) throw new Error("Missing filter checkbox");
    allSessions.checked = false;
    allSessions.dispatchEvent(new Event("change", { bubbles: true }));
    await element.updateComplete;
    expect(rows(element).map((row) => row.dataset["sessionId"])).not.toContain("loose");
    expect(rows(element).map((row) => row.dataset["sessionId"])).not.toContain("old");
    const archived = folderRows(element).find((row) => row.dataset["folderId"] === "archived");
    archived?.click();
    await element.updateComplete;
    expect(rows(element).map((row) => row.dataset["sessionId"])).toContain("old");
  });

  it("opens session cleanup from the header", async () => {
    const onCleanup = vi.fn();
    const element = await mount({ onCleanup });
    const button = [...element.renderRoot.querySelectorAll<HTMLButtonElement>("button")].find((candidate) => candidate.textContent.trim() === "Clean up");
    if (button === undefined) throw new Error("Missing cleanup button");
    button.click();
    expect(onCleanup).toHaveBeenCalledOnce();
  });

  it("toggles pins through the row menu with the flat pin list", async () => {
    const onPin = vi.fn();
    const onUnpin = vi.fn();
    const element = await mount({ onPin, onUnpin });
    const unpinned = rows(element).find((candidate) => candidate.dataset["sessionId"] === "root");
    unpinned?.querySelector<HTMLElement>(".action-menu-toggle")?.click();
    await element.updateComplete;
    [...element.renderRoot.querySelectorAll<HTMLButtonElement>(".action-menu-panel button")].find((button) => button.textContent.trim() === "Pin session")?.click();
    expect(onPin).toHaveBeenCalledWith(expect.objectContaining({ id: "root" }));

    const pinned = rows(element).find((candidate) => candidate.dataset["sessionId"] === "pinned");
    pinned?.querySelector<HTMLElement>(".action-menu-toggle")?.click();
    await element.updateComplete;
    [...element.renderRoot.querySelectorAll<HTMLButtonElement>(".action-menu-panel button")].find((button) => button.textContent.trim() === "Unpin session")?.click();
    expect(onUnpin).toHaveBeenCalledWith(expect.objectContaining({ id: "pinned" }));
  });

  it("starts a new session inside a folder from the folder menu", async () => {
    const onStart = vi.fn();
    const element = await mount({ onStart, canStart: true });
    folderRows(element)[0]?.querySelector<HTMLElement>(".action-menu-toggle")?.click();
    await element.updateComplete;
    const button = [...element.renderRoot.querySelectorAll<HTMLButtonElement>(".action-menu-panel button")].find((candidate) => candidate.textContent.trim() === "New session inside");
    if (button === undefined) throw new Error("Missing new-session-inside action");
    button.click();
    expect(onStart).toHaveBeenCalledWith("f1");
  });

  it("reports the rename action for the selected row, leaving the name to the shell's dialog", async () => {
    const onRename = vi.fn();
    const element = await mount({ onRename });
    const row = rows(element).find((candidate) => candidate.dataset["sessionId"] === "root");
    if (row === undefined) throw new Error("Missing row");
    row.querySelector<HTMLElement>(".action-menu-toggle")?.click();
    await element.updateComplete;
    const rename = [...element.renderRoot.querySelectorAll<HTMLButtonElement>(".action-menu-panel button")].find((button) => button.textContent.trim() === "Rename…");
    if (rename === undefined) throw new Error("Missing rename action");
    rename.click();
    await element.updateComplete;
    expect(onRename).toHaveBeenCalledWith(expect.objectContaining({ id: "root" }));
    expect(element.renderRoot.querySelector(".action-menu-panel")).toBeNull();
  });

  it("does not scroll on a tree refresh when the selected session has not changed", async () => {
    const first = tree.sessions[0];
    const second = tree.sessions[2];
    if (first === undefined || second === undefined) throw new Error("Missing session fixtures");
    const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => undefined);
    const element = await mount({ selectedSession: first });
    await Promise.resolve();
    expect(scroll).toHaveBeenCalledOnce();
    scroll.mockClear();

    // A background refresh replaces the snapshot; the selection id is unchanged.
    element.tree = { ...tree };
    await element.updateComplete;
    await Promise.resolve();
    expect(scroll).not.toHaveBeenCalled();

    // A deliberate selection change still reveals the new row.
    element.selectedSession = second;
    await element.updateComplete;
    await Promise.resolve();
    expect(scroll).toHaveBeenCalledExactlyOnceWith({ block: "nearest" });
  });

  it("scrolls a newly created session into view once", async () => {
    const pendingTree: NavigationTreeSnapshot = {
      revision: 1,
      folders: [{ id: "f1", parentId: null, name: "Work" }],
      placements: { fresh: ["f1"] },
      sessionIds: [],
      sessions: [session("fresh", "2026-11-05T00:00:00Z", { persisted: false, clientPendingStart: true, projectId: "p1", workspaceId: "w1" })],
    };
    const pending = pendingTree.sessions[0];
    if (pending === undefined) throw new Error("Missing pending row");
    const scroll = vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => undefined);
    const element = await mount({ tree: pendingTree, selectedSession: pending });
    await element.updateComplete;
    await Promise.resolve();
    expect(scroll).toHaveBeenCalledExactlyOnceWith({ block: "nearest" });

    // Background refreshes of the same newly created row do not pull the list
    // back to it a second time.
    scroll.mockClear();
    element.tree = { ...pendingTree };
    await element.updateComplete;
    await Promise.resolve();
    expect(scroll).not.toHaveBeenCalled();
  });

  it("offers rename and folder placement on an unsaved new session, without destructive full-session actions", async () => {
    const transientTree: NavigationTreeSnapshot = {
      revision: 1,
      folders: [{ id: "f1", parentId: null, name: "Work" }],
      placements: { fresh: ["f1"] },
      sessionIds: [],
      sessions: [session("fresh", "2026-11-05T00:00:00Z", { name: "Fresh", persisted: false, projectId: "p1", workspaceId: "w1" })],
    };
    const element = await mount({ tree: transientTree, onRename: vi.fn() });
    const row = rows(element).find((candidate) => candidate.dataset["sessionId"] === "fresh");
    if (row === undefined) throw new Error("Missing transient row");
    row.querySelector<HTMLElement>(".action-menu-toggle")?.click();
    await element.updateComplete;
    const labels = [...element.renderRoot.querySelectorAll<HTMLButtonElement>(".action-menu-panel button")].map((button) => button.textContent.trim());
    expect(labels).toEqual(expect.arrayContaining(["Rename…", "Move to folder…", "Delete transient new session"]));
    expect(labels).not.toContain("Archive");
    expect(labels).not.toContain("Move to project…");
  });
});
