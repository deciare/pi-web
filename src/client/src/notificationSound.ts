/**
 * Notification audio.
 *
 * Browsers allow audible playback only after a user gesture in the current
 * page load. One shared AudioContext is resumed on the first gesture and every
 * sound plays through it; before that first gesture playback stays silent
 * rather than throwing.
 */
import type { NotificationEventId, NotificationPreferences } from "./notificationPreferences";

export const NOTIFICATION_SOUNDS_STORAGE_KEY = "pi-web.notification-sounds.v1";
export const MAX_NOTIFICATION_SOUND_BYTES = 512 * 1024;

export interface StoredNotificationSound {
  name: string;
  type: string;
  dataUrl: string;
}

type StoredNotificationSoundMap = Partial<Record<NotificationEventId, StoredNotificationSound>>;

function defaultStorage(): Storage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

function readSoundMap(storage: Storage | undefined = defaultStorage()): StoredNotificationSoundMap {
  if (storage === undefined) return {};
  let raw: string | null;
  try {
    raw = storage.getItem(NOTIFICATION_SOUNDS_STORAGE_KEY);
  } catch {
    return {};
  }
  if (raw === null) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return {};
    return parsed as StoredNotificationSoundMap;
  } catch {
    return {};
  }
}

function writeSoundMap(map: StoredNotificationSoundMap, storage: Storage | undefined = defaultStorage()): void {
  if (storage === undefined) return;
  try {
    storage.setItem(NOTIFICATION_SOUNDS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota/privacy errors.
  }
}

export function readNotificationSound(eventId: NotificationEventId, storage: Storage | undefined = defaultStorage()): StoredNotificationSound | undefined {
  const value = readSoundMap(storage)[eventId];
  if (value === undefined || typeof value !== "object" || value === null) return undefined;
  if (typeof value.name !== "string" || typeof value.dataUrl !== "string") return undefined;
  return { name: value.name, type: typeof value.type === "string" ? value.type : "", dataUrl: value.dataUrl };
}

export function writeNotificationSound(eventId: NotificationEventId, sound: StoredNotificationSound, storage: Storage | undefined = defaultStorage()): void {
  writeSoundMap({ ...readSoundMap(storage), [eventId]: sound }, storage);
}

export function clearNotificationSound(eventId: NotificationEventId, storage: Storage | undefined = defaultStorage()): void {
  const next = { ...readSoundMap(storage) };
  delete next[eventId];
  writeSoundMap(next, storage);
}

let audioContext: AudioContext | undefined;
let audioContextAttempted = false;

function getAudioContext(): AudioContext | undefined {
  if (audioContext !== undefined || audioContextAttempted) return audioContext;
  audioContextAttempted = true;
  const globals = globalThis as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext };
  const Constructor = globals.AudioContext ?? globals.webkitAudioContext;
  if (typeof Constructor !== "function") return undefined;
  try {
    audioContext = new Constructor();
  } catch {
    audioContext = undefined;
  }
  return audioContext;
}

/** Resume the shared context after a user gesture; safe to call repeatedly. */
export function unlockNotificationAudio(): void {
  const context = getAudioContext();
  if (context === undefined || context.state !== "suspended") return;
  try {
    void context.resume().catch(() => undefined);
  } catch {
    // A context that cannot resume simply stays silent until a later gesture.
  }
}

function playChime(context: AudioContext): void {
  const now = context.currentTime;
  for (const [index, frequency] of [880, 1108.73].entries()) {
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    const start = now + index * 0.12;
    oscillator.type = "sine";
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(0.16, start + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.25);
    oscillator.connect(gain);
    gain.connect(context.destination);
    oscillator.start(start);
    oscillator.stop(start + 0.3);
  }
}

async function playCustomSound(context: AudioContext, dataUrl: string): Promise<boolean> {
  try {
    const response = await fetch(dataUrl);
    const buffer = await response.arrayBuffer();
    const decoded = await context.decodeAudioData(buffer);
    const source = context.createBufferSource();
    source.buffer = decoded;
    source.connect(context.destination);
    source.start();
    return true;
  } catch {
    return false;
  }
}

/** Play the sound configured for an event, if its sound switch is on. */
export async function playNotificationSound(
  eventId: NotificationEventId,
  preferences: NotificationPreferences,
  storage: Storage | undefined = defaultStorage(),
): Promise<void> {
  const preference = preferences.events[eventId];
  if (!preference.sound) return;
  const context = getAudioContext();
  if (context === undefined) return;
  try {
    if (context.state === "suspended") await context.resume();
  } catch {
    return;
  }
  if (preference.soundChoice === "custom") {
    const custom = readNotificationSound(eventId, storage);
    if (custom !== undefined && await playCustomSound(context, custom.dataUrl)) return;
  }
  playChime(context);
}
