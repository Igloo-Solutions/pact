/** What a new password must look like, shared by the forms and the server. Existing shorter passwords keep
 *  working until they are changed. */
export const PASSWORD_MIN_LENGTH = 12;
export const PASSWORD_MAX_LENGTH = 128;

export function validatePassword(password: unknown): string | null {
    if (typeof password !== "string" || !password) return "A password is required";
    if (password.length < PASSWORD_MIN_LENGTH) return `Passwords need at least ${PASSWORD_MIN_LENGTH} characters`;
    if (password.length > PASSWORD_MAX_LENGTH) return `Passwords can have at most ${PASSWORD_MAX_LENGTH} characters`;
    return null;
}
