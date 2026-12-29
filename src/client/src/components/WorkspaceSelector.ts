import { LocalizationController, localization } from "../localization/browser";
import { stylesheetIntegrationCapability } from "../plugins/styles";
import { LitElement, html, type TemplateResult } from "lit";
import { customElement, property } from "lit/decorators.js";
import type { Workspace } from "../api";
import type { WorkspaceLabelItem } from "../plugins/types";
import { renderWorkspaceLabelInlineItems } from "./workspaceLabel";
import type { KeyboardNavigableSection } from "./navigationFocus";
import definitions from "./folderNavigation.messages";
import "./SelectorControl";
import type { SelectorControl } from "./SelectorControl";

const messages = localization.registerMessages("core.folderNavigation.workspace", definitions);

/**
 * The workspaces of the selected project, as a control. Selecting one
 * navigates to the most recent session in it, or to the project/workspace with
 * no session when it has none; the route remains the source of truth.
 */
@customElement("workspace-selector")
export class WorkspaceSelector extends LitElement implements KeyboardNavigableSection {
  constructor() {
    super();
    stylesheetIntegrationCapability.createController(this);
    new LocalizationController(this);
  }

  @property({ attribute: false }) workspaces: Workspace[] = [];
  @property({ attribute: false }) selected?: Workspace;
  @property({ type: Boolean }) loading = false;
  /** The same plugin label items the default workspace row shows as its subcaption. */
  @property({ attribute: false }) workspaceLabelItems: (workspace: Workspace) => WorkspaceLabelItem[] = () => [];
  @property({ attribute: false }) onSelect?: (workspace: Workspace) => void | Promise<void>;
  /** The "New worktree" action the workspace list used to offer in its heading. */
  @property({ attribute: false }) createAction?: { title: string; run: () => unknown };
  @property({ attribute: false }) onFocusPreviousSection?: () => void | Promise<void>;
  @property({ attribute: false }) onFocusNextSection?: () => void | Promise<void>;
  @property({ attribute: false }) onCancelKeyboardNavigation?: () => void | Promise<void>;

  private workspaceDetail(workspace: Workspace): TemplateResult | undefined {
    const items = this.workspaceLabelItems(workspace);
    return items.length === 0 ? undefined : html`${renderWorkspaceLabelInlineItems([...items])}`;
  }

  async focusSelectedOrFirst(): Promise<boolean> {
    await this.updateComplete;
    const control = this.renderRoot.querySelector<SelectorControl>("selector-control");
    if (control === null) return false;
    return await control.focusSelectedOrFirst();
  }

  private renderCreateAction(): TemplateResult | undefined {
    const action = this.createAction;
    if (action === undefined) return undefined;
    return html`<button type="button" class="frame-action" title=${action.title} aria-label=${action.title} @click=${() => { void action.run(); }}>+</button>`;
  }

  override render(): TemplateResult {
    return html`
      <selector-control
        .label=${messages.t("workspaces")}
        .accessibleName=${messages.t("selectWorkspace")}
        .primary=${this.selected?.label ?? ""}
        .secondary=${this.selected === undefined ? undefined : this.workspaceDetail(this.selected)}
        .options=${this.workspaces.map((workspace) => ({ id: workspace.id, label: workspace.label, detail: this.workspaceDetail(workspace) }))}
        .selectedId=${this.selected?.id}
        .loading=${this.loading}
        .action=${this.renderCreateAction()}
        .onChoose=${(id: string) => { const workspace = this.workspaces.find((candidate) => candidate.id === id); if (workspace !== undefined) void this.onSelect?.(workspace); }}
        .onFocusPreviousSection=${this.onFocusPreviousSection}
        .onFocusNextSection=${this.onFocusNextSection}
      ></selector-control>
    `;
  }
}
