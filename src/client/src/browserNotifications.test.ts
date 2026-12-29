// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { BrowserNotifier } from "./browserNotifications";
import { NOTIFICATION_PREFERENCES_STORAGE_KEY, defaultNotificationPreferences, readNotificationPreferences, writeNotificationPreferences, type NotificationPreferences } from "./notificationPreferences";
import type { SessionStatus, SessionUnreadEvent } from "../../shared/apiTypes";

class FakeNotification {
  static permission: NotificationPermission = "granted";
  static requestPermission = vi.fn(async (): Promise<NotificationPermission> => FakeNotification.permission);
  static instances: FakeNotification[] = [];
  onclick: (() => void) | null = null;
  close = vi.fn();
  constructor(public readonly title: string, public readonly options?: NotificationOptions) {
    FakeNotification.instances.push(this);
  }
}

function unreadEvent(sessionId: string, completionOrder: number, unread = true): SessionUnreadEvent {
  return {
    type: "sessions.unread",
    catalogId: "catalog",
    catalogRevision: completionOrder,
    sessionId,
    cwd: "/work",
    unread: unread ? { sessionId, cwd: "/work", completionOrder, completedAt: "2026-12-26T00:00:00Z" } : null,
  };
}

function status(sessionId: string, overrides: Partial<SessionStatus> = {}): SessionStatus {
  return {
    sessionId,
    isStreaming: false,
    isCompacting: false,
    isBashRunning: false,
    pendingMessageCount: 0,
    queuedMessages: [],
    tokens: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
    cost: 0,
    ...overrides,
  };
}

function preferencesWith(eventId: keyof NotificationPreferences["events"], patch: Partial<NotificationPreferences["events"][keyof NotificationPreferences["events"]]>): NotificationPreferences {
  const prefs = defaultNotificationPreferences();
  prefs.events[eventId] = { ...prefs.events[eventId], ...patch };
  return prefs;
}

function createNotifier(overrides: Partial<{ selected: boolean; seen: boolean }> = {}) {
  let selected = overrides.selected ?? false;
  let seen = overrides.seen ?? false;
  const notifier = new BrowserNotifier({
    isSessionSelected: () => selected,
    isSessionSeen: () => seen,
    sessionLabel: () => "Session A",
  });
  return {
    notifier,
    setSelected: (value: boolean) => { selected = value; },
    setSeen: (value: boolean) => { seen = value; },
  };
}

beforeEach(() => {
  localStorage.clear();
  FakeNotification.instances = [];
  FakeNotification.permission = "granted";
  FakeNotification.requestPermission.mockClear();
  vi.stubGlobal("Notification", FakeNotification);
});

afterEach(() => {
  vi.unstubAllGlobals();
  localStorage.clear();
});

