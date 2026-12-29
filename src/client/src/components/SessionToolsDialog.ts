import { LocalizationController } from "../localization/browser";
import { sessionToolsMessages as messages } from "../sessionToolsMessages";
import { stylesheetIntegrationCapability } from "../plugins/styles";
import { LitElement, css, html, nothing } from "lit";
import { customElement, property } from "lit/decorators.js";
import type { SessionToolInfo } from "../api";
import "./ModalSurface";
import { uiDialogStyles, uiSelectionStyles } from "./ui/dialogStyles";

@customElement("session-tools-dialog")
export class SessionToolsDialog extends LitElement {
  constructor() {
    super();
    stylesheetIntegrationCapability.createController(this);
    new LocalizationController(this);
  }

  @property({ attribute: false }) tools: SessionToolInfo[] = [];
  /** A tool change is in flight; switches stay disabled until the host applies it. */
  @property({ type: Boolean }) pending = false;
  @property({ attribute: false }) error?: string;
  @property({ attribute: false }) onToggle?: (name: string, active: boolean) => Promise<void> | void;
  @property({ attribute: false }) onCancel?: () => void;

  override render() {
    return html`
      <modal-surface
        .onClose=${() => this.onCancel?.()}
        .initialFocus=${".options"}
        .label=${messages.t("title")}
      >
        <header class="ui-dialog-header">
          <strong class="ui-dialog-title">${messages.t("title")}</strong>
          <button class="ui-button ui-button--icon" aria-label=${messages.t("close")} @click=${() => this.onCancel?.()}>×</button>
        </header>
        <p class="tools-description">${messages.t("description")}</p>
        ${this.error === undefined || this.error === "" ? nothing : html`<div class="tools-error" role="alert">${messages.t("failed", { error: this.error })}</div>`}
        <div class="options ui-selection-list" role="list" tabindex="0" aria-busy=${this.pending ? "true" : "false"}>
          ${this.tools.map((tool) => this.renderTool(tool))}
          ${this.tools.length === 0 ? html`<div class="empty ui-dialog-empty">${messages.t("empty")}</div>` : null}
        </div>
      </modal-surface>
    `;
  }

  private renderTool(tool: SessionToolInfo) {
    return html`
      <div class="tool-row ui-selection-row" role="listitem">
        <div class="tool-text">
          <span class="tool-name">${tool.name}</span>
          ${tool.description === "" ? nothing : html`<small class="ui-selection-detail">${tool.description}</small>`}
          ${tool.available && tool.defaultDisabled ? html`<small class="tool-unavailable">${messages.t("defaultOff")}</small>` : nothing}
          ${tool.available ? nothing : html`<small class="tool-unavailable">${tool.wanted ? messages.t("wanted") : messages.t("unavailable")}</small>`}
        </div>
        <label class="tool-switch">
          <input
            type="checkbox"
            role="switch"
            aria-label=${tool.name}
            .checked=${tool.available ? tool.active : tool.wanted}
            ?disabled=${this.pending}
            @change=${(event: Event) => { this.handleToggle(event, tool); }}
          />
          <span class="tool-switch-track" aria-hidden="true"></span>
        </label>
      </div>
    `;
  }

  private handleToggle(event: Event, tool: SessionToolInfo): void {
    const input = event.currentTarget instanceof HTMLInputElement ? event.currentTarget : undefined;
    if (input === undefined) return;
    const checked = input.checked;
    // Controlled: the switch tracks the host's tool state, not the click.
    input.checked = tool.available ? tool.active : tool.wanted;
    void this.onToggle?.(tool.name, checked);
  }

  static override styles = [
    uiDialogStyles,
    uiSelectionStyles,
    css`
      .tools-description { margin: 0; padding: 10px 16px; color: var(--pi-muted); font-size: 12px; line-height: 18px; }
      .tools-error { margin: 0 16px 8px; color: var(--pi-danger); font-size: 12px; line-height: 18px; overflow-wrap: anywhere; }
      .tool-row { align-items: center; gap: 12px; padding: 8px 16px; }
      .tool-text { flex: 1 1 auto; min-width: 0; }
      .tool-name { display: block; font-family: var(--pi-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); font-size: 13px; overflow-wrap: anywhere; }
      .tool-unavailable { display: block; margin-top: 4px; color: var(--pi-muted); font-size: 12px; line-height: 18px; }
      .tool-switch { position: relative; flex: 0 0 auto; width: 36px; height: 20px; }
      .tool-switch input { position: absolute; inset: 0; z-index: 1; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer; }
      .tool-switch input:disabled { cursor: not-allowed; }
      .tool-switch-track { position: absolute; inset: 0; border-radius: 999px; background: var(--pi-border); transition: background 0.15s ease; }
      .tool-switch-track::after { content: ""; position: absolute; top: 2px; left: 2px; width: 16px; height: 16px; border-radius: 50%; background: var(--pi-bg); transition: transform 0.15s ease; }
      .tool-switch input:checked + .tool-switch-track { background: var(--pi-accent); }
      .tool-switch input:checked + .tool-switch-track::after { transform: translateX(16px); }
      .tool-switch input:focus-visible + .tool-switch-track { outline: 2px solid var(--pi-accent); outline-offset: 2px; }
      .tool-switch input:disabled + .tool-switch-track { opacity: 0.5; }
    `,
  ];
}
