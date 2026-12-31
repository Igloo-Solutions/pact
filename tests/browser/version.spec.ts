import { expect, test, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import { CURRENT_VERSION } from "../../src/modules/releases/catalog";

const password = process.env.PACT_FIXTURE_PASSWORD;
test.skip(!password || process.env.PACT_SYNTHETIC_FIXTURE !== "true", "Set the isolated synthetic fixture password");
const label = new RegExp(`^Version ${CURRENT_VERSION.replaceAll(".", "\\.")}( · build [0-9a-f]{7})?$`);
const signIn = async (page: Page) => {
    await page.goto("/login");
    await page.getByLabel("Email", { exact: true }).fill("reader@synthetic.invalid");
    await page.getByLabel("Password", { exact: true }).fill(password!);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL("/");
};

test("a signed-in member can see the running PACT version and open its changelog", async ({ page }) => {
    await signIn(page);
    const footer = page.locator("footer.workspace-footer");
    await expect(footer.getByRole("link", { name: label })).toBeVisible();
    await page.locator("details.user-menu > summary").click();
    await expect(page.locator(".user-menu-panel").getByRole("link", { name: "Changelog" })).toHaveAttribute("href", "/changelog");
    await footer.getByRole("link", { name: label }).click();
    await expect(page).toHaveURL("/changelog");
    await expect(page.getByText(new RegExp(`This workspace is running version ${CURRENT_VERSION.replaceAll(".", "\\.")}`))).toBeVisible();
    await expect(page.locator(`[id="version-${CURRENT_VERSION}"]`).getByText("Current version", { exact: true })).toBeVisible();

    await page.goto("/about");
    const section = page.getByRole("region", { name: "Version", exact: true });
    await expect(section).toContainText(`This workspace is running PACT version ${CURRENT_VERSION}`);
    await section.getByRole("link", { name: "changelog", exact: true }).click();
    await expect(page).toHaveURL("/changelog");
    await page.goto("/about");
    expect((await new AxeBuilder({ page }).include("main").include("footer").analyze()).violations).toEqual([]);
});

test("the version stays private to signed-in members", async ({ page }) => {
    await page.goto("/about");
    await expect(page).toHaveURL(/\/login\?returnTo=/);
    await expect(page.getByText(`Version ${CURRENT_VERSION}`)).toHaveCount(0);
});
