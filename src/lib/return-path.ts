const HERE = "https://pact.invalid";

/** Where to go after signing in: a path in this workspace, or the home page. Browsers drop tabs and line breaks from an
 *  address and read a backslash as a slash, so "/\t/other.site" leaves for another site. Ask the same parser. */
export function safeReturnPath(value: string | null | undefined): string {
    // eslint-disable-next-line no-control-regex
    if (!value?.startsWith("/") || /[\\\u0000-\u001f\u007f]/.test(value)) return "/";
    try { return new URL(value, HERE).origin === HERE ? value : "/"; } catch { return "/"; }
}
