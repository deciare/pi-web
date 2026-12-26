// @vitest-environment happy-dom

import { afterEach, describe, expect, it } from "vitest";
import type { Project } from "../api";
import type { MoveSessionTarget } from "../moveSessionTargets";
import { MoveSessionDialog } from "./MoveSessionDialog";

const src: Project = { id: "p-src", name: "src", path: "/data/home/src", createdAt: "now" };
const airi: Project = { id: "p-airi", name: "airi", path: "/data/home/airi", createdAt: "now" };

const targets: MoveSessionTarget[] = [
  { project: src, cwd: "/data/home/src", workspaceId: "w-src", current: true },
  { project: src, cwd: "/data/home/src/topic", workspaceId: "w-topic", workspaceLabel: "topic", current: false },
  { project: airi, cwd: "/data/home/airi", workspaceId: "w-airi", current: false },
];

afterEach(() => {
  document.body.replaceChildren();
});

function mount(dialog: MoveSessionDialog): MoveSessionDialog {
  document.body.append(dialog);
  return dialog;
}

function rows(dialog: MoveSessionDialog): HTMLButtonElement[] {
  return [...dialog.renderRoot.querySelectorAll<HTMLButtonElement>(".ui-selection-option")];
}

function offered(dialog: MoveSessionDialog): HTMLButtonElement[] {
  return [...dialog.renderRoot.querySelectorAll<HTMLButtonElement>("button[data-move-target]")];
}

describe("move session dialog", () => {
  it("lists each project's own workspace and nests its other workspaces beneath", async () => {
    const chosen: MoveSessionTarget[] = [];
    const dialog = mount(Object.assign(new MoveSessionDialog(), { targets, onChoose: (target: MoveSessionTarget) => chosen.push(target) }));
    await dialog.updateComplete;

    expect(rows(dialog).map((row) => row.querySelector("bdi")?.textContent)).toEqual(["src", "src · topic", "airi"]);
    expect(rows(dialog).map((row) => row.classList.contains("workspace"))).toEqual([false, true, false]);

    rows(dialog)[1]?.click();
    expect(chosen.map((target) => target.cwd)).toEqual(["/data/home/src/topic"]);
  });

  it("shows the session's current location but does not offer it", async () => {
    const chosen: MoveSessionTarget[] = [];
    const dialog = mount(Object.assign(new MoveSessionDialog(), { targets, onChoose: (target: MoveSessionTarget) => chosen.push(target) }));
    await dialog.updateComplete;

    expect(rows(dialog)[0]?.disabled).toBe(true);
    expect(rows(dialog)[0]?.textContent).toContain("Current location");
    expect(rows(dialog)[0]?.hasAttribute("data-move-target")).toBe(false);
    expect(offered(dialog)).toHaveLength(2);
  });

  it("keeps every row disabled while a move is in flight", async () => {
    const dialog = mount(Object.assign(new MoveSessionDialog(), { targets, busy: true }));
    await dialog.updateComplete;

    expect(rows(dialog).every((row) => row.disabled)).toBe(true);
    expect(dialog.renderRoot.textContent).toContain("Moving…");
  });

  it("reports loading workspaces before the rows arrive", async () => {
    const dialog = mount(Object.assign(new MoveSessionDialog(), { targets: [], loading: true }));
    await dialog.updateComplete;

    expect(dialog.renderRoot.textContent).toContain("Loading workspaces…");
    expect(rows(dialog)).toHaveLength(0);
  });

  it("renders the daemon's refusal without hiding the choices", async () => {
    const dialog = mount(Object.assign(new MoveSessionDialog(), {
      targets,
      error: "This session is a tracked subsession of another session",
    }));
    await dialog.updateComplete;

    expect(dialog.renderRoot.querySelector("[role='alert']")?.textContent).toContain("tracked subsession");
    expect(offered(dialog)).toHaveLength(2);
  });

  it("says so when the session is already everywhere it can go", async () => {
    const dialog = mount(Object.assign(new MoveSessionDialog(), { targets: [targets[0]!] }));
    await dialog.updateComplete;

    expect(offered(dialog)).toHaveLength(0);
    expect(dialog.renderRoot.textContent).toContain("nowhere else");
  });
});
