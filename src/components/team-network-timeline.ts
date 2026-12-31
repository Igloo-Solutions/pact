/* Timing for the sign-in picture: one member gives, the memory keeps it, and the member opposite (always the
 * other kind) draws it back out, one event at a time. design.css holds the matching keyframe percentages. */
export const CYCLE = 20, STEP = 2, ENTRY = 2, TRAVEL = .8, HOLD = .2;
const seconds = (value: number) => +value.toFixed(2);

/** Beats step three places round the ring (0, 3, 6, 9, 2, ...), so senders alternate person and agent and never sweep like a clock hand. */
export const giveAt = (index: number) => seconds(ENTRY + (index * 7 % 10) * STEP);
/** The memory has the contribution when the give lands. */
export const keptAt = (index: number) => seconds(giveAt(index) + TRAVEL);
/** The member opposite starts drawing on it after the memory has answered. */
export const recallAt = (index: number) => seconds(keptAt((index + 5) % 10) + HOLD);
/** And receives it here, before the next beat starts. */
export const receivedAt = (index: number) => seconds(recallAt(index) + TRAVEL);
