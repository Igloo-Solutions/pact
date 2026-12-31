import { after } from "next/server";
import { publicOrigin } from "@/lib/env";
import { HttpError } from "@/lib/errors";
import { emailConfigured, sendEmail } from "@/lib/email";
import { renderEmail } from "@/lib/email-template";
import { findGlobal } from "@/modules/site-globals/repository";
import { resetAttempts, take } from "@/modules/accounts/attempts";
import { beginPasswordReset } from "@/modules/accounts/sessions";
import { callerFrom, errorsResponse, noStore, readJson } from "../http";
import { outsideProxy } from "@/lib/route-policy";
import { assertNotForeignOrigin } from "@/lib/security";

export const dynamic = "force-dynamic";

async function sendRecoveryLink(email: string) {
    const reset = await beginPasswordReset(email);
    if (!reset) return;
    const origin = publicOrigin(), link = `${origin}/admin/reset/${reset.token}`;
    const siteName = String((await findGlobal("site-settings")).siteName || "PACT");
    const { html, text } = renderEmail({
        siteName, origin, preview: "Use this link within an hour to choose a new password.", heading: "Reset your password",
        intro: "Someone, hopefully you, asked to reset the password for this account. The link works once and expires in an hour. If you did not ask, ignore this email and your password stays the same.",
        button: { label: "Choose a new password", url: link },
        reason: "a password reset was requested for your account", settingsUrl: `${origin}/account/email`,
    });
    await sendEmail({ to: reset.user.email, subject: `Reset your ${siteName} password`, html, text, headers: { "Auto-Submitted": "auto-generated" } });
}

/** Start password recovery. The reply, and the time it takes, are the same whether or not the address has an
 *  account, so the lookup and the email come after it. Delivery needs the SMTP settings and
 *  `PACT_EMAIL_ENABLED=true` (or `PACT_EXTERNAL_EFFECTS_ENABLED=true`); without them everyone is told to ask
 *  an administrator, and the reset link is never printed anywhere. */
async function handlePost(request: Request) {
    const headers = noStore();
    try {
        assertNotForeignOrigin(request.headers);
        const body = await readJson(request);
        const email = typeof body.email === "string" ? body.email.toLowerCase().trim() : "";
        if (!email) throw new HttpError(400, "VALIDATION_ERROR", "Missing email.");
        if (!emailConfigured()) throw new HttpError(503, "DEPENDENCY_UNAVAILABLE", "This workspace does not send email. Ask a workspace administrator for a recovery link.");
        await take(resetAttempts(email, callerFrom(request).address), wait => `Too many recovery emails were requested. Use the newest one you received, or try again in ${wait}.`);
        after(async () => {
            try { await sendRecoveryLink(email); }
            catch { console.error(JSON.stringify({ event: "accounts.recovery_email_failed", correlationId: crypto.randomUUID() })); }
        });
        return Response.json({ message: "Success" }, { headers });
    } catch (error) {
        return errorsResponse(error, headers);
    }
}

export const POST = outsideProxy(handlePost);
