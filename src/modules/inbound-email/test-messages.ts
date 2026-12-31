import { readFileSync } from "node:fs";

/** Synthetic messages for intake tests. Every address is under a reserved example domain. */
export const fixture = (name: string) => readFileSync(new URL(`./fixtures/${name}.eml`, import.meta.url));

export type MessageParts = { from?: string; to?: string; subject?: string; messageId?: string | null; headers?: Record<string, string>; body?: string; attachments?: { name: string; type: string; bytes: Buffer }[] };
/** A small RFC 822 message. A unique Message-ID is added unless one is given; pass null to send none. */
export function message(parts: MessageParts = {}): Buffer {
    const id = parts.messageId === undefined ? `<${crypto.randomUUID()}@synthetic.example>` : parts.messageId;
    const head = [
        `From: ${parts.from ?? "Casey Sender <casey@customer.example>"}`,
        `To: ${parts.to ?? "support@intake.example"}`,
        `Subject: ${parts.subject ?? "A synthetic message"}`,
        "Date: Tue, 13 Oct 2026 09:00:00 +0000",
        ...(id ? [`Message-ID: ${id}`] : []),
        ...Object.entries(parts.headers ?? {}).map(([name, value]) => `${name}: ${value}`),
        "MIME-Version: 1.0",
    ];
    const body = parts.body ?? "Synthetic body.";
    if (!parts.attachments?.length) return Buffer.from([...head, "Content-Type: text/plain; charset=UTF-8", "", body, ""].join("\r\n"));
    const boundary = "synthetic-boundary";
    const sections = [`--${boundary}`, "Content-Type: text/plain; charset=UTF-8", "", body,
        ...parts.attachments.flatMap(file => [`--${boundary}`, `Content-Type: ${file.type}; name="${file.name}"`, `Content-Disposition: attachment; filename="${file.name}"`, "Content-Transfer-Encoding: base64", "", file.bytes.toString("base64").replace(/(.{76})/g, "$1\r\n")]),
        `--${boundary}--`, ""];
    return Buffer.from([...head, `Content-Type: multipart/mixed; boundary="${boundary}"`, "", ...sections].join("\r\n"));
}
