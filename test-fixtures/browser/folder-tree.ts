import { AppNavigationPanel } from "../../src/client/src/components/appShell/AppNavigationPanel";
import { pluginStyles } from "../../src/client/src/plugins/styles";
import type { NavigationTreeSession, NavigationTreeSnapshot } from "../../src/shared/navigationTree";
import type { Machine } from "../../src/client/src/api";
import type { WorkspaceLabelItem } from "../../src/client/src/plugins/types";
import { machineStatusSnapshot } from "../../src/client/src/machineStatus.testSupport";
import { CORE_STATUS_FLAGS } from "../../src/shared/machineStatus";

// Real component, deterministic local data; no app runtime or session daemon.
pluginStyles.registerRoot(document);
const style = document.createElement("style");
style.textContent = `
  :root { --pi-bg: #161616; --pi-surface: #252525; --pi-surface-hover: #303030; --pi-text: #eee; --pi-text-bright: #fff; --pi-border: #555; --pi-border-muted: #444; --pi-muted: #aaa; --pi-success: #8cbd9b; --pi-warning: #d1b571; --pi-accent: #aaf; --pi-selection-bg: #303044; --pi-danger: #f88; }
  body { margin: 0; background: var(--pi-bg); color: var(--pi-text); font-family: system-ui; }
  main { display: flex; flex-direction: column; inline-size: 340px; block-size: 690px; overflow: hidden; }
  app-navigation-panel { flex: 1 1 auto; min-height: 0; }
`;
document.head.append(style);

const main = document.createElement("main");
const panel = new AppNavigationPanel();
const machine: Machine = { id: "local", name: "Local fixture", kind: "local", status: "online", createdAt: "", updatedAt: "" };
const project = { id: "p1", name: "pi-web", path: "/data/home/src/pi-web", createdAt: "now" };
panel.machines = [machine];
panel.selectedMachine = machine;
panel.projects = [project];
panel.selectedProject = project;
panel.machineStatusSnapshots = { local: machineStatusSnapshot({
  projects: { [project.id]: { "core:terminal": true } },
  sessions: {
    s2: { [CORE_STATUS_FLAGS.working]: true },
    s3: { [CORE_STATUS_FLAGS.interventionRequired]: true },
  },
}) };
panel.workspaces = [
  { id: "w1", projectId: project.id, label: "house/v1.202611.1", path: "/data/home/src/pi-web", isMain: true, effectiveConfig: {} },
  { id: "w2", projectId: project.id, label: "topic", path: "/data/home/src/pi-web/topic", isMain: false, effectiveConfig: {} },
];
const firstWorkspace = panel.workspaces[0];
if (firstWorkspace === undefined) throw new Error("Missing workspace fixture");
panel.selectedWorkspace = firstWorkspace;
panel.workspaceLabelItems = (workspace): WorkspaceLabelItem[] => [{ type: "text", text: `branch: ${workspace.label}` }];
const sessions: NavigationTreeSession[] = Array.from({ length: 41 }, (_, index) => ({
  id: `s${String(index)}`,
  path: `/sessions/s${String(index)}.jsonl`,
  cwd: "/data/home/src/pi-web",
  created: "2026-11-01T00:00:00Z",
  modified: `2026-11-0${String((index % 9) + 1)}T00:00:00Z`,
  messageCount: 100 + index,
  firstMessage: `Session number ${String(index)}`,
  projectId: project.id,
  workspaceId: "w1",
}));
// A parent with two spawned children that have no folder placement of their
// own: the tree shows them under the parent, in the parent's folder.
sessions.push(
  { id: "parent", path: "/sessions/parent.jsonl", cwd: "/data/home/src/pi-web", created: "2026-11-01T00:00:00Z", modified: "2026-11-05T00:00:00Z", messageCount: 42, firstMessage: "Parent session", projectId: project.id, workspaceId: "w1" },
  { id: "child-a", path: "/sessions/child-a.jsonl", cwd: "/data/home/src/pi-web", created: "2026-11-02T00:00:00Z", modified: "2026-11-03T00:00:00Z", messageCount: 12, firstMessage: "Child A", parentSessionPath: "/sessions/parent.jsonl", projectId: project.id, workspaceId: "w1" },
  { id: "child-b", path: "/sessions/child-b.jsonl", cwd: "/data/home/src/pi-web", created: "2026-11-02T00:00:00Z", modified: "2026-11-04T00:00:00Z", messageCount: 18, firstMessage: "Child B", parentSessionPath: "/sessions/parent.jsonl", projectId: project.id, workspaceId: "w1" },
);
const tree: NavigationTreeSnapshot = {
  revision: 1,
  folders: [
    { id: "f1", parentId: null, name: "House patches" },
    { id: "f2", parentId: "f1", name: "test subfolder" },
  ],
  placements: { s0: ["f1"], s1: ["f1"], s2: ["f1"], s3: ["f2"], parent: ["f1"] },
  sessionIds: [],
  sessions,
};
panel.navigationTree = tree;
const selectedSession = sessions[0];
if (selectedSession === undefined) throw new Error("Missing session fixture");
panel.selectedSession = selectedSession;
panel.unreadSessionIds = new Set(["s1"]);
panel.collapsible = true;
panel.canStartSession = true;
panel.onSelectSession = (session) => { document.body.dataset["selected"] = session.id; };
main.append(panel);
document.body.append(main);
await panel.updateComplete;
document.body.dataset["ready"] = "true";
