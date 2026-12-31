import type { CSSProperties } from "react";

export function Skeleton({ className = "", style }: { className?: string; style?: CSSProperties }) {
    return <span aria-hidden="true" className={`skeleton ${className}`} style={style} />;
}

export function LoadingStatus({ label = "Loading..." }: { label?: string }) {
    return <span className="sr-only" role="status">{label}</span>;
}

export function TableSkeletonRows({ columns, rows = 8 }: { columns: number; rows?: number }) {
    return <>{Array.from({ length: rows }, (_, row) => <tr key={row} aria-hidden="true" className="skeleton-row">
        {Array.from({ length: columns }, (_, column) => <td key={column}><Skeleton style={{ width: column === 0 ? "65%" : `${48 + (row + column) % 3 * 15}%` }} /></td>)}
    </tr>)}</>;
}

export function TableSkeleton({ labels = ["Task", "Title", "Status", "Priority", "People", "Due date"] }: { labels?: string[] }) {
    return <div className="board-table-wrap" aria-busy="true"><LoadingStatus /><table className="task-table skeleton-table">
        <thead><tr>{labels.map(label => <th key={label}>{label}</th>)}</tr></thead>
        <tbody><TableSkeletonRows columns={labels.length} /></tbody>
    </table></div>;
}

export function ListSkeleton({ rows = 4, cards = false, detail = false }: { rows?: number; cards?: boolean; detail?: boolean }) {
    return <div aria-busy="true" className={cards ? "skeleton-grid" : "skeleton-list"}><LoadingStatus />
        {Array.from({ length: detail ? 1 : rows }, (_, row) => <div key={row} className={`skeleton-item${cards ? " skeleton-card" : ""}`} aria-hidden="true">
            {cards && <Skeleton className="skeleton-thumbnail" />}
            <Skeleton className="skeleton-title" style={{ width: `${55 + row % 3 * 10}%` }} />
            <Skeleton style={{ width: "36%" }} /><Skeleton style={{ width: "88%" }} />
            {detail && Array.from({ length: 8 }, (_, line) => <Skeleton key={line} style={{ width: line % 3 === 2 ? "68%" : "96%" }} />)}
        </div>)}
    </div>;
}

export function ActivitySkeleton() {
    return <div aria-busy="true" className="skeleton-list"><LoadingStatus label="Loading activity..." />
        {Array.from({ length: 4 }, (_, i) => <div className="skeleton-activity" key={i} aria-hidden="true"><Skeleton className="skeleton-avatar" /><div><Skeleton className="skeleton-title" /><Skeleton /><Skeleton style={{ width: "70%" }} /></div></div>)}
    </div>;
}
