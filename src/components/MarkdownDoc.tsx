import { renderMarkdown } from "@/lib/markdown-html";
import { splitPocEmbeds } from "@/lib/poc-embeds";
import { PocEmbed } from "@/components/pact/PocEmbed";
import { splitArchitecture } from "@/lib/architecture-block";

type Part = ReturnType<typeof splitPocEmbeds>[number] | ReturnType<typeof splitArchitecture>[number];

export function MarkdownDoc({ markdown }: { markdown: string }) {
    const parts = splitPocEmbeds(markdown).flatMap<Part>(part => "embed" in part ? [part] : splitArchitecture(part.markdown));
    // Without an embedded POC the markup is exactly the rendered markdown, as it always was.
    if (!parts.some(part => !("markdown" in part))) return <article className="wiki-prose" dangerouslySetInnerHTML={{ __html: renderMarkdown(markdown) }} />;
    return <article className="wiki-prose">{parts.map((part, index) => "embed" in part
        ? <PocEmbed key={index} {...part.embed} />
        : "architecture" in part ? <aside key={index} className="arch-embed"><p>This document holds an architecture map. The project&apos;s map is on <a href="/architecture">the Architecture page</a>.</p><details><summary>Show the map as written</summary><pre>{part.architecture}</pre></details></aside>
        : <div key={index} style={{ display: "contents" }} dangerouslySetInnerHTML={{ __html: renderMarkdown(part.markdown) }} />)}</article>;
}
