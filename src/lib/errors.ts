export class HttpError extends Error {
    constructor(
        readonly status: number,
        readonly code: string,
        message: string,
        /** The form field the error is about, so a form can mark it. */
        readonly field?: string,
    ) {
        super(message);
        this.name = "HttpError";
    }
}

export interface AccessWarning {
    allowed: false;
    code: "SECTION_FORBIDDEN" | "SCOPE_FORBIDDEN";
    message: string;
    requiredRole?: string;
    requiredScopes?: string[];
    section?: string;
    ownerHint?: string;
}

export type AccessResult = { allowed: true } | AccessWarning;
