// @vitest-environment happy-dom

import { LitElement } from "lit";
import { afterEach, expect, it, vi } from "vitest";
import { initialAppState, type AppState } from "../appState";
import type { SessionInfo, Workspace } from "../api";
import { PiWebApp } from "./PiWebApp";

class MessageAnchorApp extends PiWebApp {
  override connectedCallback(): void { LitElement.prototype.connectedCallback.call(this); }
}
customElements.define("message-anchor-test-app", MessageAnchorApp);

afterEach(() => {
  document.body.replaceChildren();
  window.history.replaceState({}, "", "/");
  vi.restoreAllMocks();
});

function session(id = "s1"): SessionInfo {
  return {
    id, path: `/s/${id}.jsonl`, cwd: "/repo", created: "2026-11-01T00:00:00.000Z",
    modified: "2026-11-01T00:00:00.000Z", messageCount: 300, firstMessage: "hi",
    projectId: "p", workspaceId: "w",
  } as SessionInfo;
}

function workspace(): Workspace {
  return { id: "w", projectId: "p", label: "main", path: "/repo", isMain: true, effectiveConfig: {} } as Workspace;
}

function entries(from: number, to: number): Array<{ entryId: string; parts: unknown[] }> {
  return Array.from({ length: to - from }, (_, index) => ({ entryId: `e${String(from + index)}`, parts: [] }));
}

function mount(url: string, state: Partial<AppState>): MessageAnchorApp {
  window.history.replaceState({}, "", url);
  const app = new MessageAnchorApp();
  Reflect.set(app, "state", { ...initialAppState(), ...state } as AppState);
  document.body.append(app);
  return app;
}

it("keeps the routed anchor when the controller navigates to the session it names", async () => {
  const app = mount("/?project=p&workspace=w&session=s1&message=e10&view=chat", {
    selectedProject: { id: "p", name: "P", path: "/repo", createdAt: "", updatedAt: "" },
    selectedWorkspace: workspace(), selectedSession: session(), mainView: "chat",
  } as Partial<AppState>);
  Reflect.set(app, "navigationTreeInput", () => ({
    revision: 0, folders: [], placements: {}, sessionIds: [],
    sessions: [{ ...session("s1"), projectId: "p", workspaceId: "w" }],
  }));
  Reflect.set(app, "restoreCommittedNavigation", async () => true);
  Reflect.set(app, "replaceNavigationUrl", () => undefined);
  await app.updateComplete;

  await Reflect.apply(Reflect.get(app, "navigateToSessionFromController") as (value: unknown) => Promise<boolean>, app, [session()]);

  const url = new URL(window.location.href);
  expect([url.searchParams.get("session"), url.searchParams.get("message")]).toEqual(["s1", "e10"]);
});

it("pages back to a routed entry and reveals it", async () => {
  const all = entries(0, 300);
  const app = mount("/?project=p&workspace=w&session=s1&message=e10&view=chat", {
    selectedSession: session(), messages: all.slice(200) as never, messagePageStart: 200,
    messagePageEnd: 300, messagePageTotal: 300, mainView: "chat",
  } as Partial<AppState>);
  Reflect.set(app, "readyChatIdentity", JSON.stringify(["local", "s1", "/repo"]));
  Reflect.set(app, "isChatVisible", () => true);
  const reveal = vi.fn(() => true);
  Object.defineProperty(app, "chatView", { value: { revealMessageEntry: reveal, restoreScrollPosition: () => undefined }, configurable: true });
  const controller = Reflect.get(app, "sessions") as { loadEarlierMessages: () => Promise<void> };
  const loadEarlier = vi.spyOn(controller, "loadEarlierMessages").mockImplementation(async () => {
    const state = Reflect.get(app, "state") as AppState;
    const start = Math.max(0, state.messagePageStart - 100);
    Reflect.set(app, "state", { ...state, messages: all.slice(start) as never, messagePageStart: start, messagePageEnd: 300 } as AppState);
  });
  await app.updateComplete;

  Reflect.apply(Reflect.get(app, "syncRoutedMessageAnchor") as () => void, app, []);
  await vi.waitFor(() => { expect(reveal).toHaveBeenCalledWith("e10"); });
  expect(loadEarlier).toHaveBeenCalledTimes(2);
});

it("retries the reveal after the reader loads an older page by hand", async () => {
  const all = entries(0, 300);
  const app = mount("/?project=p&workspace=w&session=s1&message=e10&view=chat", {
    selectedSession: session(), messages: all.slice(200) as never, messagePageStart: 200,
    messagePageEnd: 300, messagePageTotal: 300, mainView: "chat", isLoadingEarlierMessages: true,
  } as Partial<AppState>);
  Reflect.set(app, "readyChatIdentity", JSON.stringify(["local", "s1", "/repo"]));
  Reflect.set(app, "isChatVisible", () => true);
  const reveal = vi.fn(() => true);
  Object.defineProperty(app, "chatView", { value: { revealMessageEntry: reveal, restoreScrollPosition: () => undefined }, configurable: true });
  await app.updateComplete;

  Reflect.apply(Reflect.get(app, "syncRoutedMessageAnchor") as () => void, app, []);
  await new Promise((resolve) => setTimeout(resolve, 10));
  expect(reveal).not.toHaveBeenCalled();

  // The reader's own pagination lands the entry; the next render notices it.
  const state = Reflect.get(app, "state") as AppState;
  Reflect.set(app, "state", { ...state, messages: all.slice(0) as never, messagePageStart: 0, isLoadingEarlierMessages: false } as AppState);
  await app.updateComplete;
  Reflect.apply(Reflect.get(app, "syncRoutedMessageAnchor") as () => void, app, []);
  expect(reveal).toHaveBeenCalledWith("e10");
});
