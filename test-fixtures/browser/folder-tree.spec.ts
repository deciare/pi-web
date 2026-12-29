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

  const trigger = page.locator("app-navigation-panel project-selector .selector-trigger");
  await expect(trigger).toContainText("pi-web");
  await trigger.click();
  await expect(page.locator("app-navigation-panel project-selector [role=option]")).toHaveCount(1);
  const focused = await page.evaluate(() => {
    const button = document.querySelector("app-navigation-panel")?.shadowRoot?.querySelector("project-selector")?.shadowRoot?.querySelector("selector-control")?.shadowRoot?.querySelector(".selector-trigger");
    return button?.matches(":focus") === true;
  });
  expect(focused).toBe(true);

  await page.locator("app-navigation-panel session-folder-tree .session-row").first().click();
  await expect.poll(() => page.evaluate(() => document.body.dataset["selected"])).toBeTruthy();
});
