// @vitest-environment happy-dom
import { installNativeDialogFake } from "./nativeDialog.testSupport";
installNativeDialogFake();

import { afterEach, describe, expect, it, vi } from "vitest";
import type { SessionToolInfo } from "../api";
import { SessionToolsDialog } from "./SessionToolsDialog";
import { dialogSurface, pressKey, requiredElement, settleRenderedDialog } from "./modalSurfaceTestSupport";

afterEach(() => {
  document.body.replaceChildren();
  localStorage.clear();
});

interface DialogProps {
  tools?: SessionToolInfo[];
  pending?: boolean;
  error?: string;
  onToggle?: (name: string, active: boolean) => void;
  onCancel?: () => void;
}

const TOOLS: SessionToolInfo[] = [
  { name: "read", description: "Read a file", active: true, available: true, wanted: false, defaultDisabled: false },
  { name: "memory_search", description: "Search memories", active: false, available: true, wanted: false, defaultDisabled: false },
  { name: "ghost_tool", description: "", active: false, available: false, wanted: false, defaultDisabled: false },
];

async function mountDialog(props: DialogProps = {}): Promise<SessionToolsDialog> {
  const dialog = new SessionToolsDialog();
  dialog.tools = props.tools ?? TOOLS;
  if (props.pending !== undefined) dialog.pending = props.pending;
  if (props.error !== undefined) dialog.error = props.error;
  if (props.onToggle !== undefined) dialog.onToggle = props.onToggle;
  if (props.onCancel !== undefined) dialog.onCancel = props.onCancel;
  document.body.append(dialog);
  await settleRenderedDialog(dialog);
  return dialog;
}

function switchInput(dialog: SessionToolsDialog, name: string): HTMLInputElement {
  return requiredElement(dialog.shadowRoot?.querySelector<HTMLInputElement>(`input[aria-label="${name}"]`), `switch for ${name}`);
}

describe("session-tools-dialog", () => {
  it("renders one switch per tool with the active state and marks the unloaded tool", async () => {
    const dialog = await mountDialog();
    const rows = [...(dialog.shadowRoot?.querySelectorAll(".tool-row") ?? [])];
    expect(rows).toHaveLength(3);
    expect(switchInput(dialog, "read").checked).toBe(true);
    expect(switchInput(dialog, "memory_search").checked).toBe(false);
    // An unloaded tool can still be asserted: its switch is usable and shows the note.
    expect(switchInput(dialog, "ghost_tool").disabled).toBe(false);
    expect(switchInput(dialog, "ghost_tool").checked).toBe(false);
    expect(rows[2]?.textContent).toContain("Not loaded in this session");
  });

  it("requests the toggled state and keeps the switch controlled by the host", async () => {
    const onToggle = vi.fn<(name: string, active: boolean) => void>();
    const dialog = await mountDialog({ onToggle });
    const input = switchInput(dialog, "memory_search");
    input.checked = true;
    input.dispatchEvent(new Event("change", { bubbles: true }));

    expect(onToggle).toHaveBeenCalledExactlyOnceWith("memory_search", true);
    // The dialog shows what the host reports, not the click.
    expect(input.checked).toBe(false);
  });

  it("shows an asserted unloaded tool as on and reports the assertion when toggled off", async () => {
    const onToggle = vi.fn<(name: string, active: boolean) => void>();
    const tools = TOOLS.map((tool) => tool.name === "ghost_tool" ? { ...tool, wanted: true } : tool);
    const dialog = await mountDialog({ tools, onToggle });
    const input = switchInput(dialog, "ghost_tool");
    expect(input.checked).toBe(true);
    expect(dialog.shadowRoot?.querySelectorAll(".tool-row")[2]?.textContent).toContain("Will enable when loaded");

    input.checked = false;
    input.dispatchEvent(new Event("change", { bubbles: true }));
    expect(onToggle).toHaveBeenCalledExactlyOnceWith("ghost_tool", false);
    expect(input.checked).toBe(true);
  });

  it("disables every switch and shows the failure message", async () => {
    const dialog = await mountDialog({ pending: true, error: "Stop current session activity before changing the session's tools" });
    expect(switchInput(dialog, "memory_search").disabled).toBe(true);
    expect(switchInput(dialog, "ghost_tool").disabled).toBe(true);
    expect(dialog.shadowRoot?.querySelector(".tools-error")?.textContent).toContain("Stop current session activity");
  });

  it("marks default-disabled tools", async () => {
    const dialog = await mountDialog({
      tools: [
        { name: "find", description: "Find files", active: false, available: true, wanted: false, defaultDisabled: true },
        { name: "read", description: "Read a file", active: true, available: true, wanted: false, defaultDisabled: false },
      ],
    });
    const rows = [...(dialog.shadowRoot?.querySelectorAll(".tool-row") ?? [])];
    expect(rows[0]?.textContent).toContain("Off by default");
    expect(rows[1]?.textContent).not.toContain("Off by default");
  });

  it("cancels on Escape", async () => {
    const onCancel = vi.fn<() => void>();
    const dialog = await mountDialog({ onCancel });
    pressKey(dialogSurface(dialog), "Escape");
    expect(onCancel).toHaveBeenCalledOnce();
  });
});
