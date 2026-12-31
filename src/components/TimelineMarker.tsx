export function TimelineMarker({ status }: { status: string }) {
    if (status === "complete") {
        return (
            <span className="tl-marker is-complete" aria-hidden="true">
                <svg viewBox="0 0 16 16" width="12" height="12" focusable="false">
                    <path
                        d="M3 8.5 6.5 12 13 4.5"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                    />
                </svg>
            </span>
        );
    }
    if (status === "in-progress") {
        return (
            <span className="tl-marker is-active" aria-hidden="true">
                <span className="tl-marker__pulse" />
            </span>
        );
    }
    if (status === "blocked" || status === "waiting-on-decision") {
        return (
            <span className="tl-marker is-blocked" aria-hidden="true">
                <svg viewBox="0 0 16 16" width="11" height="11" focusable="false">
                    <path
                        d="M4 4l8 8M12 4l-8 8"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.2"
                        strokeLinecap="round"
                    />
                </svg>
            </span>
        );
    }
    return <span className="tl-marker is-planned" aria-hidden="true" />;
}

export default TimelineMarker;