describe("BrowserNotifier", () => {
  it("notifies a background unread completion and deduplicates by completion order", () => {
    writeNotificationPreferences(preferencesWith("background-unread", { popup: true }));
    const { notifier } = createNotifier({ selected: false });
    notifier.observeUnread("local", unreadEvent("s1", 1));
    expect(FakeNotification.instances).toHaveLength(1);
    expect(FakeNotification.instances[0]?.title).toBe("Session A");
    expect(FakeNotification.instances[0]?.options?.silent).toBe(true);

    notifier.observeUnread("local", unreadEvent("s1", 1));
    expect(FakeNotification.instances).toHaveLength(1);
    notifier.observeUnread("local", unreadEvent("s1", 2));
    expect(FakeNotification.instances).toHaveLength(2);
    notifier.dispose();
  });

  it("separates foreground and background unread rules and suppresses a seen session", () => {
    writeNotificationPreferences(preferencesWith("foreground-unread", { popup: true }));
    const { notifier, setSeen } = createNotifier({ selected: true, seen: false });
    notifier.observeUnread("local", unreadEvent("s1", 1));
    expect(FakeNotification.instances).toHaveLength(1);
    expect(FakeNotification.instances[0]?.options?.body).toBe("The open session finished while this window was in the background.");

    // Background preference is off, so a non-selected session must stay quiet.
    setSeen(true);
    notifier.observeUnread("local", unreadEvent("s2", 1));
    expect(FakeNotification.instances).toHaveLength(1);
    notifier.dispose();
  });

  it("does not notify when the selected session is being watched", () => {
    writeNotificationPreferences(preferencesWith("foreground-unread", { popup: true }));
    const { notifier } = createNotifier({ selected: true, seen: true });
    notifier.observeUnread("local", unreadEvent("s1", 1));
    expect(FakeNotification.instances).toHaveLength(0);
    notifier.dispose();
  });

  it("seeds status observations, then distinguishes a new dialog from intervention", () => {
    writeNotificationPreferences(preferencesWith("needs-input", { popup: true }));
    const notifier = new BrowserNotifier({
      isSessionSelected: () => false,
      isSessionSeen: () => false,
      sessionLabel: () => "Session A",
    });
    notifier.observeStatus("local", status("s1"));
    notifier.observeStatus("local", status("s1", { interventionRequired: true }));
    expect(FakeNotification.instances).toHaveLength(1);
    expect(FakeNotification.instances[0]?.options?.body).toBe("Needs your input.");
    notifier.observeStatus("local", status("s1", { interventionRequired: true }));
    expect(FakeNotification.instances).toHaveLength(1);
    notifier.dispose();
  });

  it("classifies a newly opened pending dialog as an extension dialog, not needs-input", () => {
    const prefs = defaultNotificationPreferences();
    prefs.events["extension-dialog"].popup = true;
    prefs.events["needs-input"].popup = true;
    writeNotificationPreferences(prefs);
    const notifier = new BrowserNotifier({
      isSessionSelected: () => false,
      isSessionSeen: () => false,
      sessionLabel: () => "Session A",
    });
    notifier.observeStatus("local", status("s1"));
    const dialog = { dialogId: "d1", kind: "confirm" as const, title: "Allow writes?", askedAt: "2026-12-26T00:00:00Z", runScoped: false };
    notifier.observeStatus("local", status("s1", { interventionRequired: true, pendingDialogs: [dialog] }));
    expect(FakeNotification.instances).toHaveLength(1);
    expect(FakeNotification.instances[0]?.options?.body).toContain("Allow writes?");
    // Repeating the same dialog does not notify again.
    notifier.observeStatus("local", status("s1", { interventionRequired: true, pendingDialogs: [dialog] }));
    expect(FakeNotification.instances).toHaveLength(1);
    notifier.dispose();
  });

  it("does nothing when both switches are off for the event", () => {
    const { notifier } = createNotifier();
    notifier.observeUnread("local", unreadEvent("s1", 1));
    expect(FakeNotification.instances).toHaveLength(0);
    notifier.dispose();
  });

  it("prompts for permission on start only when a popup switch is on", async () => {
    FakeNotification.permission = "default";
    writeNotificationPreferences(preferencesWith("background-unread", { popup: true }));
    const notifier = createNotifier().notifier;
    notifier.start();
    await vi.waitFor(() => { expect(FakeNotification.requestPermission).toHaveBeenCalledTimes(1); });
    notifier.dispose();

    FakeNotification.requestPermission.mockClear();
    writeNotificationPreferences(defaultNotificationPreferences());
    const quiet = createNotifier().notifier;
    quiet.start();
    await Promise.resolve();
    expect(FakeNotification.requestPermission).not.toHaveBeenCalled();
    quiet.dispose();
  });

  it("persists and sanitises preferences", () => {
    localStorage.setItem(NOTIFICATION_PREFERENCES_STORAGE_KEY, JSON.stringify({ events: { "background-unread": { popup: true, sound: "yes", soundChoice: "custom" } } }));
    const prefs = readNotificationPreferences();
    expect(prefs.events["background-unread"]).toEqual({ popup: true, sound: false, soundChoice: "custom" });
    expect(prefs.events["needs-input"]).toEqual({ popup: false, sound: false, soundChoice: "chime" });
  });
});
