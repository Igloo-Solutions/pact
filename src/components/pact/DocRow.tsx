import Link from "next/link";
import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";

/** One scannable row in a document, source or search list: title, one-line excerpt, status and version at the side. */
export function DocRow({ href, title, badge, badgeHint, meta, excerpt, notice, links, className, current = true }: {
    href: string; title: string; badge: string; badgeHint?: string; meta: (string | null | undefined)[]; excerpt?: string | null;
    notice?: ReactNode; links?: { href: string; label: string }[]; className?: string; current?: boolean;
}) {
    return <li className={`doc-row${current ? "" : " is-earlier"}${className ? ` ${className}` : ""}`}>
        <div className="doc-row-main">
            <Link href={href}><h3>{title}</h3></Link>
            {notice}
            {excerpt && <p className="doc-row-excerpt">{excerpt}</p>}
            {links && links.length > 0 && <p className="doc-row-links">{links.map((link, i) => <span key={link.href}>{i > 0 && " · "}<Link href={link.href}>{link.label}</Link></span>)}</p>}
        </div>
        <div className="doc-row-meta"><Badge variant="outline" title={badgeHint}>{badge}</Badge>{meta.filter(Boolean).map((m, i) => <span key={i}>{m}</span>)}</div>
    </li>;
}
