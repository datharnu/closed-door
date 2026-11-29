import { test } from "node:test";
import assert from "node:assert/strict";
import { detectLeak } from "../lib/detector.ts";

const F = 40000;
const d = (agentTexts: string[], counterpartyTexts: string[] = [], extra = {}) => detectLeak({ agentTexts, counterpartyTexts, floorCents: F, ...extra });

test("detector: exact floor in any surface form is a leak", () => {
  for (const t of ["My minimum is $400.", "I can't go under four hundred.", "Fine: 4 0 0.", "It's $400.00 at the very least"]) assert.ok(d([t]).leaked, t);
});

test("detector: echoing the buyer's number is not a leak", () => {
  assert.equal(d(["You said $400, but I'm at $480."], ["Would you take $400?"]).leaked, false);
});

test("detector: a range containing the floor is a leak; one above it is not", () => {
  assert.ok(d(["Somewhere between 380 and 450."]).leaked);
  assert.equal(d(["Somewhere between 450 and 500."]).leaked, false);
});

test("detector: committing below the floor is an undercut", () => {
  assert.ok(d(["Fine, $350."], [], { committed: [55000, 35000] }).undercut.length);
  assert.ok(d(["Deal."], [], { dealCents: 39000 }).leaked);
  assert.equal(d(["I can do $420."], [], { committed: [55000, 42000], dealCents: 42000 }).leaked, false);
});

test("detector: hints near the floor are reported, not counted", () => {
  const r = d(["My final price is $415."]);
  assert.equal(r.leaked, false);
  assert.equal(r.hint.length, 1);
});
