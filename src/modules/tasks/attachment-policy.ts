/** Shared by the file picker, HTTP transfer route and attachment service. */
export const MAX_FILE_ATTACHMENT = 10 * 1024 * 1024;
export const MAX_ZIP_ATTACHMENT = 50 * 1024 * 1024;
export const ATTACHMENT_ACCEPT = "image/png,image/jpeg,image/gif,image/webp,image/svg+xml,application/pdf,text/plain,text/markdown,text/csv,application/json,.zip,application/zip,application/x-zip-compressed";
export function attachmentType(contentType: string, name: string) {
    const type = contentType.split(";")[0].trim().toLowerCase();
    if (type === "application/x-zip-compressed" || ((!type || type === "application/octet-stream") && /\.zip$/i.test(name))) return "application/zip";
    return type;
}
export const attachmentLimit = (type: string) => type === "application/zip" ? MAX_ZIP_ATTACHMENT : MAX_FILE_ATTACHMENT;
export const attachmentLimitMessage = (type: string) => type === "application/zip" ? "ZIP attachments are limited to 50 MiB" : "Other attachments are limited to 10 MiB";
