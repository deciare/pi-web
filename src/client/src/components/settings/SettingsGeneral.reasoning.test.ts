// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from "vitest";
import type { PiWebConfigResponse, PiWebConfigValues } from "../../api";
import { SettingsGeneralPanel } from "./SettingsGeneralPanel";

afterEach(() => {
  document.body.replaceChildren();
  localStorage.clear();
});

async function mount(config: PiWebConfigValues = {}): Promise<SettingsGeneralPanel> {
  const panel = new SettingsGeneralPanel();
  panel.page = "chat";
  panel.configResponse = response(config);
  panel.machineConfigResponse = response({});
  panel.onSetChatDisplay = vi.fn();
  document.body.append(panel);
  await panel.updateComplete;
  await panel.updateComplete;
  return panel;
}

function response(config: PiWebConfigValues): PiWebConfigResponse {
  return {
    path: "/tmp/pi-web/config.json",
    exists: true,
    config,
    effectiveConfig: config,
    envOverrides: { host: false, port: false, allowedHosts: false, spawnSessions: false, subsessions: false, sessionMessages: false, askUser: false },
  };
}

function select(panel: SettingsGeneralPanel, id: "finished-thinking" | "streaming-thinking" | "message-times"): HTMLSelectElement {
  const element = panel.shadowRoot?.querySelector<HTMLSelectElement>(`#${id}`);
  if (element === null || element === undefined) throw new Error(`Expected the ${id} selector`);
  return element;
}

describe("reasoning display settings", () => {
  it("shows the gateway choices and sends every field on change", async () => {
    const panel = await mount({ chatDisplay: { finishedThinking: "expanded", streamingThinking: "newest" } });
    expect(select(panel, "finished-thinking").value).toBe("expanded");
    expect(select(panel, "streaming-thinking").value).toBe("newest");
    expect(select(panel, "message-times").value).toBe("off");
    expect(panel.shadowRoot?.textContent).toContain("Applies to every browser using this gateway.");

    select(panel, "streaming-thinking").value = "all";
    select(panel, "streaming-thinking").dispatchEvent(new Event("change"));
    expect(panel.onSetChatDisplay).toHaveBeenLastCalledWith({ finishedThinking: "expanded", streamingThinking: "all", messageTimes: "off" });

    select(panel, "finished-thinking").value = "collapsed";
    select(panel, "finished-thinking").dispatchEvent(new Event("change"));
    expect(panel.onSetChatDisplay).toHaveBeenLastCalledWith({ finishedThinking: "collapsed", streamingThinking: "newest", messageTimes: "off" });
  });

  it("sends the chosen message time without disturbing the reasoning choices", async () => {
    const panel = await mount({ chatDisplay: { finishedThinking: "expanded", streamingThinking: "newest", messageTimes: "onClick" } });
    expect(select(panel, "message-times").value).toBe("onClick");

    select(panel, "message-times").value = "always";
    select(panel, "message-times").dispatchEvent(new Event("change"));
    expect(panel.onSetChatDisplay).toHaveBeenLastCalledWith({ finishedThinking: "expanded", streamingThinking: "newest", messageTimes: "always" });
  });

  it("falls back to the collapsed defaults and honours an enforced choice", async () => {
    const panel = await mount({});
    expect(select(panel, "finished-thinking").value).toBe("collapsed");
    expect(select(panel, "streaming-thinking").value).toBe("collapsed");
    expect(select(panel, "message-times").value).toBe("off");

    panel.configResponse = { ...response({ chatDisplay: { streamingThinking: "newest" } }), enforcedSettings: { "/chatDisplay/streamingThinking": "PI_WEB_CHAT_DISPLAY" } };
    await panel.updateComplete;
    expect(select(panel, "streaming-thinking").disabled).toBe(true);
    expect(select(panel, "finished-thinking").disabled).toBe(false);
  });
});
