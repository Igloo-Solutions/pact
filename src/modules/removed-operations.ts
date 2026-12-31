/** Operations that used to exist and no longer do.
 *
 *  A caller that sends one gets a different answer from a caller that misspells something. Before this,
 *  both got "Unknown operation", so a script whose dependency had been withdrawn looked exactly like a
 *  typo and the consumer had to go and read a change feed to find out which it was. A removal names its
 *  replacement and the day it happened, in the error itself, where the caller already is.
 *
 *  Add an entry here in the same change that removes an operation, alongside its `agents.changes` line. */
export type Removal = { removedOn: string; replacement: string };

const wikiRemoval = (replacement: string): Removal => ({ removedOn: "2026-09-19", replacement });

export const removedOperations: Record<string, Removal> = {
    "wiki.search": wikiRemoval("context.search, or context.read with area records"),
    "wiki.get": wikiRemoval("context.read with area records and either slug or id"),
    "wiki.ask": wikiRemoval("context.search, then read the documents it cites with context.read"),
    "wiki.analyze_impact": wikiRemoval("context.related"),
    "wiki.reconcile": wikiRemoval("context.intake, which reports what a document already covers"),
    "wiki.propose_change": wikiRemoval("context.propose, or context.update to change a document you hold"),
    "wiki.ingest": wikiRemoval("context.intake, then context.capture"),
    "wiki.history": wikiRemoval("context.read with history true"),
    "wiki.publish": wikiRemoval("context.apply, which writes an agreement that named people already made"),
    "wiki.list_content": wikiRemoval("context.read with area records or sources"),
    "wiki.save_content": wikiRemoval("context.capture for new material, context.update to change a document"),
    "wiki.delete_content": wikiRemoval("context.archive, which retains the document"),
};

export function removalOf(operation: string): Removal | undefined {
    return Object.hasOwn(removedOperations, operation) ? removedOperations[operation] : undefined;
}

export function removalMessage(operation: string, removal: Removal): string {
    return `${operation} was removed on ${removal.removedOn}. Use ${removal.replacement}. This is a withdrawn operation, not an unknown one; agents.changes carries the entry that announced it.`;
}
