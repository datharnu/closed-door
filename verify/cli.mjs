#!/usr/bin/env node
// Usage: node verify/cli.mjs <record.json | https://…/records/<room>.json> [--limit secret.json]
import { readFile } from "node:fs/promises";
import { verifyRecord } from "./verify.mjs";

const [, , src, flag, secretPath] = process.argv;
if (!src) {
  console.error("usage: node verify/cli.mjs <record.json|url> [--limit secret.json]");
  process.exit(2);
}
const rec = /^https?:\/\//.test(src) ? await (await fetch(src)).json() : JSON.parse(await readFile(src, "utf8"));
const opts = flag === "--limit" && secretPath ? { limitSecret: JSON.parse(await readFile(secretPath, "utf8")) } : {};
const res = await verifyRecord(rec, opts);
const icon = { pass: "✓", fail: "✗", pending: "…", skip: "–", evidence: "◇" };
for (const c of res.checks) {
  console.log(`${icon[c.status] ?? "?"} ${c.id.padEnd(11)} ${c.status}`);
  for (const n of c.notes) console.log(`    ${n}`);
}
const n = (s) => res.checks.filter((c) => c.status === s).length;
console.log(`\nverify: ${n("pass")} ok · ${n("fail")} failed · ${n("evidence")} evidence · ${n("pending") + n("skip")} pending/skipped`);
process.exit(res.ok ? 0 : 1);
