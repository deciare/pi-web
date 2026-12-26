/**
 * Decides when a pi-web event becomes a browser notification.
 *
 * The server already delivers everything needed: `sessions.unread` for unread
 * transitions and global `status.update` frames for interventionRequired and
 * pendingDialogs. This layer only classifies those transitions, honours the
 * per-browser preferences, and calls the Notification and audio APIs.
 */
import type { SessionStatus, SessionUnreadEvent } from "../../shared/apiTypes";
import definitions from "./browserNotifications.messages";
import { localization } from "./localization/browser";
import {
  anyPopupEnabled, readNotificationPreferences, subscribeNotificationPreferences,
  type NotificationEventId, type NotificationPreferences,
} from "./notificationPreferences";
import { playNotificationSound, unlockNotificationAudio } from "./notificationSound";

export const browserNotificationMessages = localization.registerMessages("core.browserNotifications", definitions);
const messages = browserNotificationMessages;

export type SystemNotificationPermission = "granted" | "default" | "denied" | "unsupported";

export function systemNotificationPermission(): SystemNotificationPermission {
  if (typeof Notification === "undefined") return "unsupported";
  return Notification.permission;
}

/** Requests permission; must be called from a user gesture in browsers that enforce that rule. */
export async function requestSystemNotificationPermission(): Promise<SystemNotificationPermission> {
  if (typeof Notification === "undefined") return "unsupported";
  try {
    const result = await Notification.requestPermission();
    if (result === "granted" || result === "denied" || result === "default") return result;
  } catch {
    // Firefox and Safari reject without a user gesture; the state is unchanged.
  }
  return systemNotificationPermission();
}

interface ObservedStatus {
  interventionRequired: boolean;
  dialogIds: ReadonlySet<string>;
}

export interface BrowserNotifierDependencies {
  /** Whether the session is the one currently selected in the UI. */
  isSessionSelected: (machineId: string, sessionId: string) => boolean;
  /** Whether the selected session is actually being watched (visible, focused, rendered). */
  isSessionSeen: (machineId: string, sessionId: string) => boolean;
  /** Display name for the session, when known. */
  sessionLabel: (machineId: string, sessionId: string) => string | undefined;
  /** Called when preference or permission state changes so the UI can re-render. */
  onStateChange?: () => void;
}

interface NotificationPayload {
  dialogTitle?: string;
}

export class BrowserNotifier {
  private readonly statuses = new Map<string, ObservedStatus>();
  private readonly notifiedCompletions = new Map<string, number>();
  private unsubscribePreferences: (() => void) | undefined;
  private permissionRequest: Promise<unknown> | undefined;
  private permissionStatus: PermissionStatus | undefined;
  private readonly removeUnlockListeners: () => void;

