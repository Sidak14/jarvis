// Blanks card numbers he says or types by accident, before Jarvis keeps the words or shows them to the model. It cannot hide them
// from whoever carried the words here (the phone line, Vapi, Telegram).

export const HIDDEN = "[card number hidden]";
const WORDS: Record<string, string> = { zero: "0", oh: "0", o: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9" };
const word = Object.keys(WORDS).join("|");
const unit = `(?:\\d+|(?:(?:double|triple)[\\s-]+)?(?:${word}|\\d)\\b)`;
const RUN = new RegExp(`(?<![\\w$.])${unit}(?:[\\s,.-]*${unit})*`, "gi");
const CODE = new RegExp(`\\b(cvv2?|cvc2?|ccv|csc|security (?:code|number))\\b((?:\\s+(?:is|number|code))?[\\s:,.-]*)(${unit}(?:[\\s,.-]*${unit})*)`, "gi");

/** "double four 2, one" -> "4421" */
export function digitsOf(run: string): string {
  let out = "";
  let times = 1;
  for (const t of run.toLowerCase().match(/\d+|[a-z]+/g) ?? []) {
    if (t === "double" || t === "triple") {
      times = t === "double" ? 2 : 3;
      continue;
    }
    out += (WORDS[t] ?? t).repeat(times);
    times = 1;
  }
  return out;
}

export function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let n = Number(digits[digits.length - 1 - i]);
    if (i % 2) n = n * 2 > 9 ? n * 2 - 9 : n * 2;
    sum += n;
  }
  return digits.length > 0 && sum % 10 === 0;
}

const hasCard = (d: string): boolean => {
  for (let len = 13; len <= 19; len++) for (let i = 0; i + len <= d.length; i++) if (luhn(d.slice(i, i + len))) return true;
  return false;
};

/** `spoken`: speech-to-text may have got a digit wrong, so any run that long is hidden, whether or not it adds up. */
export function maskCards(text: string, spoken = false): string {
  return text
    .replace(CODE, (all, name: string, gap: string, run: string) => (/^\d{3,4}$/.test(digitsOf(run)) ? `${name}${gap}[hidden]` : all))
    .replace(RUN, (run) => {
      const d = digitsOf(run);
      return d.length >= 13 && (spoken || hasCard(d)) ? HIDDEN : run;
    });
}
