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

/** One heard word counts for a wanted word: the same word, one letter off (long words), or a longer word that starts with it ("broach" for "bro"). */
const sameWord = (heard: string, wanted: string) => {
  if (wanted.length >= 5) return within1(heard, wanted);
  if (heard === wanted) return true;
  return wanted.length >= 3 && heard.length > wanted.length && heard.length <= wanted.length + 4 && heard.startsWith(wanted);
};

/**
 * True if what was said contains the passphrase. Speech-to-text often garbles one word (it heard "broach and do it please" and
 * "oh just do it please" for a five-word phrase), so for a phrase of four or more words one word may be missing or wrong, as long
 * as the rest come in the right order. A phrase of three words or fewer must match completely.
 */
export function saidPassphrase(said: string, phrase: string | undefined): boolean {
  const want = normaliseWords(phrase ?? "").split(" ").filter(Boolean);
  if (want.length === 0) return false;
  // Speech-to-text may cut one word in two ("sesa me"): the same letters in the same order are the same words.
  const run = want.join("");
  if (run.length >= 8 && normaliseWords(said).replace(/ /g, "").includes(run)) return true;
  const heard = normaliseWords(said).split(" ").filter(Boolean);
  const need = want.length >= 4 ? want.length - 1 : want.length;
  // The longest run of wanted words found, in order (not necessarily next to each other), in what was heard.
  const best: number[][] = Array.from({ length: want.length + 1 }, () => new Array<number>(heard.length + 1).fill(0));
  for (let i = 1; i <= want.length; i++) {
    for (let j = 1; j <= heard.length; j++) {
      best[i][j] = sameWord(heard[j - 1], want[i - 1]) ? best[i - 1][j - 1] + 1 : Math.max(best[i - 1][j], best[i][j - 1]);
    }
  }
  return best[want.length][heard.length] >= need;
}

/** He didn't hear the question, or needs a moment: not a wrong answer. */
export const askedAgain = (said: string) => /^(what|sorry|pardon|huh|hello|hey|hang on|hold on|wait|one sec(ond)?|say (that|it) again|come again|what (s|is|was) that)( (what|jarvis|sorry|was that|did you say|a sec(ond)?|please))*$/.test(normaliseWords(said));

/** Short enough to be a wrong passphrase. Anything longer is him still talking, not a try. */
export function isShortAttempt(said: string, phrase: string | undefined): boolean {
  const count = (s: string) => normaliseWords(s).split(" ").filter(Boolean).length;
  return count(said) <= count(phrase ?? "") + 2;
}

/** Is this short enough to be an attempt at the passphrase (and not a new request)? */
export function lookslikeAttempt(said: string, phrase: string | undefined): boolean {
  const words = normaliseWords(said).split(" ").filter(Boolean).length;
  const want = normaliseWords(phrase ?? "").split(" ").filter(Boolean).length;
  return words <= want + 6;
}
