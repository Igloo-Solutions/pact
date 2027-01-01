import { expect, test } from "@playwright/test";

const password = process.env.PACT_FIXTURE_PASSWORD;
test.skip(!password, "Set the isolated synthetic fixture password");

test("each person chooses their own emails from the account menu, and the choice sticks", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Email", { exact: true }).fill("reader@synthetic.invalid");
    await page.getByLabel("Password", { exact: true }).fill(password!);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
    await expect(page).toHaveURL("/");

    await page.locator("main").filter({ visible: true }).waitFor();
    await page.getByLabel(/Account menu for/).filter({ visible: true }).click();
    await page.getByRole("link", { name: "Notification settings", exact: true }).click();
    await expect(page).toHaveURL("/account/notifications");
    await expect(page.getByRole("heading", { name: "In the app" })).toBeVisible();
    const email = page.getByRole("region", { name: "Email", exact: true });
    await expect(email).toBeVisible();
    await page.goto("/account/email");
    await expect(page).toHaveURL("/account/notifications#email");
    await expect(email).toBeInViewport();

    // Everyone starts with the daily summary only and turns on what else they want.
    const mentions = email.getByRole("checkbox", { name: /@mentions/ });
    const digest = email.getByRole("checkbox", { name: /Daily summary/ });
    await expect(digest).toBeChecked();
    await expect(mentions).not.toBeChecked();
    await mentions.check();
    await expect(email.getByText("Saved")).toBeVisible();
    await page.reload();
    await expect(email.getByRole("checkbox", { name: /@mentions/ })).toBeChecked();

    // The master switch turns every choice off at once without forgetting them.
    await email.getByRole("switch", { name: /Email me about my work/ }).uncheck();
    await expect(email.getByText("Saved")).toBeVisible();
    await expect(email.getByRole("checkbox", { name: /Daily summary/ })).toBeDisabled();
    await email.getByRole("switch", { name: /Email me about my work/ }).check();
    await expect(email.getByText("Saved")).toBeVisible();
    await expect(email.getByRole("checkbox", { name: /@mentions/ })).toBeChecked();
    await email.getByRole("checkbox", { name: /@mentions/ }).uncheck();
    await expect(email.getByText("Saved")).toBeVisible();
});
