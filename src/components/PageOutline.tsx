"use client";
import { useEffect, useState } from "react";
import { List } from "lucide-react";

export function PageOutline() {
    const [headings, setHeadings] = useState<{ id: string; text: string; level: number }[]>([]);
    const [active, setActive] = useState("");
    useEffect(() => {
        const root = document.getElementById("workspace-content");
        if (!root) return;
        let intersection: IntersectionObserver | undefined;
        const update = () => {
            const nodes = Array.from(root.querySelectorAll<HTMLHeadingElement>(".wiki-prose h2, .wiki-prose h3, .context-body h2, .context-body h3, .doc-group > summary h2")).filter(node => !node.closest("[data-outline-exclude]"));
            const items = nodes.map((node, index) => {
                node.id ||= `pact-section-${index + 1}`;
                // Counts and badges inside a heading are decoration, not part of its name.
                const label = Array.from(node.childNodes).filter(child => child.nodeType === Node.TEXT_NODE || !(child as HTMLElement).matches?.("span,em,[data-slot=badge]")).map(child => child.textContent ?? "").join("").trim();
                return { id: node.id, text: label || (node.textContent ?? ""), level: Number(node.tagName.slice(1)) };
            });
            setHeadings(items);
            intersection?.disconnect();
            intersection = new IntersectionObserver(entries => {
                const first = entries.find(entry => entry.isIntersecting);
                if (first) setActive(first.target.id);
            }, { rootMargin: "-90px 0px -65% 0px" });
            nodes.forEach(node => intersection?.observe(node));
        };
        update();
        const observer = new MutationObserver(update);
        observer.observe(root, { childList: true, subtree: true });
        return () => { observer.disconnect(); intersection?.disconnect(); };
    }, []);
    if (headings.length < 2) return null;
    return <aside className="page-outline"><p><List size={14} />{headings.every(h => h.id.startsWith("category-")) ? "Categories" : "On this page"}</p><nav aria-label="On this page">{headings.map(heading => <a key={heading.id} href={`#${heading.id}`} data-level={heading.level} aria-current={active === heading.id ? "location" : undefined}>{heading.text}</a>)}</nav></aside>;
}
