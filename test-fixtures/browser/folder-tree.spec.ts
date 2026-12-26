import { expect, test } from "@playwright/test";

/**
 * Layout regression guard: the tree is a list inside the navigation panel.
 * A host rule borrowed from a dialog stylesheet once made it a fixed
 * full-panel overlay, which covered the selectors and stopped the list from
 * scrolling. Unit tests cannot see layout, so this stays a browser test.
 */
test("the folder tree lays out under the selectors and scrolls internally", async ({ page }) => {
  await page.goto("/folder-tree.html");
  await page.waitForSelector("body[data-ready=true]");

  const layout = await page.evaluate(() => {
    const panel = document.querySelector("app-navigation-panel");
    if (panel === null) throw new Error("Missing navigation panel");
    const root = panel.shadowRoot;
    if (root === null) throw new Error("Missing navigation panel root");
    const tree = root.querySelector("session-folder-tree");
    if (tree === null) throw new Error("Missing folder tree");
    const list = tree.shadowRoot?.querySelector(".list-body");
    if (!(list instanceof HTMLElement)) throw new Error("Missing list body");
    const selectors = [...root.querySelectorAll("project-selector, workspace-selector")];
    return {
      treePosition: getComputedStyle(tree).position,
      treeTop: tree.getBoundingClientRect().top,
      treeHeight: tree.getBoundingClientRect().height,
      panelHeight: panel.getBoundingClientRect().height,
      selectorsBottom: Math.max(...selectors.map((element) => element.getBoundingClientRect().bottom)),
      scrollable: list.scrollHeight > list.clientHeight,
      overflows: list.scrollHeight > list.clientHeight,
    };
  });

  expect(layout.treePosition).toBe("static");
  expect(layout.treeTop).toBeGreaterThanOrEqual(layout.selectorsBottom);
  expect(layout.treeHeight).toBeLessThanOrEqual(layout.panelHeight);
  expect(layout.scrollable).toBe(true);

  const scrolled = await page.evaluate(() => {
    const tree = document.querySelector("app-navigation-panel")?.shadowRoot?.querySelector("session-folder-tree");
    const list = tree?.shadowRoot?.querySelector(".list-body");
    if (!(list instanceof HTMLElement)) throw new Error("Missing list body");
    list.scrollTop = 200;
    return list.scrollTop;
  });
  expect(scrolled).toBeGreaterThan(0);

  const filterLabel = page.locator("app-navigation-panel session-folder-tree .tree-filter span");
  await expect(filterLabel).toHaveCSS("text-transform", "none");
  await expect(filterLabel).toHaveCSS("font-weight", "400");

  await expect(page.locator("app-navigation-panel session-folder-tree .tree-search-input")).toBeVisible();
  await expect(page.locator("app-navigation-panel session-folder-tree .tree-density-toggle")).toBeVisible();
  await expect(page.locator("app-navigation-panel session-folder-tree .tree-collapse-toggle")).toBeVisible();
  const toolbarAlignment = await page.evaluate(() => {
    const tree = document.querySelector("app-navigation-panel")?.shadowRoot?.querySelector("session-folder-tree");
    const newFolder = tree?.shadowRoot?.querySelector<HTMLElement>(".tree-new-folder");
    const density = tree?.shadowRoot?.querySelector<HTMLElement>(".tree-density-toggle");
    if (newFolder === null || newFolder === undefined || density === null || density === undefined) throw new Error("Missing toolbar buttons");
    return {
      newFolderLeft: newFolder.getBoundingClientRect().left,
      densityLeft: density.getBoundingClientRect().left,
      densityBorder: getComputedStyle(density).borderInlineStartWidth,
    };
  });
  expect(toolbarAlignment.densityLeft).toBe(toolbarAlignment.newFolderLeft);
  expect(toolbarAlignment.densityBorder).toBe("1px");
  await expect(page.locator("app-navigation-panel session-folder-tree .attention-row")).toHaveCount(1);
  await expect(page.locator("app-navigation-panel session-folder-tree .attention-row .attention-badge.unread")).toHaveText("1");
  await expect(page.locator("app-navigation-panel session-folder-tree .attention-row .attention-badge.busy")).toHaveText("1");
  await expect(page.locator("app-navigation-panel session-folder-tree .attention-row .attention-badge.needs-attention")).toHaveText("1");
  const badgeColours = await page.evaluate(() => {
    const tree = document.querySelector("app-navigation-panel")?.shadowRoot?.querySelector("session-folder-tree");
    const root = tree?.shadowRoot;
    const badge = (selector: string) => root?.querySelector<HTMLElement>(selector);
    const dot = (selector: string) => root?.querySelector<HTMLElement>(selector);
    return {
      unreadBadge: badge(".attention-row .attention-badge.unread") === null ? null : getComputedStyle(badge(".attention-row .attention-badge.unread")!).color,
      unreadDot: dot('.session-row[data-session-id="s1"] .activity-indicator') === null ? null : getComputedStyle(dot('.session-row[data-session-id="s1"] .activity-indicator')!).backgroundColor,
      busyBadge: badge(".attention-row .attention-badge.busy") === null ? null : getComputedStyle(badge(".attention-row .attention-badge.busy")!).color,
      busyDot: dot('.session-row[data-session-id="s2"] .activity-indicator') === null ? null : getComputedStyle(dot('.session-row[data-session-id="s2"] .activity-indicator')!).backgroundColor,
      attentionBadge: badge(".attention-row .attention-badge.needs-attention") === null ? null : getComputedStyle(badge(".attention-row .attention-badge.needs-attention")!).color,
      attentionDot: dot('.session-row[data-session-id="s3"] .activity-indicator') === null ? null : getComputedStyle(dot('.session-row[data-session-id="s3"] .activity-indicator')!).borderTopColor,
    };
  });
  expect(badgeColours.unreadBadge).toBe(badgeColours.unreadDot);
  expect(badgeColours.busyBadge).toBe(badgeColours.busyDot);
  expect(badgeColours.attentionBadge).toBe(badgeColours.attentionDot);
  await expect(page.locator("app-navigation-panel session-folder-tree .section-unread-count")).toHaveCount(0);
  // The section toggle uses the same border-triangle primitive as folder rows.
  const sectionChevron = await page.evaluate(() => {
    const tree = document.querySelector("app-navigation-panel")?.shadowRoot?.querySelector("session-folder-tree");
    const indicator = tree?.shadowRoot?.querySelector(".section-heading .ui-disclosure-indicator");
    if (!(indicator instanceof Element)) throw new Error("Missing section disclosure");
    const style = getComputedStyle(indicator, "::before");
    return { content: style.content, inlineStart: style.borderInlineStartWidth, blockStart: style.borderBlockStartWidth };
  });
  expect(sectionChevron.content).not.toBe("none");
  expect(sectionChevron.blockStart).toBe("5px");
  expect(sectionChevron.inlineStart).toBe("4px");

  const trigger = page.locator("app-navigation-panel project-selector .selector-trigger");
  await expect(trigger).toContainText("pi-web");
  await expect(trigger.locator(".activity-indicator.terminal")).toBeVisible();
  await trigger.click();
  await expect(page.locator("app-navigation-panel project-selector [role=option]")).toHaveCount(1);
  await expect(page.locator("app-navigation-panel project-selector [role=option] .activity-indicator.terminal")).toBeVisible();
  const focused = await page.evaluate(() => {
    const button = document.querySelector("app-navigation-panel")?.shadowRoot?.querySelector("project-selector")?.shadowRoot?.querySelector("selector-control")?.shadowRoot?.querySelector(".selector-trigger");
    return button?.matches(":focus") === true;
  });
  expect(focused).toBe(true);

  await page.locator("app-navigation-panel session-folder-tree .session-row").first().click();
  await expect.poll(() => page.evaluate(() => document.body.dataset["selected"])).toBeTruthy();
});

