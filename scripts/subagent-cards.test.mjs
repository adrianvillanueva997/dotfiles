import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { stripVTControlCharacters } from "node:util";

const source = stripTypeScriptTypes(
  readFileSync(new URL("../pi/.pi/agent/extensions/subagent-cards.ts", import.meta.url), "utf8"),
)
  .replace(/^import .*;\n/gm, "")
  .replace(/^export default function/m, "function extension")
  .replace(/^export /gm, "");
const sandbox = {
  stripVTControlCharacters,
  visibleWidth: (text) => text.length,
  truncateToWidth: (text, width, suffix) =>
    text.length > width ? text.slice(0, Math.max(0, width - 1)) + suffix : text,
};
runInNewContext(`${source}\nthis.cardLines = cardLines;`, sandbox);

test("shows readable tool activity and explicit progress", () => {
  const nodes = [
    {
      kind: "step",
      label: "one",
      agent: "reviewer",
      state: "running",
      activity: { currentTool: "read" },
    },
    {
      kind: "step",
      label: "two",
      agent: "scout",
      state: "running",
      progressText: "Checking config",
      activity: { currentTool: "bash" },
    },
  ];
  const lines = sandbox.cardLines(nodes, 100, 0);
  assert.ok(lines.some((line) => line.includes("Reading files")));
  assert.ok(lines.some((line) => line.includes("Checking config")));
  assert.ok(lines.every((line) => line.length <= 100));
});

test("renders each finished child as a single line without a box", () => {
  const nodes = [
    { kind: "step", label: "Review auth", agent: "reviewer", state: "complete" },
    { kind: "step", label: "Test app", agent: "worker", state: "failed" },
  ];
  const lines = sandbox.cardLines(nodes, 80, 0);
  assert.equal(lines.length, 3);
  assert.match(lines[1], /✓ reviewer · complete · Review auth/);
  assert.match(lines[2], /✗ worker · failed · Test app/);
});
