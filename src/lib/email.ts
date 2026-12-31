import nodemailer from "nodemailer";

export type OutboundEmail = { to: string; subject: string; html: string; text?: string; from?: string; headers?: Record<string, string> };
/** Anything that can hand a message to SMTP; tests pass a fake. */
export type EmailTransport = { sendMail(message: Record<string, unknown>): Promise<unknown>; close?(): void };

export function fromAddress(): string {
    return `"${(process.env.SMTP_FROM_NAME ?? "PACT").replaceAll('"', "'")}" <${process.env.SMTP_FROM_ADDRESS}>`;
}

/** One SMTP transport for a batch of messages. Close it when the batch is done. */
export function openEmailTransport(): EmailTransport {
    if (!emailConfigured()) throw new Error("Email delivery is not configured for this installation");
    // Bounded waits, so a stuck server cannot hold a worker past its delivery lease.
    return nodemailer.createTransport({ url: process.env.SMTP_URL, connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 30_000 } as never);
}

/** SMTP delivery for account recovery and notifications. Sending is an outbound effect: it needs
 *  `SMTP_URL`, `SMTP_FROM_ADDRESS` and a switch; otherwise it fails closed so a restored or test
 *  environment never emails anyone and no reset link is printed as a fallback. Email has its own
 *  switch, `PACT_EMAIL_ENABLED=true`, so an installation can send email without also turning on
 *  webhooks and GitHub effects; `PACT_EXTERNAL_EFFECTS_ENABLED=true` still counts. */
export function emailConfigured(): boolean {
    return (process.env.PACT_EMAIL_ENABLED === "true" || process.env.PACT_EXTERNAL_EFFECTS_ENABLED === "true") && !!process.env.SMTP_URL && !!process.env.SMTP_FROM_ADDRESS;
}

export async function sendEmail(message: OutboundEmail, shared?: EmailTransport): Promise<void> {
    const transport = shared ?? openEmailTransport();
    try {
        await transport.sendMail({ ...message, from: message.from ?? fromAddress() });
    } finally {
        if (!shared) transport.close?.();
    }
}
