// Names the voice says badly, spelled so that they come out right. Only for what is spoken, never for anything written.
const SPOKEN: [RegExp, string][] = [
  [/\bGurveer\b/g, "Gur-veer"],
  [/\bBalaji\b/g, "Baa-lah-jee"],
  [/\bParramatta\b/g, "Parra-matta"],
  [/\bAliExpress\b/gi, "Ali Express"],
];
export const spokenName = (text: string) => SPOKEN.reduce((t, [from, to]) => t.replace(from, to), text);
