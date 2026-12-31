import { cn } from "@/lib/utils";

/** People (circles) and agents (squares) joined to each other and reaching for one shared memory.
 *  The favicon, app icon and README banner carry the same shape; colors follow the theme here. */
export function PactLogo({ className }: { className?: string }) {
    return <span className={cn("pact-logo", className)}>
        <svg className="pact-symbol" viewBox="5 2 54 60" aria-hidden="true">
            <path className="pact-symbol-circle" d="M32 9.5 51.49 20.75V43.25L32 54.5 12.51 43.25V20.75Z" />
            <path className="pact-symbol-person" d="M32 20.5V9.5M41.96 37.75 51.49 43.25M22.04 37.75 12.51 43.25" />
            <path className="pact-symbol-agent" d="M41.96 26.25 51.49 20.75M32 43.5V54.5M22.04 26.25 12.51 20.75" />
            <g className="pact-symbol-person"><circle cx="32" cy="9.5" r="6.4" /><circle cx="51.49" cy="43.25" r="6.4" /><circle cx="12.51" cy="43.25" r="6.4" /></g>
            <g className="pact-symbol-agent"><rect x="45.79" y="15.05" width="11.4" height="11.4" rx=".8" /><rect x="26.30" y="48.80" width="11.4" height="11.4" rx=".8" /><rect x="6.81" y="15.05" width="11.4" height="11.4" rx=".8" /></g>
            <circle className="pact-symbol-memory" cx="32" cy="32" r="8.5" />
        </svg>
        <span><svg className="pact-word" viewBox="0 0 344 100" role="img" aria-label="PACT"><path fillRule="evenodd" d="M0 0H42A32 32 0 0 1 42 64H20V100H0ZM20 18V46H41A14 14 0 0 0 41 18ZM58 100 100 0H120L162 100H140L133 82H87L80 100ZM94 64H126L110 27ZM251 21A50 50 0 1 0 251 79L235 66.5A30 30 0 1 1 235 33.5ZM262 0H344V20H313V100H293V20H262Z" /></svg></span>
    </span>;
}
