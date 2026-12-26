import { localization, LocalizationController } from "../localization/browser";
import { stylesheetIntegrationCapability } from "../plugins/styles";
import { LitElement, css, html, type TemplateResult } from "lit";
import { customElement, property } from "lit/decorators.js";
import type { MoveSessionTarget } from "../moveSessionTargets";
import definitions from "./moveSession.messages";
import "./ModalSurface";
import { uiDialogStyles, uiSelectionStyles } from "./ui/dialogStyles";

export const moveSessionMessages = localization.registerMessages("core.moveSession", definitions);
const messages = moveSessionMessages;

/**
 * Picks where a session should move to.
 *
 * The dialog only chooses a target: the move call and the navigation afterwards
 * belong to the app shell, which owns the workspace list and the selection.
 * Rows are supplied rather than derived here, so the dialog stays a list.
 */
@customElement("move-session-dialog")
export class MoveSessionDialog extends LitElement {
  constructor() {
    super();
    stylesheetIntegrationCapability.createController(this);
    new LocalizationController(this);
  }

  /** Targets in display order: each project's own workspace, then its others. */
  @property({ attribute: false }) targets: readonly MoveSessionTarget[] = [];
  @property({ type: Boolean }) loading = false;
  @property({ type: Boolean }) busy = false;
  @property({ type: String }) error = "";
  @property({ attribute: false }) onChoose?: (target: MoveSessionTarget) => void;
  @property({ attribute: false }) onClose?: () => void;

  override render(): TemplateResult {
    const offered = this.targets.filter((target) => !target.current);
    return html`
      <modal-surface
        .onClose=${() => this.onClose?.()}
        .busy=${this.busy}
        .initialFocus=${"button[data-move-target]"}
        .label=${messages.t("title")}
      >
        <header class="ui-dialog-header">
          <strong class="ui-dialog-title">${messages.t("title")}</strong>
          <button class="ui-button ui-button--icon" type="button" ?disabled=${this.busy} @click=${() => { this.onClose?.(); }} aria-label=${messages.t("cancel")}>×</button>
        </header>
        <div class="body ui-dialog-body">
          <small class="hint">${messages.t("lead")}</small>
          <div class="ui-selection-list">
            ${this.targets.map((target) => this.renderTarget(target))}
          </div>
          ${this.loading ? html`<div class="hint" role="status">${messages.t("loadingTargets")}</div>` : null}
          ${!this.loading && offered.length === 0 ? html`<div class="hint">${messages.t("noTargets")}</div>` : null}
          ${this.busy ? html`<div class="hint" role="status">${messages.t("moving")}</div>` : null}
          ${this.error === "" ? null : html`<div class="form-error ui-form-error" role="alert">${messages.t("moveError", { error: this.error })}</div>`}
        </div>
        <footer class="ui-dialog-footer">
          <button class="ui-button" type="button" ?disabled=${this.busy} @click=${() => { this.onClose?.(); }}>${messages.t("close")}</button>
        </footer>
      </modal-surface>
    `;
  }

  private renderTarget(target: MoveSessionTarget): TemplateResult {
    const workspace = target.workspaceLabel;
    const label = workspace === undefined ? target.project.name : `${target.project.name} · ${workspace}`;
    const title = workspace === undefined
      ? messages.t("targetTitle", { project: target.project.name })
      : messages.t("workspaceTargetTitle", { project: target.project.name, workspace });
    return html`
      <button
        class=${`ui-button ui-selection-option${workspace === undefined ? "" : " workspace"}`}
        type="button"
        ?data-move-target=${!target.current}
        title=${title}
        ?disabled=${this.busy || target.current}
        @click=${() => { if (!target.current) this.onChoose?.(target); }}
      >
        <bdi dir="ltr">${label}</bdi>
        <small class="path" dir="ltr">${target.cwd}</small>
        ${target.current ? html`<small class="current">${messages.t("currentTarget")}</small>` : null}
      </button>
    `;
  }

  static override styles = [uiDialogStyles, uiSelectionStyles, css`
    :host { --ui-dialog-max-height: 620px; }
    .ui-selection-option { display: grid; grid-template-columns: 1fr; gap: 2px; text-align: left; }
    .ui-selection-option .path { color: var(--pi-muted); font: 12px var(--pi-mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .ui-selection-option .current { color: var(--pi-muted); }
    /* A worktree belongs to the project above it, so it reads as nested: inset,
       with a guide rule on the left. Its bottom separator stops at the indent,
       the way a child's edge stops at its parent's in a file tree. */
    .ui-selection-option.workspace { margin-left: 18px; width: calc(100% - 18px); border-left: 2px solid var(--pi-border, rgba(127, 127, 127, 0.35)); }
    /* Tall enough for the common case (a handful of projects) so the last row is
       not cut in half by the scroll edge; short viewports still scroll. */
    .ui-selection-list { max-height: min(480px, 55vh); overflow-y: auto; }
    .hint { color: var(--pi-muted); }
    .form-error { color: var(--pi-danger, #c0392b); }
  `];
}
