// @vitest-environment happy-dom

import { LitElement } from "lit";
import { afterEach, expect, it, vi } from "vitest";
import { initialAppState } from "../appState";
import type { Project, SessionInfo, Workspace } from "../api";
import { NavigationOrderController, type NavigationOrderPort, type NavigationOrderScope } from "../controllers/navigationOrderController";
import { PiWebApp } from "./PiWebApp";
import { RealtimeSocket } from "../sessionSocket";
import { AppNavigationPanel } from "./appShell/AppNavigationPanel";
import { sessionNavigationMessages } from "./SessionList";
import type { AppAction } from "../actions";
import { navigationTreeApi } from "../api/navigationTree";

class NavigationOrderApp extends PiWebApp {
  override connectedCallback(): void { LitElement.prototype.connectedCallback.call(this); }
}
customElements.define("navigation-order-test-app", NavigationOrderApp);

afterEach(() => {
  document.body.replaceChildren();
  localStorage.clear();
  sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("renders the saved project order and writes flat session pins through the tree", async () => {
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
  const app = new NavigationOrderApp();
  const secondProject = project("b");
  const projects = [project("a"), secondProject];
  const workspace: Workspace = { id: "ws", projectId: "a", label: "main", path: "/repo", isMain: true, effectiveConfig: {} };
  const root = session("root");
  const child = { ...session("child"), parentSessionPath: root.path };
  Reflect.set(app, "state", {
    ...initialAppState(), projects, selectedProject: projects[0], workspaces: [workspace], selectedWorkspace: workspace,
    sessions: [root, child], mainView: "navigation",
  });
  Reflect.set(app, "navigationTree", {
    revision: 1,
    folders: [],
    placements: {},
    sessionIds: [],
    sessions: [root, child].map((item) => ({ ...item, projectId: "a", workspaceId: "ws" })),
  });
  const load = vi.fn<NavigationOrderPort["load"]>((scope) => Promise.resolve({ ids: scope.kind === "projects" ? ["b", "a"] : [], revision: 0 }));
  const controller = new NavigationOrderController({ load, save: vi.fn() }, { onChange: () => { Reflect.set(app, "navigationOrderVersion", Number(Reflect.get(app, "navigationOrderVersion")) + 1); } });
  Reflect.set(app, "navigationOrder", controller);
  await controller.ensure({ kind: "projects", machineId: "local" });
  document.body.append(app);
  await app.updateComplete;
  const panel = app.shadowRoot?.querySelector("app-navigation-panel");
  if (!(panel instanceof AppNavigationPanel)) throw new Error("Missing navigation panel");
  await panel.updateComplete;
  expect(panel.projects.map((item) => item.id)).toEqual(["b", "a"]);

  const savePins = vi.spyOn(navigationTreeApi, "savePins").mockResolvedValue({ sessionIds: ["root"] });
  vi.spyOn(navigationTreeApi, "load").mockResolvedValue({
    revision: 2, folders: [], placements: {}, sessionIds: ["root"],
    sessions: [],
  });
  await panel.onPinSession?.(root);
  expect(savePins).toHaveBeenCalledWith(["root"], "local");
  await panel.onPinSession?.(child);
  expect(savePins).toHaveBeenCalledOnce();
});

it("uses one shortcut to pin and unpin the selected root without changing other pins", async () => {
  const app = new NavigationOrderApp();
  const workspace: Workspace = { id: "ws", projectId: "a", label: "main", path: "/repo", isMain: true, effectiveConfig: {} };
  const root = session("root");
  const child = { ...session("child"), parentSessionPath: root.path };
  const archived = { ...session("archived"), archived: true };
  const state = { ...initialAppState(), selectedWorkspace: workspace, sessions: [root, child, archived] };
  Reflect.set(app, "state", { ...state, selectedSession: root });
  Reflect.set(app, "shortcutConfig", { "app.session.toggle-pin": "mod+shift+p" });
  let tree = {
    revision: 1, folders: [], placements: {}, sessionIds: ["other-pin", "root"],
    sessions: [root, child, archived].filter((item) => item.archived !== true).map((item) => ({ ...item, projectId: "a", workspaceId: "ws" })),
  };
  const savePins = vi.spyOn(navigationTreeApi, "savePins").mockImplementation(async (ids) => {
    tree = { ...tree, revision: tree.revision + 1, sessionIds: [...ids] };
    return { sessionIds: [...ids] };
  });
  vi.spyOn(navigationTreeApi, "load").mockImplementation(async () => tree);
  const getActions: unknown = Reflect.get(app, "getActions");
  if (!isActionProvider(getActions)) throw new Error("Missing action provider");
  const pinAction = () => getActions.call(app).find(({ id }) => id === "app.session.toggle-pin");
  // The render-only fixture does not connect the app's window listener.
  const dispatch: unknown = Reflect.get(app, "onKeyDown");
  if (typeof dispatch !== "function") throw new Error("Missing keyboard dispatcher");
  const pressShortcut = () => {
    const event = new KeyboardEvent("keydown", { key: "P", ctrlKey: true, shiftKey: true, cancelable: true });
    Reflect.apply(dispatch, app, [event]);
    return event.defaultPrevented;
  };

  // Before the tree catalog loads, the action must not claim it will add a pin,
  // and the shortcut must not write an empty pin list over the saved one.
  expect(pinAction()?.title).toBe(sessionNavigationMessages.t("togglePin"));
  expect(pressShortcut()).toBe(true);
  await Promise.resolve();
  expect(savePins).not.toHaveBeenCalled();

  Reflect.set(app, "navigationTree", tree);
  const flush = async () => {
    for (let index = 0; index < 8; index += 1) await Promise.resolve();
  };
  expect(pinAction()?.title).toBe(sessionNavigationMessages.t("unpin"));
  expect(pressShortcut()).toBe(true);
  await flush();
  expect(savePins).toHaveBeenLastCalledWith(["other-pin"], "local");
  expect(pinAction()?.title).toBe(sessionNavigationMessages.t("pin"));

  expect(pressShortcut()).toBe(true);
  await flush();
  expect(savePins).toHaveBeenLastCalledWith(["other-pin", "root"], "local");
  expect(pinAction()?.title).toBe(sessionNavigationMessages.t("unpin"));

  expect(pressShortcut()).toBe(true);
  await flush();
  expect(savePins).toHaveBeenLastCalledWith(["other-pin"], "local");
  expect(savePins).toHaveBeenCalledTimes(3);

  for (const selectedSession of [child, archived, undefined]) {
    Reflect.set(app, "state", { ...state, selectedSession });
    expect(pressShortcut()).toBe(false);
  }
  expect(savePins).toHaveBeenCalledTimes(3);
});

it.each(["handleRealtimeEvent", "handleMachineActivityEvent"])("refreshes explicitly scoped pins through %s without using selected workspace", async (handler) => {
  const app = new NavigationOrderApp();
  const load = vi.fn<NavigationOrderPort["load"]>().mockResolvedValue({ ids: [], revision: 0 });
  const controller = new NavigationOrderController({ load, save: vi.fn() });
  Reflect.set(app, "navigationOrder", controller);
  const scope: NavigationOrderScope = { kind: "sessionPins", machineId: "remote", projectId: "background-project", workspaceId: "background-workspace" };
  await controller.ensure(scope);
  load.mockClear().mockResolvedValue({ ids: ["external-pin"], revision: 2 });
  const handle: unknown = Reflect.get(app, handler);
  if (typeof handle !== "function") throw new Error("Missing event handler");
  Reflect.apply(handle, app, ["remote", { type: "session-pins.changed", projectId: scope.projectId, workspaceId: scope.workspaceId, revision: 2 }]);
  // Join the same serialized queue to observe the event-triggered refresh.
  await controller.mutate(scope, (ids) => ids);
  expect(load).toHaveBeenCalledExactlyOnceWith(scope);
  expect(controller.ids(scope)).toEqual(["external-pin"]);
  expect(controller.ids({ ...scope, machineId: "local" })).toEqual([]);
});

it("reloads cached pins for the captured machine on socket opens without following selection", () => {
  const app = new NavigationOrderApp();
  const controller = new NavigationOrderController({ load: vi.fn(), save: vi.fn() });
  Reflect.set(app, "navigationOrder", controller);
  const refreshPins = vi.spyOn(controller, "refreshSessionPins").mockResolvedValue(undefined);
  for (const name of ["sessions", "workspaces", "sessionUnread", "serverNotices"]) {
    const target: unknown = Reflect.get(app, name);
    if (typeof target !== "object" || target === null) throw new Error("Missing controller");
    for (const method of ["refreshCurrentWorkspaceSessions", "refreshSelectedProjectTopology", "refresh"]) {
      if (Reflect.has(target, method)) Reflect.set(target, method, vi.fn().mockResolvedValue(undefined));
    }
  }
  const connect = vi.spyOn(RealtimeSocket.prototype, "connect").mockImplementation(() => undefined);
  const connectRealtime: unknown = Reflect.get(app, "connectRealtime");
  if (typeof connectRealtime !== "function") throw new Error("Missing realtime connection");
  Reflect.apply(connectRealtime, app, []);
  const onOpen = connect.mock.calls[0]?.[1];
  if (onOpen === undefined) throw new Error("Missing socket open handler");
  Reflect.set(app, "state", { ...initialAppState(), selectedMachine: { id: "remote", name: "Remote", kind: "remote", createdAt: "now", updatedAt: "now" } });
  onOpen();
  onOpen();
  expect(refreshPins.mock.calls).toEqual([["local"], ["local"]]);
});

function isActionProvider(value: unknown): value is (this: PiWebApp) => AppAction[] {
  return typeof value === "function";
}

function project(id: string): Project {
  return { id, name: id, path: `/repo/${id}`, createdAt: "2026-10-01T00:00:00Z" };
}
function session(id: string): SessionInfo {
  return { id, name: id, path: `/sessions/${id}.jsonl`, cwd: "/repo", created: "2026-10-01T00:00:00Z", modified: "2026-10-01T00:00:00Z", messageCount: 1, firstMessage: id };
}
