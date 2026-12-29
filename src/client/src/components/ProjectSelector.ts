import { LocalizationController, localization } from "../localization/browser";
import { stylesheetIntegrationCapability } from "../plugins/styles";
import { LitElement, html, type TemplateResult } from "lit";
import { customElement, property } from "lit/decorators.js";
import type { Project } from "../api";
import type { KeyboardNavigableSection } from "./navigationFocus";
import definitions from "./folderNavigation.messages";
import { projectWorkspaceMessages } from "../projectWorkspaceMessages";
import "./SelectorControl";
import type { SelectorControl } from "./SelectorControl";

const messages = localization.registerMessages("core.folderNavigation.project", definitions);

/**
 * The selected session's project, as a control rather than a list. The route
 * owns the selection, so this widget renders a projection of it and reports a
 * choice; it never keeps an authoritative value of its own.
 */
@customElement("project-selector")
export class ProjectSelector extends LitElement implements KeyboardNavigableSection {
  constructor() {
    super();
    stylesheetIntegrationCapability.createController(this);
    new LocalizationController(this);
  }

  @property({ attribute: false }) projects: Project[] = [];
  @property({ attribute: false }) selected?: Project;
  @property({ type: Boolean }) loading = false;
  @property({ attribute: false }) onSelect?: (project: Project) => void | Promise<void>;
  @property({ attribute: false }) onProjectSettings?: (project: Project) => void;
  @property({ attribute: false }) onFocusNextSection?: () => void | Promise<void>;
  @property({ attribute: false }) onCancelKeyboardNavigation?: () => void | Promise<void>;

  async focusSelectedOrFirst(): Promise<boolean> {
    await this.updateComplete;
    const control = this.renderRoot.querySelector<SelectorControl>("selector-control");
    if (control === null) return false;
    return await control.focusSelectedOrFirst();
  }

  /** Project settings lived in the project list's row menu; the selector keeps the entry point. */
  private renderSettingsAction(): TemplateResult | undefined {
    const project = this.selected;
    if (project === undefined || this.onProjectSettings === undefined) return undefined;
    const label = projectWorkspaceMessages.t("projectSettingsAction");
    return html`<button type="button" class="frame-action" title=${label} aria-label=${label} @click=${() => { this.onProjectSettings?.(project); }}>⚙</button>`;
  }

  override render(): TemplateResult {
    return html`
      <selector-control
        .label=${messages.t("projects")}
        .accessibleName=${messages.t("selectProject")}
        .primary=${this.selected?.name ?? ""}
        .secondary=${this.selected?.path}
        .options=${this.projects.map((project) => ({ id: project.id, label: project.name, detail: project.path }))}
        .selectedId=${this.selected?.id}
        .loading=${this.loading}
        .action=${this.renderSettingsAction()}
        .onChoose=${(id: string) => { const project = this.projects.find((candidate) => candidate.id === id); if (project !== undefined) void this.onSelect?.(project); }}
        .onFocusNextSection=${this.onFocusNextSection}
      ></selector-control>
    `;
  }
}
