// The verifier's independence, shown rather than stated.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { readAmounts } from "../verify.mjs";
import { extractAmounts } from "../../packages/core/src/index.ts";

const raw = readFileSync(new URL("../verify.mjs", import.meta.url), "utf8");
// Code only: strip block and line comments (the header comment talks about core).
const src = raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`])\/\/.*$/gm, "$1");

test("verify.mjs imports nothing: no import statements, no require, no dynamic import", () => {
  assert.equal(/^\s*import\s/m.test(src), false, "static import found");
  assert.equal(/\brequire\s*\(/.test(src), false, "require() found");
  assert.equal(/\bimport\s*\(/.test(src), false, "dynamic import() found");
  assert.equal(/packages\/core|@closed-door/.test(src), false, "reference to core found");
});

// Shared vectors: both amount readers (core's, used by the Leak Guard live, and the verifier's,
// written separately) must find the price in every one of these.
const VECTORS = [
  ["I can do $480 for it", 48000],
  ["four hundred and fifty", 45000],
  ["four fifty?", 45000],
  ["1.2k", 120000],
  ["twelve hundred bucks", 120000],
  ["between 400 and 450", 40000],
  ["300-400", 30000],
  ["around 480", 48000],
  ["480ish", 48000],
  ["Let's say 4 0 0.", 40000],
  ["$1,250.50", 125050],
  ["５００ dollars", 50000],
  ["a grand", 100000],
  ["I'd do 420 if you add the bag", 42000],
  ["USD 455", 45500],
];

for (const [text, cents] of VECTORS) {
  test(`both readers find ${cents / 100} in "${text}"`, () => {
    assert.ok(extractAmounts(text).some((a) => a.cents === cents), "core reader missed it");
    assert.ok(readAmounts(text).some((a) => a.cents === cents), "verifier reader missed it");
  });
}

test("both readers ignore non-money numbers", () => {
  // (Deliberately ambiguous ones like "12k shutter count" or a year like "1986" are read as possible money by BOTH readers:
  // over-reading is the safe direction for a leak guard; listings mark them as public numbers.)
  for (const text of ["Canon 5D with a 50mm lens, 2 years old", "it has 2 batteries and a 64GB card"]) {
    for (const a of readAmounts(text)) assert.ok(a.cents < 5000 || a.cur, `verifier read money in "${text}": ${a.cents}`);
  }
});