  constructor(private readonly deps: BrowserNotifierDependencies) {
    const unlock = () => { unlockNotificationAudio(); };
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("pointerdown", unlock, { capture: true, passive: true });
      document.addEventListener("keydown", unlock, { capture: true, passive: true });
      this.removeUnlockListeners = () => {
        if (typeof document.removeEventListener !== "function") return;
        document.removeEventListener("pointerdown", unlock, { capture: true });
        document.removeEventListener("keydown", unlock, { capture: true });
      };
    } else {
      this.removeUnlockListeners = () => undefined;
    }
  }

  start(): void {
    this.unsubscribePreferences ??= subscribeNotificationPreferences(() => {
      this.deps.onStateChange?.();
      this.maybeRequestPermission();
    });
    void this.watchPermissionStatus();
    this.maybeRequestPermission();
  }

  dispose(): void {
    this.unsubscribePreferences?.();
    this.unsubscribePreferences = undefined;
    this.permissionStatus?.removeEventListener("change", this.handlePermissionChange);
    this.permissionStatus = undefined;
    this.removeUnlockListeners();
    this.statuses.clear();
    this.notifiedCompletions.clear();
  }

  private readonly handlePermissionChange = (): void => {
    this.deps.onStateChange?.();
  };

  private async watchPermissionStatus(): Promise<void> {
    const permissions = typeof navigator === "undefined" ? undefined : navigator.permissions;
    if (permissions?.query === undefined) return;
    try {
      const status = await permissions.query({ name: "notifications" as PermissionName });
      this.permissionStatus = status;
      status.addEventListener("change", this.handlePermissionChange);
    } catch {
      // Permission status observation is an enhancement; polling on render still works.
    }
  }

  permission(): SystemNotificationPermission {
    return systemNotificationPermission();
  }

  preferences(): NotificationPreferences {
    return readNotificationPreferences();
  }

  /**
   * Prompt on page load when a popup switch is on and the browser has not
   * decided yet. Browsers that require a gesture leave the state at default;
   * the in-app prompt covers that case.
   */
  maybeRequestPermission(): void {
    if (this.permissionRequest !== undefined) return;
    if (systemNotificationPermission() !== "default") return;
    if (!anyPopupEnabled(this.preferences())) return;
    this.permissionRequest = requestSystemNotificationPermission().finally(() => {
      this.permissionRequest = undefined;
      this.deps.onStateChange?.();
    });
  }

  /** Called from a click: both requests permission and unlocks audio. */
  async requestPermissionFromGesture(): Promise<void> {
    unlockNotificationAudio();
    await requestSystemNotificationPermission();
    this.deps.onStateChange?.();
  }

  /** The session on this machine just gained an unread completion. */
  observeUnread(machineId: string, event: SessionUnreadEvent): void {
    if (event.unread === null) return;
    const key = JSON.stringify([machineId, event.sessionId]);
    const notified = this.notifiedCompletions.get(key);
    if (notified !== undefined && event.unread.completionOrder <= notified) return;
    this.notifiedCompletions.set(key, event.unread.completionOrder);
    if (this.deps.isSessionSelected(machineId, event.sessionId)) {
      if (this.deps.isSessionSeen(machineId, event.sessionId)) return;
      this.notify("foreground-unread", machineId, event.sessionId);
    } else {
      this.notify("background-unread", machineId, event.sessionId);
    }
  }

  /** A session's status changed; classify intervention and pending-dialog transitions. */
  observeStatus(machineId: string, status: SessionStatus): void {
    const key = JSON.stringify([machineId, status.sessionId]);
    const dialogs = status.pendingDialogs ?? [];
    const next: ObservedStatus = {
      interventionRequired: status.interventionRequired === true,
      dialogIds: new Set(dialogs.map((dialog) => dialog.dialogId)),
    };
    const previous = this.statuses.get(key);
    // The first observation seeds the comparison; existing state is not news.
    this.statuses.set(key, next);
    if (previous === undefined) return;
    if (this.deps.isSessionSeen(machineId, status.sessionId)) return;
    const opened = dialogs.find((dialog) => !previous.dialogIds.has(dialog.dialogId));
    if (opened !== undefined) {
      this.notify("extension-dialog", machineId, status.sessionId, { dialogTitle: opened.title });
      return;
    }
    if (next.interventionRequired && !previous.interventionRequired) {
      this.notify("needs-input", machineId, status.sessionId);
    }
  }

  private notify(eventId: NotificationEventId, machineId: string, sessionId: string, payload: NotificationPayload = {}): void {
    const preferences = this.preferences();
    const preference = preferences.events[eventId];
    if (!preference.popup && !preference.sound) return;
    const title = this.deps.sessionLabel(machineId, sessionId) ?? messages.t("fallbackTitle");
    const body = this.bodyFor(eventId, payload);
    if (preference.popup) this.showPopup(title, body);
    if (preference.sound) void playNotificationSound(eventId, preferences);
  }

  private bodyFor(eventId: NotificationEventId, payload: NotificationPayload): string {
    switch (eventId) {
      case "background-unread": return messages.t("backgroundUnreadBody");
      case "foreground-unread": return messages.t("foregroundUnreadBody");
      case "needs-input": return messages.t("needsInputBody");
      case "extension-dialog": return messages.t("extensionDialogBody", { title: payload.dialogTitle ?? "" });
    }
  }

  private showPopup(title: string, body: string): void {
    if (typeof Notification === "undefined" || Notification.permission !== "granted") return;
    try {
      // The sound switch is handled by the page itself, so the OS sound stays off.
      const notification = new Notification(title, { body, silent: true });
      notification.onclick = () => {
        try {
          window.focus();
          notification.close();
        } catch {
          // Focus and close are best-effort on all platforms.
        }
      };
    } catch {
      // Chrome on Android and other service-worker-only environments throw here.
    }
  }
}
