// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { trustApi, type Workspace } from "../api";
import { machineStatusSnapshot } from "../machineStatus.testSupport";
import { installPopoverFake } from "./anchoredPopup.testSupport";
import { WorkspaceSelector } from "./WorkspaceSelector";
import type { SelectorControl } from "./SelectorControl";

installPopoverFake();

const root: Workspace = { id: "root", projectId: "project", path: "/repo", label: "Root", isMain: true, effectiveConfig: {} };
const feature: Workspace = {
  ...root, id: "feature", path: "/repo/.worktrees/feature", label: "feature", isMain: false,
  removal: { precondition: "token", actionLabel: "Remove workspace", confirmation: "Remove it?" },
};

beforeEach(() => {
  vi.spyOn(trustApi, "workspaceTrust").mockResolvedValue({ path: root.path, decision: false, trusted: false });
  vi.spyOn(trustApi, "setWorkspaceTrust").mockImplementation((_projectId, _workspaceId, trusted) => Promise.resolve({ path: root.path, decision: trusted, trusted }));
});

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

async function mount(overrides: Partial<WorkspaceSelector> = {}): Promise<WorkspaceSelector> {
  const selector = Object.assign(new WorkspaceSelector(), { workspaces: [root, feature], selected: root }, overrides);
  document.body.append(selector);
  await selector.updateComplete;
  return selector;
}

async function controlOf(selector: WorkspaceSelector): Promise<SelectorControl> {
  const control = selector.renderRoot.querySelector<SelectorControl>("selector-control");
  if (control === null) throw new Error("Missing selector control");
  await control.updateComplete;
  return control;
}

function toggle(selector: WorkspaceSelector): HTMLButtonElement {
  const button = selector.renderRoot.querySelector<HTMLButtonElement>(".action-menu-toggle");
  if (button === null) throw new Error("Missing workspace action menu");
  return button;
}

function menu(selector: WorkspaceSelector): HTMLElement {
  const panel = selector.renderRoot.querySelector<HTMLElement>(".action-menu-panel");
  if (panel === null) throw new Error("Menu did not open");
  return panel;
}

function item(selector: WorkspaceSelector, text: string): HTMLButtonElement {
  const found = [...menu(selector).querySelectorAll<HTMLButtonElement>("button")].find((button) => button.textContent?.trim() === text);
  if (found === undefined) throw new Error(`Missing menu item ${text}`);
  return found;
}

describe("workspace selector actions", () => {
  it("offers trust, removal and a copy action for the selected workspace", async () => {
    const selector = await mount({ selected: feature, onMove: vi.fn(), onDelete: vi.fn() });
    toggle(selector).click();
    await selector.updateComplete;
    expect([...menu(selector).querySelectorAll("button")].map((button) => button.textContent?.trim())).toEqual([
      "Move up", "Move down", "Remove workspace", "Copy workspace ID",
    ]);
    const trust = menu(selector).querySelector('input[type="checkbox"]');
    expect(trust?.closest("label")?.textContent).toContain("Trusted");
  });

  it("shows a terminal indicator on workspaces in the dropdown", async () => {
    const selector = await mount({ statusSnapshot: machineStatusSnapshot({ workspaces: { [feature.id]: { "core:terminal": true } } }) });
    const control = await controlOf(selector);
    expect(control.shadowRoot?.querySelector(".selector-trigger .activity-indicator")).toBeNull();
    control.shadowRoot?.querySelector<HTMLButtonElement>(".selector-trigger")?.click();
    await control.updateComplete;
    const rendered = [...(control.shadowRoot?.querySelectorAll<HTMLElement>("[role=option]") ?? [])];
    expect(rendered[0]?.querySelector(".activity-indicator")).toBeNull();
    expect(rendered[1]?.querySelector(".activity-indicator.terminal")?.getAttribute("aria-label")).toBe("Workspace terminal active");
  });

  it("shows no actions without a selected workspace", async () => {
    const selector = new WorkspaceSelector();
    selector.workspaces = [root, feature];
    document.body.append(selector);
    await selector.updateComplete;
    expect(selector.renderRoot.querySelector(".action-menu-toggle")).toBeNull();
  });

  it("reads and writes trust for the selected workspace on its machine", async () => {
    const selector = await mount({ machineId: "remote-a" });
    toggle(selector).click();
    await selector.updateComplete;
    const input = menu(selector).querySelector<HTMLInputElement>('input[type="checkbox"]');
    if (input === null) throw new Error("Missing trust checkbox");
    await vi.waitFor(() => { expect(input.disabled).toBe(false); });
    input.click();
    await vi.waitFor(() => { expect(trustApi.setWorkspaceTrust).toHaveBeenCalledWith(root.projectId, root.id, true, "remote-a"); });
    expect(trustApi.workspaceTrust).toHaveBeenCalledExactlyOnceWith(root.projectId, root.id, "remote-a");
  });

  it("asks for removal of the selected workspace and closes the menu first", async () => {
    const onDelete = vi.fn();
    const selector = await mount({ selected: feature, onDelete });
    toggle(selector).click();
    await selector.updateComplete;
    item(selector, "Remove workspace").click();
    await selector.updateComplete;
    expect(onDelete).toHaveBeenCalledExactlyOnceWith(feature);
    expect(selector.renderRoot.querySelector(".action-menu-panel")).toBeNull();
  });

  it("disables removal while that workspace is being removed", async () => {
    const selector = await mount({ selected: feature, workspaceRemovalStatuses: new Map([[feature.id, "removing"]]) });
    toggle(selector).click();
    await selector.updateComplete;
    const remove = item(selector, "Removing…");
    expect(remove.disabled).toBe(true);
  });

  it("offers the removal output once that workspace has a run", async () => {
    const onViewRemovalOutput = vi.fn();
    const selector = await mount({ selected: feature, workspaceRemovalStatuses: new Map([[feature.id, "failed"]]), onViewRemovalOutput });
    toggle(selector).click();
    await selector.updateComplete;
    item(selector, "View output").click();
    await selector.updateComplete;
    expect(onViewRemovalOutput).toHaveBeenCalledExactlyOnceWith(feature);
  });

  it("offers the create action in the menu and closes the menu first", async () => {
    const run = vi.fn();
    const selector = await mount({ selected: feature, createAction: { title: "New workspace", run } });
    toggle(selector).click();
    await selector.updateComplete;
    item(selector, "New workspace").click();
    await selector.updateComplete;
    expect(run).toHaveBeenCalledOnce();
    expect(selector.renderRoot.querySelector(".action-menu-panel")).toBeNull();
  });

  it("closes the menu when the selection changes, so the actions cannot retarget", async () => {
    const selector = await mount();
    toggle(selector).click();
    await selector.updateComplete;
    selector.selected = feature;
    await selector.updateComplete;
    expect(selector.renderRoot.querySelector(".action-menu-panel")).toBeNull();
  });
});
