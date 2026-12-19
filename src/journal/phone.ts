// Phone calls that have been switched into journal mode ("let's journal"). The task assistant answers the call until then; from then on
// voice/routes.ts hands every turn to the journal's own engine and records it, and the call-end handler writes the notes.
export const phoneJournal = new Set<string>();
