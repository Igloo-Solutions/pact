import sanitizeHtml from "sanitize-html";
import { marked } from "marked";

// Markdown can resume a numbered workflow after a heading with <ol start="5">.
const markdownAttributes = { ...sanitizeHtml.defaults.allowedAttributes, ol: ["start"] };

/** Stored markdown as safe HTML. Everything a reader sees on a page goes through here, never
 *  through the raw text: a document should read as a document, not as its source. */
export const renderMarkdown = (markdown: string): string => sanitizeHtml(marked.parse(markdown, { async: false, gfm: true }) as string, {
    allowedAttributes: markdownAttributes,
});

/** The same rendering, plus the two tags a redlined document needs: wording that goes and wording
 *  that arrives, marked inside the sentence they belong to. */
export const renderRedline = (markdown: string): string => sanitizeHtml(marked.parse(markdown, { async: false, gfm: true }) as string, {
    allowedTags: [...sanitizeHtml.defaults.allowedTags, "ins", "del"],
    allowedAttributes: { ...markdownAttributes, ins: ["class"], del: ["class"], span: ["class"] },
});
