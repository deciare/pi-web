// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from "vitest";
import { installPopoverFake } from "../anchoredPopup.testSupport";
installPopoverFake();
import type { Machine, Project, SessionInfo, Workspace } from "../../api";
import type { NavigationTreeSnapshot } from "../../../../shared/navigationTree";
import type { MachineStatusSnapshot } from "../../../../shared/machineStatus";
import { machineStatusSnapshot } from "../../machineStatus.testSupport";
import { MachineList } from "../MachineList";
import { MachineSwitcher } from "../MachineSwitcher";
import { ProjectSelector } from "../ProjectSelector";
import { WorkspaceSelector } from "../WorkspaceSelector";
import { SessionFolderTree } from "../SessionFolderTree";
import type { SelectorControl } from "../SelectorControl";
import { AppNavigationPanel, shouldShowMachinesSection } from "./AppNavigationPanel";

afterEach(() => {
  document.body.replaceChildren();
  localStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("shouldShowMachinesSection", () => {
  it("hides machine navigation when there is no machine choice", () => {
    expect(shouldShowMachinesSection([])).toBe(false);
    expect(shouldShowMachinesSection([machine("local")])).toBe(false);
  });

  it("shows machine navigation when there are multiple machines", () => {
    expect(shouldShowMachinesSection([machine("local"), machine("remote-a")])).toBe(true);
  });
});

describe("selector navigation", () => {
  it.each([false, true])("skips the hidden workspace selector in both keyboard directions (compact=%s)", async (compact) => {
    const panel = await mountPanel({}, machine("local"));
    panel.compact = compact;
    panel.workspaceSelectionVisible = false;
    panel.onFocusNavigationTarget = vi.fn();
    await panel.updateComplete;
    const projectSelector = section(panel, "project-selector", ProjectSelector);
    const tree = section(panel, "session-folder-tree", SessionFolderTree);
    await Promise.all([projectSelector.updateComplete, tree.updateComplete]);
    expect(panel.shadowRoot?.querySelector("workspace-selector")).toBeNull();
    expect(await panel.focusSection("workspaces")).toBe(false);
    const projectControl = projectSelector.shadowRoot?.querySelector("selector-control")?.shadowRoot?.querySelector("button");
    if (!(projectControl instanceof HTMLButtonElement)) throw new Error("Missing project selector");
    projectControl.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
    expect(panel.onFocusNavigationTarget).toHaveBeenLastCalledWith("sessions");
  });

  it("forwards project and workspace choices, and hides the workspace selector without a project", async () => {
    const panel = await mountPanel({}, machine("local"));
    const selectProject = vi.fn();
    const selectWorkspace = vi.fn();
    panel.onSelectProject = selectProject;
    panel.onSelectWorkspace = selectWorkspace;
    await panel.updateComplete;
    const projectSelector = section(panel, "project-selector", ProjectSelector);
    await projectSelector.updateComplete;
    const projectControl = projectSelector.shadowRoot?.querySelector<SelectorControl>("selector-control");
    const projectTrigger = projectControl?.shadowRoot?.querySelector<HTMLButtonElement>(".selector-trigger");
    if (projectControl === null || projectControl === undefined || projectTrigger === null || projectTrigger === undefined) throw new Error("Missing project selector");
    projectTrigger.click();
    await projectControl.updateComplete;
    projectControl.shadowRoot?.querySelector<HTMLElement>('[data-option-id="project-1"]')?.click();
    expect(selectProject).toHaveBeenCalledWith(panel.projects[0]);

    panel.selectedProject = panel.projects[0] as Project;
    await panel.updateComplete;
    const workspaceSelector = section(panel, "workspace-selector", WorkspaceSelector);
    await workspaceSelector.updateComplete;
    const workspaceControl = workspaceSelector.shadowRoot?.querySelector<SelectorControl>("selector-control");
    const workspaceTrigger = workspaceControl?.shadowRoot?.querySelector<HTMLButtonElement>(".selector-trigger");
    if (workspaceControl === null || workspaceControl === undefined || workspaceTrigger === null || workspaceTrigger === undefined) throw new Error("Missing workspace selector");
    workspaceTrigger.click();
    await workspaceControl.updateComplete;
    workspaceControl.shadowRoot?.querySelector<HTMLElement>('[data-option-id="ws-1"]')?.click();
    expect(selectWorkspace).toHaveBeenCalledWith(panel.workspaces[0]);

    panel.selectedProject = undefined as unknown as Project;
    await panel.updateComplete;
    expect(panel.shadowRoot?.querySelector("workspace-selector")).toBeNull();
  });

  it("uses plugin workspace label items as the subcaption instead of the path", async () => {
    const panel = await mountPanel({}, machine("local"));
    panel.selectedWorkspace = panel.workspaces[0] as Workspace;
    panel.workspaceLabelItems = () => [{ type: "text", text: "branch: main" }];
    await panel.updateComplete;
    const workspaceSelector = section(panel, "workspace-selector", WorkspaceSelector);
    const control = workspaceSelector.shadowRoot?.querySelector<SelectorControl>("selector-control");
    await control?.updateComplete;
    const trigger = control?.shadowRoot?.querySelector(".selector-trigger");
    expect(trigger?.textContent).toContain("branch: main");
    expect(trigger?.textContent).not.toContain("/repo/ws-1");
  });
});

describe("header identity", () => {
  it("leaves header identity to the machine switcher without a separate brand title", async () => {
    const panel = await mountHeaderPanel([machine("local")]);
    expect(panel.shadowRoot?.querySelector("header")?.textContent).not.toContain("PI WEB");
    expect(panel.shadowRoot?.querySelector("machine-switcher")).toBeInstanceOf(MachineSwitcher);
  });

  it("opens Actions from a named button with a decorative icon and responsive label", async () => {
    const panel = await mountHeaderPanel([machine("local")]);
    panel.onShowActions = vi.fn();
    await panel.updateComplete;
    const button = panel.shadowRoot?.querySelector<HTMLButtonElement>('button[aria-label="Show Actions"]');
    if (!button) throw new Error("Missing Actions button");
    expect(button.title).toBe("Show Actions");
    expect(button.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(button.querySelector(".actions-label")?.textContent).toBe("Actions");
    button.click();
    expect(panel.onShowActions).toHaveBeenCalledOnce();
  });
});

describe("machine status wiring", () => {
  it("gives machine sections every snapshot, the selectors the selected machine's tree, and the tree its session flags", async () => {
    const local = machineStatusSnapshot({ machine: { "core:working": true }, sessions: { "child-1": { "core:working": true } } });
    const remote = machineStatusSnapshot({ machine: { "core:unread": true } });
    const panel = await mountPanel({ local, "remote-a": remote }, machine("local"));
    expect(section(panel, "machine-switcher", MachineSwitcher).statusSnapshots).toEqual({ local, "remote-a": remote });
    expect(section(panel, "machine-list", MachineList).statusSnapshots).toEqual({ local, "remote-a": remote });
    expect(section(panel, "project-selector", ProjectSelector).statusSnapshot).toBe(local);
    expect(section(panel, "workspace-selector", WorkspaceSelector).statusSnapshot).toBe(local);
    expect(section(panel, "session-folder-tree", SessionFolderTree).sessionFlags).toBe(local.sessions);
    panel.selectedMachine = machine("remote-a");
    await panel.updateComplete;
    expect(section(panel, "project-selector", ProjectSelector).statusSnapshot).toBe(remote);
    expect(section(panel, "workspace-selector", WorkspaceSelector).statusSnapshot).toBe(remote);
    expect(section(panel, "session-folder-tree", SessionFolderTree).sessionFlags).toBe(remote.sessions);
  });

  it("leaves the tree and selectors without a snapshot when the selected machine has none", async () => {
    const panel = await mountPanel({ "remote-a": machineStatusSnapshot() }, machine("local"));
    expect(section(panel, "project-selector", ProjectSelector).statusSnapshot).toBeUndefined();
    expect(section(panel, "workspace-selector", WorkspaceSelector).statusSnapshot).toBeUndefined();
    expect(section(panel, "session-folder-tree", SessionFolderTree).sessionFlags).toBeUndefined();
  });
});

describe("folder tree integration", () => {
  it("passes the tree, selection and structural writers through to the tree", async () => {
    const panel = await mountPanel({}, machine("local"));
    const tree = navigationTree();
    const selectedSession = session("root");
    panel.navigationTree = tree;
    panel.selectedSession = selectedSession;
    const onWriteFolders = vi.fn().mockResolvedValue(undefined);
    const onSetPlacement = vi.fn().mockResolvedValue(undefined);
    const onSetPins = vi.fn().mockResolvedValue(undefined);
    panel.onWriteFolders = onWriteFolders;
    panel.onSetPlacement = onSetPlacement;
    panel.onSetPins = onSetPins;
    await panel.updateComplete;
    const element = section(panel, "session-folder-tree", SessionFolderTree);
    await element.updateComplete;
    expect(element.tree).toBe(tree);
    expect(element.selectedSession).toBe(selectedSession);
    await element.onWriteFolders?.([{ type: "create", name: "New", parentId: null }]);
    await element.onSetPlacement?.("root", ["f1"]);
    await element.onSetPins?.(["root"]);
    expect(onWriteFolders).toHaveBeenCalledOnce();
    expect(onSetPlacement).toHaveBeenCalledWith("root", ["f1"]);
    expect(onSetPins).toHaveBeenCalledWith(["root"]);
  });

  it("passes the folder a session is started in, so the row lands there", async () => {
    const panel = await mountPanel({}, machine("local"));
    const onStartSession = vi.fn();
    panel.navigationTree = navigationTree();
    panel.canStartSession = true;
    panel.onStartSession = onStartSession;
    await panel.updateComplete;
    const element = section(panel, "session-folder-tree", SessionFolderTree);
    await element.updateComplete;
    const folder = element.shadowRoot?.querySelector(".folder-row");
    const toggle = folder?.querySelector<HTMLButtonElement>(".action-menu-toggle");
    if (toggle === null || toggle === undefined) throw new Error("Missing folder menu");
    toggle.click();
    await element.updateComplete;
    const item = [...(element.shadowRoot?.querySelectorAll<HTMLButtonElement>(".action-menu-panel button") ?? [])]
      .find((button) => button.textContent?.trim() === "New session inside");
    if (item === undefined) throw new Error("Missing new-session-inside action");
    item.click();
    expect(onStartSession).toHaveBeenCalledWith("f1");
  });

  it("forwards session callbacks through a stable indirection", async () => {
    const panel = await mountPanel({}, machine("local"));
    const element = section(panel, "session-folder-tree", SessionFolderTree);
    const markUnread = vi.fn();
    const oldMarkUnread = vi.fn();
    panel.onMarkSessionUnread = oldMarkUnread;
    await panel.updateComplete;
    panel.onMarkSessionUnread = markUnread;
    await panel.updateComplete;
    await element.onMarkUnread?.(session("root"));
    expect(markUnread).toHaveBeenCalledWith(session("root"));
    expect(oldMarkUnread).not.toHaveBeenCalled();

    // A session click must still reach the shell when the callback is supplied
    // after the panel was constructed (the live app's ordering).
    const selectSession = vi.fn();
    panel.onSelectSession = selectSession;
    await panel.updateComplete;
    expect(element.onSelect).toBeTypeOf("function");
    await element.onSelect?.({ ...session("root"), projectId: "project-1", workspaceId: "ws-1" });
    expect(selectSession).toHaveBeenCalledWith(expect.objectContaining({ id: "root" }));
  });
});

function session(id: string): SessionInfo {
  return {
    id, path: `/sessions/${id}.jsonl`, cwd: "/workspace",
    created: "2026-06-09T00:00:00.000Z", modified: "2026-06-09T00:00:00.000Z",
    messageCount: 1, firstMessage: id,
  };
}

function navigationTree(): NavigationTreeSnapshot {
  return {
    revision: 1,
    folders: [{ id: "f1", parentId: null, name: "Group" }],
    placements: { root: ["f1"] },
    sessionIds: ["root"],
    sessions: [{ ...session("root"), projectId: "project-1", workspaceId: "ws-1" }],
  };
}

async function mountPanel(machineStatusSnapshots: Record<string, MachineStatusSnapshot>, selectedMachine: Machine | undefined, compact = true): Promise<AppNavigationPanel> {
  const panel = new AppNavigationPanel();
  panel.compact = compact;
  panel.machines = [machine("local"), machine("remote-a")];
  if (selectedMachine !== undefined) panel.selectedMachine = selectedMachine;
  panel.projects = [project("project-1")];
  panel.selectedProject = project("project-1");
  panel.workspaces = [workspace("ws-1", "project-1")];
  panel.machineStatusSnapshots = machineStatusSnapshots;
  document.body.append(panel);
  await panel.updateComplete;
  return panel;
}

function section<T>(panel: AppNavigationPanel, selector: string, type: abstract new (...args: never) => T): T {
  const element = panel.shadowRoot?.querySelector(selector);
  if (!(element instanceof type)) throw new Error(`Expected a ${selector} section`);
  return element;
}

async function mountHeaderPanel(machines: Machine[]): Promise<AppNavigationPanel> {
  const panel = new AppNavigationPanel();
  panel.machines = machines;
  document.body.append(panel);
  await panel.updateComplete;
  return panel;
}

function machine(id: string): Machine {
  return {
    id,
    name: id,
    kind: id === "local" ? "local" : "remote",
    createdAt: "2026-06-04T00:00:00.000Z",
    updatedAt: "2026-06-04T00:00:00.000Z",
  };
}

function project(id: string): Project {
  return { id, name: id, path: `/repo/${id}`, createdAt: "2026-06-04T00:00:00.000Z" };
}

function workspace(id: string, projectId: string): Workspace {
  return { id, projectId, path: `/repo/${id}`, label: id, isMain: true, effectiveConfig: {} };
}
