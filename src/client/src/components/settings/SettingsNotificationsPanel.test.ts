// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { SettingsNotificationsPanel } from "./SettingsNotificationsPanel";
import { readNotificationPreferences, defaultNotificationPreferences } from "../../notificationPreferences";

class FakeNotification {
  static permission: NotificationPermission = "default";
  static requestPermission = vi.fn(async (): Promise<NotificationPermission> => {
    FakeNotification.permission = "granted";
    return "granted";
  });
  constructor(_title: string, _options?: NotificationOptions) {}
}

async function mount(): Promise<SettingsNotificationsPanel> {
  const panel = new SettingsNotificationsPanel();
  document.body.append(panel);
  await panel.updateComplete;
  await panel.updateComplete;
  return panel;
}

function checkboxes(panel: SettingsNotificationsPanel, eventId: string): { popup: HTMLInputElement; sound: HTMLInputElement } {
  const fieldset = panel.renderRoot.querySelector<HTMLFieldSetElement>(`fieldset[aria-labelledby="notification-event-${eventId}-title"]`);
  if (fieldset === null) throw new Error(`Missing fieldset for ${eventId}`);
  const popup = fieldset.querySelector<HTMLInputElement>("input.event-popup");
  const sound = fieldset.querySelector<HTMLInputElement>("input.event-sound");
  if (popup === null || sound === null) throw new Error(`Missing switches for ${eventId}`);
  return { popup, sound };
}

function toggle(input: HTMLInputElement, checked: boolean): void {
  input.checked = checked;
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

afterEach(() => {
  document.body.replaceChildren();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("settings-notifications-panel", () => {
  it("renders one row per event with popup and sound switches, all off by default", async () => {
    const panel = await mount();
    for (const eventId of ["background-unread", "foreground-unread", "needs-input", "extension-dialog"]) {
      const { popup, sound } = checkboxes(panel, eventId);
      expect(popup.checked).toBe(false);
      expect(sound.checked).toBe(false);
    }
    expect(panel.renderRoot.querySelectorAll("fieldset.notification-event")).toHaveLength(4);
  });

  it("stores checkbox changes in browser preferences and requests permission when popup is enabled", async () => {
    FakeNotification.permission = "default";
    FakeNotification.requestPermission.mockClear();
    vi.stubGlobal("Notification", FakeNotification);
    const panel = await mount();

    toggle(checkboxes(panel, "background-unread").popup, true);
    await panel.updateComplete;

    expect(readNotificationPreferences().events["background-unread"].popup).toBe(true);
    expect(FakeNotification.requestPermission).toHaveBeenCalledTimes(1);
    await vi.waitFor(() => {
      expect(panel.renderRoot.querySelector(".permission-state")?.textContent).toContain("allows PI WEB to show notifications");
    });

    toggle(checkboxes(panel, "background-unread").sound, true);
    await panel.updateComplete;
    expect(readNotificationPreferences().events["background-unread"].sound).toBe(true);
    const fieldset = panel.renderRoot.querySelector<HTMLFieldSetElement>('fieldset[aria-labelledby="notification-event-background-unread-title"]');
    expect(fieldset?.querySelector("select.sound-choice")).not.toBeNull();
  });

  it("keeps the section independent of server configuration", async () => {
    localStorage.setItem("pi-web.notifications.v1", JSON.stringify(defaultNotificationPreferences()));
    const panel = await mount();
    expect(panel.renderRoot.querySelectorAll("h2").length).toBeGreaterThanOrEqual(1);
  });
});
