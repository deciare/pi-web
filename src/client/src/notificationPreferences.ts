/**
 * Browser-local notification preferences.
 *
 * OS notification permission, audio unlock and window focus are per-browser
 * facts, so the preferences that decide when to use them are stored here too,
 * not in server configuration. Losing them loses nothing a reload cannot
 * rebuild from defaults.
 */

export const NOTIFICATION_PREFERENCES_STORAGE_KEY = "pi-web.notifications.v1";

export const NOTIFICATION_EVENT_IDS = [
  "background-unread",
  "foreground-unread",
  "needs-input",
  "extension-dialog",
] as const;

export type NotificationEventId = (typeof NOTIFICATION_EVENT_IDS)[number];

export type NotificationSoundChoice = "chime" | "custom";

export interface NotificationEventPreference {
  popup: boolean;
  sound: boolean;
  soundChoice: NotificationSoundChoice;
}

export interface NotificationPreferences {
  version: 1;
  events: Record<NotificationEventId, NotificationEventPreference>;
}

function defaultEventPreference(): NotificationEventPreference {
  return { popup: false, sound: false, soundChoice: "chime" };
}

export function defaultNotificationPreferences(): NotificationPreferences {
  return {
    version: 1,
    events: {
      "background-unread": defaultEventPreference(),
      "foreground-unread": defaultEventPreference(),
      "needs-input": defaultEventPreference(),
      "extension-dialog": defaultEventPreference(),
    },
  };
}

function defaultStorage(): Storage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

function sanitizeEvent(value: unknown): NotificationEventPreference {
  if (typeof value !== "object" || value === null) return defaultEventPreference();
  const record = value as Record<string, unknown>;
  return {
    popup: record["popup"] === true,
    sound: record["sound"] === true,
    soundChoice: record["soundChoice"] === "custom" ? "custom" : "chime",
  };
}

/** Tolerates absent, corrupt or partially written storage; every field falls back to its default. */
export function sanitizeNotificationPreferences(value: unknown): NotificationPreferences {
  const defaults = defaultNotificationPreferences();
  if (typeof value !== "object" || value === null) return defaults;
  const events = (value as Record<string, unknown>)["events"];
  if (typeof events !== "object" || events === null) return defaults;
  const record = events as Record<string, unknown>;
  for (const eventId of NOTIFICATION_EVENT_IDS) {
    defaults.events[eventId] = sanitizeEvent(record[eventId]);
  }
  return defaults;
}

export function readNotificationPreferences(storage: Storage | undefined = defaultStorage()): NotificationPreferences {
  if (storage === undefined) return defaultNotificationPreferences();
  let raw: string | null;
  try {
    raw = storage.getItem(NOTIFICATION_PREFERENCES_STORAGE_KEY);
  } catch {
    return defaultNotificationPreferences();
  }
  if (raw === null) return defaultNotificationPreferences();
  try {
    return sanitizeNotificationPreferences(JSON.parse(raw));
  } catch {
    return defaultNotificationPreferences();
  }
}

/** Storage failures (quota, private mode) are ignored: the in-memory caller state is unaffected. */
export function writeNotificationPreferences(preferences: NotificationPreferences, storage: Storage | undefined = defaultStorage()): void {
  if (storage === undefined) return;
  try {
    storage.setItem(NOTIFICATION_PREFERENCES_STORAGE_KEY, JSON.stringify(preferences));
  } catch {
    // Ignore storage quota/privacy errors.
  }
}

const listeners = new Set<() => void>();

export function subscribeNotificationPreferences(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function updateNotificationEventPreference(
  eventId: NotificationEventId,
  patch: Partial<NotificationEventPreference>,
  storage: Storage | undefined = defaultStorage(),
): NotificationPreferences {
  const current = readNotificationPreferences(storage);
  const next: NotificationPreferences = {
    version: 1,
    events: {
      ...current.events,
      [eventId]: { ...current.events[eventId], ...patch },
    },
  };
  writeNotificationPreferences(next, storage);
  for (const listener of listeners) listener();
  return next;
}

export function anyPopupEnabled(preferences: NotificationPreferences = readNotificationPreferences()): boolean {
  return NOTIFICATION_EVENT_IDS.some((eventId) => preferences.events[eventId].popup);
}
