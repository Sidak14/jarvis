import { normaliseWords } from "../voice/session";

// The passphrase check. It is plain code: the model never sees the passphrase, never sees the words the owner said when they
// answered the passphrase question, and only learns "right" or "wrong". Matching ignores capitals and punctuation, and a
// word of five or more letters may be one letter off (speech-to-text often turns "sesame" into "sesamy").

function within1(a: string, b: string): boolean {
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0;
  let j = 0;
  let edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      i++;
      j++;
      continue;
    }
    if (++edits > 1) return false;
    if (a.length > b.length) i++;
    else if (b.length > a.length) j++;
    else {
      i++;
      j++;
    }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

const sameWord = (heard: string, wanted: string) => (wanted.length >= 5 ? within1(heard, wanted) : heard === wanted);

/** True if the passphrase's words appear one after another in what was said. */
export function saidPassphrase(said: string, phrase: string | undefined): boolean {
  const want = normaliseWords(phrase ?? "").split(" ").filter(Boolean);
  if (want.length === 0) return false;
  const heard = normaliseWords(said).split(" ").filter(Boolean);
  for (let start = 0; start + want.length <= heard.length; start++) {
    if (want.every((w, k) => sameWord(heard[start + k], w))) return true;
  }
  return false;
}

/** Is this short enough to be an attempt at the passphrase (and not a new request)? */
export function lookslikeAttempt(said: string, phrase: string | undefined): boolean {
  const words = normaliseWords(said).split(" ").filter(Boolean).length;
  const want = normaliseWords(phrase ?? "").split(" ").filter(Boolean).length;
  return words <= want + 6;
}
