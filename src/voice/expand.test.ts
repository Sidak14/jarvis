import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it } from "node:test";
import { StreamExpander, createExpansionLoader, expand, parseExpansions } from "./expand";

const ex = parseExpansions(
  JSON.stringify({
    entries: {
      idk: { full: "I don't know", count: 9 },
      rn: { full: "right now" },
      yk: { full: "you know" },
      ykwim: { full: "you know what I mean" },
      sus: { full: "suspicious", skip: true },
      u: { full: "you" },
    },
  }),
);

describe("abbreviations said in full on calls", () => {
  it("replaces whole words, any case, and keeps a capital at the start", () => {
    assert.equal(expand("idk rn", ex), "I don't know right now");
    assert.equal(expand("IDK, honestly.", ex), "I don't know, honestly.");
    assert.equal(expand("Rn it is busy", ex), "Right now it is busy");
  });

  it("handles punctuation right next to the word", () => {
    assert.equal(expand("(idk) rn! yk? u.", ex), "(I don't know) right now! you know? you.");
  });

  it("never touches a word that merely contains an abbreviation", () => {
    assert.equal(expand("turn the bunk up, idkfa, urn, you'rn", ex), "turn the bunk up, idkfa, urn, you'rn");
    assert.equal(expand("ykwim", ex), "you know what I mean", "the longest match wins");
  });

  it("leaves entries marked skip alone", () => {
    assert.equal(expand("that is sus", ex), "that is sus");
  });

  it("joins an abbreviation split across streamed chunks", () => {
    const s = new StreamExpander(ex);
    const out = [s.push("Sorry, i"), s.push("dk r"), s.push("n, but y"), s.push("k"), s.flush()].join("");
    assert.equal(out, "Sorry, I don't know right now, but you know");
  });

  it("does not split a normal word across chunks into something else", () => {
    const s = new StreamExpander(ex);
    const out = [s.push("the tu"), s.push("rn is yours u"), s.push("nderstand"), s.flush()].join("");
    assert.equal(out, "the turn is yours understand");
  });

  it("with a missing file it changes nothing and warns once", () => {
    const warnings: string[] = [];
    const load = createExpansionLoader(path.join(os.tmpdir(), `no-such-${process.pid}.json`), (m) => warnings.push(m));
    assert.equal(load(), null);
    assert.equal(load(), null);
    assert.equal(warnings.length, 1);
    assert.equal(expand("idk", load()), "idk");
    const s = new StreamExpander(load());
    assert.equal(s.push("idk rn") + s.flush(), "idk rn");
  });

  it("with a broken file it changes nothing", () => {
    const file = path.join(os.tmpdir(), `bad-abbr-${process.pid}.json`);
    fs.writeFileSync(file, "{ not json");
    const warnings: string[] = [];
    const load = createExpansionLoader(file, (m) => warnings.push(m));
    assert.equal(load(), null);
    assert.equal(warnings.length, 1);
    fs.rmSync(file);
  });
});
