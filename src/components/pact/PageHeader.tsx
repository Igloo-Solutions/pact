import { cn } from "@/lib/utils";

/** How every page introduces itself: its name, one line on what it is for, and what you can do here.
 *  `meta` is for facts about the thing being read, such as a status or a version. It never repeats the breadcrumb. */
export function PageHeader({ title, lede, meta, actions, className, children }: { title: React.ReactNode; lede?: React.ReactNode; meta?: React.ReactNode; actions?: React.ReactNode; className?: string; children?: React.ReactNode }) {
    return <div className={cn("page-heading", !lede && "is-inline", className)}>
        <div className="page-heading-text">
            {meta && <p className="eyebrow">{meta}</p>}
            <h1>{title}</h1>
            {lede && <p className="page-lede">{lede}</p>}
            {children}
        </div>
        {actions && <div className="page-heading-actions">{actions}</div>}
    </div>;
}