test("a parent session nests its children and discloses them from its own row", async ({ page }) => {
  await page.goto("/folder-tree.html");
  await page.waitForSelector("body[data-ready=true]");

  const tree = page.locator("app-navigation-panel session-folder-tree");
  const parent = tree.locator('.session-row[data-session-id="parent"]');
  await expect(parent).toHaveCount(1);
  await expect(parent.locator(".session-disclosure")).toHaveAttribute("aria-expanded", "true");
  // The tree reuses the transcript disclosure primitive: the expander is a
  // border triangle from the base theme, not a glyph of its own.
  const readExpander = () => parent.locator(".session-disclosure").evaluate((element) => {
    const style = getComputedStyle(element, "::before");
    return {
      content: style.content,
      inlineStart: style.borderInlineStartWidth,
      blockStart: style.borderBlockStartWidth,
    };
  });
  const open = await readExpander();
  expect(open.content).not.toBe("none");
  expect(open.blockStart).toBe("5px");
  expect(open.inlineStart).toBe("4px");
  await expect(tree.locator('.session-row[data-session-id="child-a"]')).toHaveCount(1);
  await expect(tree.locator('.session-row[data-session-id="child-b"]')).toHaveCount(1);
  await expect(parent.locator(".session-subsessions")).toContainText("2 subsessions");

  await parent.locator(".session-disclosure").click();
  await expect(tree.locator('.session-row[data-session-id="child-a"]')).toHaveCount(0);
  await expect(parent.locator(".session-disclosure")).toHaveAttribute("aria-expanded", "false");
  const closed = await readExpander();
  expect(closed.inlineStart).toBe("5px");
  expect(closed.blockStart).toBe("4px");

  await parent.click();
  await expect.poll(() => page.evaluate(() => document.body.dataset["selected"])).toBe("parent");
});

