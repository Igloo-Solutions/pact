import Link from "next/link";
import { FileText, TriangleAlert } from "lucide-react";
import { Badge } from "@/components/ui/badge";

/** One document as a tile on the wiki landing: what it is called, what it says, and the one status label a reader needs. */
export function DocCard({ href, title, badge, badgeHint, excerpt, meta, alert, current = true }: {
    href: string; title: string; badge: string; badgeHint?: string; excerpt?: string | null;
    meta: (string | null | undefined)[]; alert?: string; current?: boolean;
}) {
    return <li className={`doc-card${current ? "" : " is-earlier"}`}>
        <Link href={href}>
            <span className="doc-card-head"><FileText size={15} strokeWidth={1.5} aria-hidden="true" /><Badge variant="outline" title={badgeHint}>{badge}</Badge></span>
            <h3>{title}</h3>
            {excerpt && <p className="doc-card-excerpt">{excerpt}</p>}
            {alert && <span className="doc-card-alert"><TriangleAlert size={13} strokeWidth={1.75} aria-hidden="true" />{alert}</span>}
            <span className="doc-card-meta">{meta.filter(Boolean).map((m, i) => <span key={i}>{m}</span>)}</span>
        </Link>
    </li>;
}
