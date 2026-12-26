import { describe, expect, it, vi } from "vitest";
import { initialAppState, type AppState } from "../appState";
import { SessionController } from "./sessionController";
import { defaultApi, FakeSocket, oldSession, workspace } from "./sessionController.testSupport";

describe("SessionController.moveSession", () => {
  it("moves through the API, drops the row from this project, and returns the new location", async () => {
    let state: AppState = { ...initialAppState(), selectedWorkspace: workspace, sessions: [oldSession] };
    const moved = { ...oldSession, cwd: "/data/home/airi", path: "/data/airi/old-session.jsonl" };
    const moveSession = vi.fn().mockResolvedValue(moved);
    const controller = new SessionController(
      () => state,
      (patch) => { state = { ...state, ...patch }; },
      () => undefined,
      undefined,
      { api: { ...defaultApi, moveSession }, socket: new FakeSocket() },
    );

    await expect(controller.moveSession(oldSession, "/data/home/airi")).resolves.toEqual(moved);

    expect(moveSession).toHaveBeenCalledWith(oldSession, "/data/home/airi", "local");
    // The row belongs to another project now, so this list must not keep it.
    expect(state.sessions).toEqual([]);
    controller.dispose();
  });

  it("propagates the daemon's refusal so the dialog can show it", async () => {
    let state: AppState = { ...initialAppState(), selectedWorkspace: workspace, sessions: [oldSession] };
    const controller = new SessionController(
      () => state,
      (patch) => { state = { ...state, ...patch }; },
      () => undefined,
      undefined,
      { api: { ...defaultApi, moveSession: vi.fn().mockRejectedValue(new Error("Target must be a workspace of a registered project")) }, socket: new FakeSocket() },
    );

    await expect(controller.moveSession(oldSession, "/nowhere")).rejects.toThrow("Target must be a workspace of a registered project");
    expect(state.sessions).toEqual([oldSession]);
    controller.dispose();
  });

  it("opens the move dialog when /move runs in the selected session", async () => {
    let state: AppState = { ...initialAppState(), selectedSession: oldSession, sessions: [oldSession] };
    const onMoveSession = vi.fn();
    const controller = new SessionController(
      () => state,
      (patch) => { state = { ...state, ...patch }; },
      () => undefined,
      undefined,
      { api: { ...defaultApi, runCommand: vi.fn().mockResolvedValue({ type: "moveSession" }) }, socket: new FakeSocket(), onMoveSession },
    );

    await controller.send("/move");

    expect(onMoveSession).toHaveBeenCalledWith(oldSession);
    controller.dispose();
  });
});
