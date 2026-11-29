// Upload a real record to Box through the connector (run inside cd-home).
import { readFileSync, readdirSync } from "node:fs";
import { BoxFiler } from "../apps/home/src/box.ts";
const cfg = JSON.parse(readFileSync(new URL("../config/connectors.json", import.meta.url), "utf8"));
const box = new BoxFiler(`${cfg.gateway}/box/${cfg.connections.box}`);
const dir = new URL("../data/home/records/", import.meta.url).pathname;
const f = readdirSync(dir).filter((x) => x.endsWith(".json") && !x.startsWith("."))[0]!;
console.log("folder", await box.folder());
console.log("uploaded", await box.upload(`check-${f}`, readFileSync(dir + f, "utf8")));
