// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { trustApi, workspacesApi, type Project, type Workspace } from "../api";
import { machineStatusSnapshot } from "../machineStatus.testSupport";
import { installPopoverFake } from "./anchoredPopup.testSupport";
import { ProjectSelector } from "./ProjectSelector";
import type { SelectorControl } from "./SelectorControl";

installPopoverFake();

const project: Project = { id: "project", name: "Plain folder", path: "/repo", createdAt: "" };
const other: Project = { id: "other", name: "Other", path: "/other", createdAt: "" };
const root: Workspace = { id: "root", projectId: project.id, path: project.path, label: "Root", isMain: true, effectiveConfig: {} };

beforeEach(() => {
  vi.spyOn(workspacesApi, "workspaces").mockResolvedValue([root]);
  vi.spyOn(trustApi, "workspaceTrust").mockResolvedValue({ path: root.path, decision: false, trusted: false });
  vi.spyOn(trustApi, "setWorkspaceTrust").mockImplementation((_projectId, _workspaceId, trusted) => Promise.resolve({ path: root.path, decision: trusted, trusted }));
});

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

async function mount(overrides: Partial<ProjectSelector> = {}): Promise<ProjectSelector> {
  const selector = Object.assign(new ProjectSelector(), { projects: [project, other], selected: project }, overrides);
  document.body.append(selector);
  await selector.updateComplete;
  return selector;
}

async function controlOf(selector: ProjectSelector): Promise<SelectorControl> {
  const control = selector.renderRoot.querySelector<SelectorControl>("selector-control");
  if (control === null) throw new Error("Missing selector control");
  await control.updateComplete;
  return control;
}

function toggle(selector: ProjectSelector): HTMLButtonElement {
  const button = selector.renderRoot.querySelector<HTMLButtonElement>(".action-menu-toggle");
  if (button === null) throw new Error("Missing project action menu");
  return button;
}

function menu(selector: ProjectSelector): HTMLElement {
  const panel = selector.renderRoot.querySelector<HTMLElement>(".action-menu-panel");
  if (panel === null) throw new Error("Menu did not open");
  return panel;
}

function item(selector: ProjectSelector, text: string): HTMLButtonElement {
  const found = [...menu(selector).querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === text);
  if (found === undefined) throw new Error(`Missing menu item ${text}`);
  return found;
}

describe("project selector actions", () => {
  it("offers the row actions behind a ⋯ beside the control", async () => {
    const selector = await mount({ onMove: vi.fn() });
    expect(toggle(selector).getAttribute("aria-expanded")).toBe("false");
    toggle(selector).click();
    await selector.updateComplete;
    expect(toggle(selector).getAttribute("aria-expanded")).toBe("true");
    expect([...menu(selector).querySelectorAll("button")].map((button) => button.textContent?.trim())).toEqual([
      "Move up", "Move down", "Close", "Copy project ID",
    ]);
    const trust = menu(selector).querySelector('input[type="checkbox"]');
    expect(trust?.closest("label")?.textContent).toContain("Trust root folder");
  });

  it("shows no actions without a selected project", async () => {
    const selector = new ProjectSelector();
    selector.projects = [project, other];
    document.body.append(selector);
    await selector.updateComplete;
    expect(selector.renderRoot.querySelector(".action-menu-toggle")).toBeNull();
  });

  it("moves the selected project and disables the edge it cannot move past", async () => {
    const onMove = vi.fn();
    const selector = await mount({ onMove });
    toggle(selector).click();
    await selector.updateComplete;
    expect(item(selector, "Move up").disabled).toBe(true);
    item(selector, "Move down").click();
    expect(onMove).toHaveBeenCalledExactlyOnceWith(project, 1);

    selector.selected = other;
    await selector.updateComplete;
    toggle(selector).click();
    await selector.updateComplete;
    expect(item(selector, "Move down").disabled).toBe(true);
    item(selector, "Move up").click();
    expect(onMove).toHaveBeenLastCalledWith(other, -1);
  });

  it("closes only after the confirmation, and retargets nothing else", async () => {
    const onClose = vi.fn();
    const confirm = vi.fn(() => true);
    vi.stubGlobal("confirm", confirm);
    const selector = await mount({ onClose });
    toggle(selector).click();
    await selector.updateComplete;
    item(selector, "Close").click();
    await selector.updateComplete;
    expect(confirm).toHaveBeenCalledOnce();
    expect(onClose).toHaveBeenCalledExactlyOnceWith(project);
    expect(selector.renderRoot.querySelector(".action-menu-panel")).toBeNull();
  });

  it("trusts only the project's root folder, on the machine the projects belong to", async () => {
    vi.mocked(workspacesApi.workspaces).mockResolvedValue([{ ...root, id: "other-worktree", path: "/worktrees/other" }, root]);
    const selector = await mount({ machineId: "remote-a" });
    toggle(selector).click();
    await selector.updateComplete;
    const input = menu(selector).querySelector<HTMLInputElement>('input[type="checkbox"]');
    if (input === null) throw new Error("Missing trust checkbox");
    await vi.waitFor(() => { expect(input.disabled).toBe(false); });
    input.click();
    await vi.waitFor(() => { expect(trustApi.setWorkspaceTrust).toHaveBeenCalledWith(project.id, root.id, true, "remote-a"); });
    expect(trustApi.workspaceTrust).toHaveBeenCalledExactlyOnceWith(project.id, root.id, "remote-a");
  });

  it("shows terminal and unread indicators on projects in the closed value and the dropdown", async () => {
    const statusSnapshot = machineStatusSnapshot({
      projects: {
        [project.id]: { "core:terminal": true, "core:unread": true },
        [other.id]: { "core:unread": true },
      },
    });
    const selector = await mount({ statusSnapshot });
    const control = await controlOf(selector);
    const closed = control.shadowRoot?.querySelector(".selector-trigger .unread-ring .activity-indicator.terminal");
    expect(closed?.parentElement?.getAttribute("aria-label")).toBe("Unread sessions in this project · Project terminal active");
    control.shadowRoot?.querySelector<HTMLButtonElement>(".selector-trigger")?.click();
    await control.updateComplete;
    const rendered = [...(control.shadowRoot?.querySelectorAll<HTMLElement>("[role=option]") ?? [])];
    expect(rendered[0]?.querySelector(".unread-ring .activity-indicator.terminal")).not.toBeNull();
    expect(rendered[1]?.querySelector(".activity-indicator.unread")?.getAttribute("aria-label")).toBe("Unread sessions in this project");
  });

  it("shows no indicator for projects with no status flags", async () => {
    const selector = await mount({ statusSnapshot: machineStatusSnapshot({ projects: { [project.id]: {} } }) });
    const control = await controlOf(selector);
    expect(control.shadowRoot?.querySelector(".selector-indicator")).toBeNull();
  });

  it("closes the menu when the selection changes", async () => {
    const selector = await mount();
    toggle(selector).click();
    await selector.updateComplete;
    selector.selected = other;
    await selector.updateComplete;
    expect(selector.renderRoot.querySelector(".action-menu-panel")).toBeNull();
  });
});
