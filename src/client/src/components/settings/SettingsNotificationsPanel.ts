import { css, html, LitElement, type TemplateResult } from "lit";
import { customElement, state } from "lit/decorators.js";
import { live } from "lit/directives/live.js";
import { localization, LocalizationController } from "../../localization/browser";
import { stylesheetIntegrationCapability } from "../../plugins/styles";
import {
  NOTIFICATION_EVENT_IDS, readNotificationPreferences, subscribeNotificationPreferences,
  updateNotificationEventPreference, type NotificationEventId, type NotificationPreferences,
} from "../../notificationPreferences";
import {
  clearNotificationSound, MAX_NOTIFICATION_SOUND_BYTES, playNotificationSound, readNotificationSound,
  unlockNotificationAudio, writeNotificationSound,
} from "../../notificationSound";
import {
  requestSystemNotificationPermission, systemNotificationPermission, type SystemNotificationPermission,
} from "../../browserNotifications";
import { uiButtonStyles } from "../ui/controlStyles";
import { uiFormStyles } from "../ui/formStyles";
import { uiSettingsStyles } from "../ui/settingsStyles";
import source from "./settingsNotifications.messages";

export const settingsNotificationMessages = localization.registerMessages("core.settingsNotifications", source);
const messages = settingsNotificationMessages;

const EVENT_COPY: Record<NotificationEventId, { title: keyof typeof source; description: keyof typeof source }> = {
  "background-unread": { title: "backgroundUnreadTitle", description: "backgroundUnreadDescription" },
  "foreground-unread": { title: "foregroundUnreadTitle", description: "foregroundUnreadDescription" },
  "needs-input": { title: "needsInputTitle", description: "needsInputDescription" },
  "extension-dialog": { title: "extensionDialogTitle", description: "extensionDialogDescription" },
};

