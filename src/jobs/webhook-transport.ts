import { lookup } from "node:dns/promises";
import { request as httpsRequest } from "node:https";
import { request as httpRequest } from "node:http";
import { BlockList, isIP, type LookupFunction } from "node:net";

const privateRanges = new BlockList(), reserved = new BlockList(), publicV6 = new BlockList();
for (const [address, prefix] of [["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["172.16.0.0", 12], ["192.168.0.0", 16]] as const) privateRanges.addSubnet(address, prefix, "ipv4");
privateRanges.addSubnet("fc00::", 7, "ipv6"); privateRanges.addAddress("::1", "ipv6");
for (const [address, prefix] of [["0.0.0.0", 8], ["169.254.0.0", 16], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.88.99.0", 24], ["198.18.0.0", 15], ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 3]] as const) reserved.addSubnet(address, prefix, "ipv4");
publicV6.addSubnet("2000::", 3, "ipv6");
for (const [address, prefix] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) reserved.addSubnet(address, prefix, "ipv6");
// Cloud metadata endpoints outside the IPv4 link-local range stay forbidden even
// when an operator approves an internal receiver (AWS, Google Cloud, Alibaba).
reserved.addAddress("fd00:ec2::254", "ipv6");
reserved.addAddress("fd20:ce::254", "ipv6");
reserved.addAddress("100.100.100.200", "ipv4");

const origins = (value: string | undefined) => (value ?? "").split(",").map(value => value.trim()).filter(Boolean);
export function webhookAddressAllowed(address: string, allowPrivate: boolean) {
    const version = isIP(address), family = version === 4 ? "ipv4" : "ipv6";
    if (!version || reserved.check(address, family)) return false;
    if (privateRanges.check(address, family)) return allowPrivate;
    return version === 4 || publicV6.check(address, "ipv6");
}

export function webhookDestination(value: string) {
    const url = new URL(value), privateAllowed = origins(process.env.PACT_WEBHOOK_PRIVATE_ORIGINS).includes(url.origin);
    const allowlist = origins(process.env.PACT_WEBHOOK_ALLOWED_ORIGINS);
    if (url.username || url.password || url.hash ||
        (url.protocol !== "https:" && !(url.protocol === "http:" && privateAllowed && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) ||
        (allowlist.length && !allowlist.includes(url.origin))) throw new Error("Webhook origin is not permitted");
    const hostname = url.hostname.replace(/^\[|\]$/g, "");
    if (isIP(hostname) && !webhookAddressAllowed(hostname, privateAllowed)) throw new Error("Webhook address is not permitted");
    return { url, privateAllowed };
}

/** The socket receives only an address validated by this lookup; no second DNS lookup. */
export function webhookLookup(allowPrivate: boolean, resolve = lookup): LookupFunction {
    return (hostname, options, callback) => {
        resolve(hostname, { all: true }).then(addresses => {
            if (!addresses.length || addresses.some(item => !webhookAddressAllowed(item.address, allowPrivate))) return callback(new Error("Webhook address is not permitted"), "");
            const address = addresses[0];
            callback(null, options.all ? [address] : address.address, address.family);
        }, () => callback(new Error("Webhook DNS lookup failed"), ""));
    };
}

export type WebhookTransport = (url: string, init: RequestInit) => Promise<{ ok: boolean; status: number }>;
export const postWebhook: WebhookTransport = async (value, init) => {
    const { url, privateAllowed } = webhookDestination(value);
    if (init.method !== "POST" || typeof init.body !== "string") throw new Error("Invalid webhook request");
    const send = url.protocol === "https:" ? httpsRequest : httpRequest;
    return new Promise((resolve, reject) => {
        const request = send(url, { method: "POST", agent: false, lookup: webhookLookup(privateAllowed),
            headers: Object.fromEntries(new Headers(init.headers)), maxHeaderSize: 16384,
            signal: init.signal ?? AbortSignal.timeout(10000) }, response => {
            const status = response.statusCode ?? 502;
            response.destroy(); // No response body is needed; redirects are never followed.
            resolve({ ok: status >= 200 && status < 300, status });
        });
        request.on("error", () => reject(new Error("Webhook destination unavailable or blocked")));
        request.end(init.body);
    });
};
