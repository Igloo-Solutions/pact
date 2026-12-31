/** Extract unique lowercase @handles from a comment body. Email addresses and mid-word @ signs are ignored. */
const mentionPattern = /(^|[^\w@.-])@([a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?)(?![\w-])(?![\w.-]*@)/gi;
/** The markdown form some clients write: [alex](alex) or [@alex](alex), where the target is the bare handle named by the text. */
const linkedMentionPattern = /\[@?([a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?)\]\(([a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?)\)/gi;
export function parseMentions(body: string): string[] {
    const handles = new Set<string>();
    for (const match of body.matchAll(mentionPattern)) handles.add(match[2].toLowerCase());
    for (const match of body.matchAll(linkedMentionPattern)) if (match[1].toLowerCase() === match[2].toLowerCase()) handles.add(match[2].toLowerCase());
    return [...handles];
}
