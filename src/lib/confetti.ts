/** A burst of confetti over the page: two cannons in the lower corners, drawn on one canvas that is removed when the
 *  last piece has gone. Decoration only: it never takes a click, is hidden from assistive technology and does nothing
 *  for people who ask for reduced motion. */

type Piece = { x: number; y: number; vx: number; vy: number; width: number; height: number; rotation: number; spin: number; wobble: number; wobbleSpeed: number; color: string; round: boolean; delay: number; life: number };

const COLORS = ["#3b82f6", "#12a37f", "#ffc53d", "#ff4fa3", "#a855f7", "#f97316"];
const GRAVITY = 900;
/** Air resistance per 1/60s step. */
const DRAG = 0.985;
const MAX_LIFE = 4.5, FADE_AFTER = 3.3;
/** Each corner fires this many pieces, this many times. */
const PIECES = 60, VOLLEYS = 3, VOLLEY_GAP = 0.28;

const between = (min: number, max: number) => min + Math.random() * (max - min);

function load(width: number, height: number): Piece[] {
    // Launch speed follows the viewport, so the pieces rise most of the way up a phone and a desktop screen alike.
    const reach = Math.sqrt(height / 900), pieces: Piece[] = [];
    for (let volley = 0; volley < VOLLEYS; volley++) for (const side of [-1, 1]) for (let i = 0; i < PIECES; i++) {
        const angle = between(50, 82) * Math.PI / 180, speed = between(700, 1750) * reach;
        pieces.push({
            x: side < 0 ? -10 : width + 10, y: height * 0.92, vx: -side * Math.cos(angle) * speed, vy: -Math.sin(angle) * speed,
            width: between(6, 12), height: between(8, 17), rotation: between(0, 2 * Math.PI), spin: between(-12, 12), wobble: between(0, 2 * Math.PI), wobbleSpeed: between(2.5, 6.5),
            color: COLORS[Math.floor(Math.random() * COLORS.length)], round: Math.random() < 0.2, delay: volley * VOLLEY_GAP + between(0, 0.08), life: 0,
        });
    }
    return pieces;
}

let stopCurrent: (() => void) | null = null;

/** Fires once and returns a function that clears it early. Firing again restarts it rather than stacking bursts. */
export function fireConfetti(): () => void {
    stopCurrent?.();
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (reduced.matches) return () => {};
    const canvas = document.createElement("canvas"), ctx = canvas.getContext("2d");
    if (!ctx) return () => {};
    canvas.className = "confetti"; canvas.setAttribute("aria-hidden", "true");
    document.body.append(canvas);
    let width = 0, height = 0, frame = 0, last = 0;
    const resize = () => {
        const ratio = Math.min(window.devicePixelRatio || 1, 2);
        width = window.innerWidth; height = window.innerHeight;
        canvas.width = Math.floor(width * ratio); canvas.height = Math.floor(height * ratio);
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    };
    resize();
    let pieces = load(width, height);
    const stop = () => {
        cancelAnimationFrame(frame); canvas.remove();
        window.removeEventListener("resize", resize); reduced.removeEventListener("change", stop);
        if (stopCurrent === stop) stopCurrent = null;
    };
    const step = (time: number) => {
        // A long gap, such as a tab in the background, counts as one short step so the burst carries on where it was.
        const dt = last ? Math.min((time - last) / 1000, 1 / 20) : 1 / 60, drag = Math.pow(DRAG, dt * 60);
        last = time;
        ctx.clearRect(0, 0, width, height);
        pieces = pieces.filter(p => p.life < MAX_LIFE && p.y < height + 80);
        for (const p of pieces) {
            if (p.delay > 0) { p.delay -= dt; continue; }
            p.life += dt; p.vx *= drag; p.vy = p.vy * drag + GRAVITY * dt; p.wobble += p.wobbleSpeed * dt;
            p.x += (p.vx + Math.sin(p.wobble) * 38) * dt; p.y += p.vy * dt; p.rotation += p.spin * dt;
            ctx.save();
            ctx.globalAlpha = Math.max(0, Math.min(1, 1 - (p.life - FADE_AFTER) / (MAX_LIFE - FADE_AFTER)));
            ctx.translate(p.x, p.y); ctx.rotate(p.rotation); ctx.fillStyle = p.color;
            if (p.round) { ctx.beginPath(); ctx.arc(0, 0, p.width / 2, 0, Math.PI * 2); ctx.fill(); }
            // Squashed across the short side, so the ribbons look as if they tumble.
            else { ctx.scale(Math.max(0.15, Math.abs(Math.cos(p.wobble))), 1); ctx.fillRect(-p.width / 2, -p.height / 2, p.width, p.height); }
            ctx.restore();
        }
        if (pieces.length) frame = requestAnimationFrame(step); else stop();
    };
    window.addEventListener("resize", resize); reduced.addEventListener("change", stop);
    stopCurrent = stop;
    frame = requestAnimationFrame(step);
    return stop;
}