function formatBytes(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${Math.round(bytes / (1024 * 1024))} MB` : `${Math.round(bytes / 1024)} KB`;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => { reject(reader.error ?? new Error("FileReader failed")); };
    reader.onload = () => {
      if (typeof reader.result === "string") resolve(reader.result);
      else reject(new Error("Unexpected file content"));
    };
    reader.readAsDataURL(file);
  });
}

/** Browser-local notification preferences; independent of gateway and selected machine. */
@customElement("settings-notifications-panel")
export class SettingsNotificationsPanel extends LitElement {
  @state() private preferences: NotificationPreferences = readNotificationPreferences();
  @state() private permission: SystemNotificationPermission = systemNotificationPermission();
  @state() private failure = "";
  private unsubscribe: (() => void) | undefined;

  constructor() {
    super();
    new LocalizationController(this);
    stylesheetIntegrationCapability.createController(this);
  }

  override connectedCallback(): void {
    super.connectedCallback();
    this.unsubscribe = subscribeNotificationPreferences(() => { this.refresh(); });
    if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
      document.addEventListener("visibilitychange", this.refresh);
    }
    if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
      window.addEventListener("focus", this.refresh);
    }
    this.refresh();
  }

  override disconnectedCallback(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    if (typeof document !== "undefined" && typeof document.removeEventListener === "function") {
      document.removeEventListener("visibilitychange", this.refresh);
    }
    if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
      window.removeEventListener("focus", this.refresh);
    }
    super.disconnectedCallback();
  }

  private readonly refresh = (): void => {
    const preferences = readNotificationPreferences();
    const permission = systemNotificationPermission();
    this.preferences = preferences;
    this.permission = permission;
  };

  private setEvent(eventId: NotificationEventId, patch: Parameters<typeof updateNotificationEventPreference>[1]): void {
    updateNotificationEventPreference(eventId, patch);
    if (patch.popup === true && systemNotificationPermission() === "default") {
      unlockNotificationAudio();
      void requestSystemNotificationPermission().then(() => { this.refresh(); });
    } else if (patch.sound === true) {
      unlockNotificationAudio();
    }
  }

  private async requestPermission(): Promise<void> {
    unlockNotificationAudio();
    await requestSystemNotificationPermission();
    this.refresh();
  }

  private async chooseSound(eventId: NotificationEventId, event: Event): Promise<void> {
    const input = event.currentTarget as HTMLInputElement;
    const file = input.files?.[0];
    input.value = "";
    if (file === undefined) return;
    if (file.size > MAX_NOTIFICATION_SOUND_BYTES) {
      this.failure = messages.t("soundTooLarge", { limit: formatBytes(MAX_NOTIFICATION_SOUND_BYTES) });
      return;
    }
    try {
      const dataUrl = await readFileAsDataUrl(file);
      writeNotificationSound(eventId, { name: file.name, type: file.type, dataUrl });
      this.failure = "";
      updateNotificationEventPreference(eventId, { sound: true, soundChoice: "custom" });
      this.refresh();
    } catch {
      this.failure = messages.t("soundReadFailed");
    }
  }

  private clearSound(eventId: NotificationEventId): void {
    clearNotificationSound(eventId);
    updateNotificationEventPreference(eventId, { soundChoice: "chime" });
    this.refresh();
  }

  private playSound(eventId: NotificationEventId): void {
    unlockNotificationAudio();
    const preference = this.preferences.events[eventId];
    const preview: NotificationPreferences = {
      version: 1,
      events: { ...this.preferences.events, [eventId]: { ...preference, sound: true } },
    };
    void playNotificationSound(eventId, preview);
  }

  private renderPermission(): TemplateResult {
    const text = this.permission === "granted" ? messages.t("permissionGranted")
      : this.permission === "denied" ? messages.t("permissionDenied")
        : this.permission === "unsupported" ? messages.t("permissionUnsupported")
          : messages.t("permissionDefault");
    return html`
      <section class="ui-settings-section" aria-labelledby="notification-permission-heading">
        <header class="ui-settings-heading">
          <h2 id="notification-permission-heading">${messages.t("permissionHeading")}</h2>
        </header>
        <div class="ui-settings-fields">
          <p class="permission-state" role="status">${text}</p>
          ${this.permission === "default" ? html`<div><button type="button" class="ui-button" @click=${() => { void this.requestPermission(); }}>${messages.t("permissionAllow")}</button></div>` : null}
        </div>
      </section>
    `;
  }

  private renderEvent(eventId: NotificationEventId): TemplateResult {
    const preference = this.preferences.events[eventId];
    const copy = EVENT_COPY[eventId];
    const custom = readNotificationSound(eventId);
    const titleId = `notification-event-${eventId}-title`;
    return html`
      <fieldset class="notification-event" aria-labelledby=${titleId}>
        <legend id=${titleId}>${messages.t(copy.title)}</legend>
        <p class="event-description">${messages.t(copy.description)}</p>
        <div class="event-controls">
          <label class="ui-checkbox-field">
            <input type="checkbox" class="event-popup" .checked=${live(preference.popup)} @change=${(event: Event) => {
              this.setEvent(eventId, { popup: (event.currentTarget as HTMLInputElement).checked });
            }}>
            <span>${messages.t("popup")}</span>
          </label>
          <label class="ui-checkbox-field">
            <input type="checkbox" class="event-sound" .checked=${live(preference.sound)} @change=${(event: Event) => {
              this.setEvent(eventId, { sound: (event.currentTarget as HTMLInputElement).checked });
            }}>
            <span>${messages.t("sound")}</span>
          </label>
        </div>
        ${preference.sound ? html`
          <div class="sound-options">
            <label>
              <span>${messages.t("soundChoice")}</span>
              <select class="ui-input sound-choice" .value=${live(preference.soundChoice)} @change=${(event: Event) => {
                this.setEvent(eventId, { soundChoice: (event.currentTarget as HTMLSelectElement).value === "custom" ? "custom" : "chime" });
              }}>
                <option value="chime" ?selected=${preference.soundChoice === "chime"}>${messages.t("soundChime")}</option>
                <option value="custom" ?selected=${preference.soundChoice === "custom"}>${messages.t("soundCustom")}</option>
              </select>
            </label>
            ${preference.soundChoice === "custom" ? html`
              <span class="custom-sound">
                ${custom === undefined ? null : html`<span class="sound-name">${messages.t("soundName", { name: custom.name })}</span>`}
                <label class="ui-button choose-sound">
                  <input type="file" accept="audio/*" class="sound-file" @change=${(event: Event) => { void this.chooseSound(eventId, event); }}>
                  ${messages.t("chooseSound")}
                </label>
                ${custom === undefined ? null : html`<button type="button" class="ui-button remove-sound" @click=${() => { this.clearSound(eventId); }}>${messages.t("removeSound")}</button>`}
              </span>
            ` : null}
            <button type="button" class="ui-button play-sound" @click=${() => { this.playSound(eventId); }}>${messages.t("playSound")}</button>
          </div>
        ` : null}
      </fieldset>
    `;
  }

  override render(): TemplateResult {
    return html`
      <section class="ui-settings-section" aria-labelledby="notifications-heading">
        <header class="ui-settings-heading">
          <h1 id="notifications-heading">${messages.t("heading")}</h1>
          <p>${messages.t("description")}</p>
        </header>
      </section>
      ${this.renderPermission()}
      <section class="ui-settings-section" aria-labelledby="notification-events-heading">
        <header class="ui-settings-heading">
          <h2 id="notification-events-heading">${messages.t("eventsHeading")}</h2>
        </header>
        <div class="ui-settings-fields notification-events">
          ${NOTIFICATION_EVENT_IDS.map((eventId) => this.renderEvent(eventId))}
        </div>
        ${this.failure === "" ? null : html`<p class="ui-form-error" role="alert">${this.failure}</p>`}
      </section>
    `;
  }

  static override styles = [uiButtonStyles, uiFormStyles, uiSettingsStyles, css`
    :host { display: block; min-width: 0; }
    h1 { margin: 0; font-size: 17px; line-height: 1.25; }
    h2 { margin: 0; font-size: 15px; line-height: 1.25; }
    p { margin: 0; }
    p, small { color: var(--pi-muted); line-height: 1.45; }
    .ui-settings-section { display: block; margin-bottom: 18px; min-width: 0; }
    .ui-settings-fields { display: grid; gap: 12px; min-width: 0; }
    .notification-event { min-width: 0; display: grid; gap: 8px; border: 1px solid var(--pi-border-muted); border-radius: 8px; padding: 10px 12px; }
    .notification-event legend { padding: 0 4px; font-weight: 600; }
    .event-description { font-size: 12px; }
    .event-controls, .sound-options { display: flex; flex-wrap: wrap; align-items: center; gap: 12px; }
    .sound-options label { display: inline-flex; align-items: center; gap: 6px; }
    .custom-sound { display: inline-flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .choose-sound { cursor: pointer; display: inline-flex; align-items: center; }
    .choose-sound input[type="file"] { position: absolute; width: 1px; height: 1px; opacity: 0; }
    .sound-name { font-size: 12px; color: var(--pi-text); overflow-wrap: anywhere; }
    .ui-form-error { color: var(--pi-error); }
  `];
}