test("keyboard row navigation starts only after the tree has focus", async ({ page }) => {
  await page.goto("/folder-tree.html");
  await page.waitForSelector("body[data-ready=true]");
  const tree = page.locator("app-navigation-panel session-folder-tree");
  const activeId = () => page.evaluate(() => {
    const host = document.querySelector("app-navigation-panel")?.shadowRoot?.querySelector("session-folder-tree");
    const active = host?.shadowRoot?.activeElement as HTMLElement | null;
    return active === null ? null : active.dataset["sessionId"] ?? active.dataset["folderId"] ?? active.dataset["attentionSessionId"] ?? null;
  });
  await page.keyboard.press("ArrowDown");
  expect(await activeId()).toBeNull();
  await tree.locator('.session-row[data-session-id="s0"]').click();
  await expect.poll(activeId).toBe("s0");
  const nextId = await page.evaluate(() => {
    const host = document.querySelector("app-navigation-panel")?.shadowRoot?.querySelector("session-folder-tree");
    const rows = [...(host?.shadowRoot?.querySelectorAll<HTMLElement>(".action-row") ?? [])];
    const index = rows.findIndex((row) => row.dataset["sessionId"] === "s0");
    const next = rows[index + 1];
    return next?.dataset["sessionId"] ?? next?.dataset["folderId"] ?? null;
  });
  await page.keyboard.press("ArrowDown");
  await expect.poll(activeId).toBe(nextId);
});

test("density toggles between two-line and single-line session rows", async ({ page }) => {
  await page.goto("/folder-tree.html");
  await page.waitForSelector("body[data-ready=true]");
  const tree = page.locator("app-navigation-panel session-folder-tree");
  const row = tree.locator('.session-row[data-session-id="s0"]');
  await expect(row.locator(".session-secondary")).toHaveCount(1);
  await expect(row.locator(".session-time")).toHaveCount(1);
  const roomyBox = await row.boundingBox();
  await tree.locator(".tree-density-toggle").click();
  await expect(row).toHaveClass(/compact/);
  await expect(row.locator(".session-secondary")).toHaveCount(0);
  await expect(row.locator(".session-compact-line .session-time")).toHaveCount(1);
  const compactBox = await row.boundingBox();
  if (roomyBox === null || compactBox === null) throw new Error("Missing row boxes");
  expect(compactBox.height).toBeLessThan(roomyBox.height * 0.75);
  const alignment = await row.evaluate((element) => {
    const menu = element.querySelector<HTMLElement>(".action-menu-toggle");
    if (menu === null) throw new Error("Missing row menu toggle");
    const r = element.getBoundingClientRect();
    const m = menu.getBoundingClientRect();
    return { rowCenter: r.top + r.height / 2, menuCenter: m.top + m.height / 2 };
  });
  expect(Math.abs(alignment.rowCenter - alignment.menuCenter)).toBeLessThanOrEqual(1);
  await tree.locator(".tree-density-toggle").click();
  await expect(row.locator(".session-secondary")).toHaveCount(1);
});
