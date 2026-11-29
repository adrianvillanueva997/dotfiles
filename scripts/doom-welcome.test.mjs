import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const source = stripTypeScriptTypes(
  readFileSync(new URL("../pi/.pi/agent/extensions/doom-welcome.ts", import.meta.url), "utf8"),
)
  .replace(/^import [\s\S]*?;\n/gm, "")
  .replace("export default function", "function welcome");

test("recent sessions exclude the current session, fit the header and disappear on narrow screens", async () => {
  const now = Date.now();
  const sessions = [
    { path: "current", name: "current session", modified: new Date(now) },
    { path: "1", name: "Named\nritual", firstMessage: "ignored", modified: new Date(now - 60_000) },
    { path: "2", firstMessage: "First prompt", modified: new Date(now - 7_200_000) },
    { path: "3", firstMessage: "A".repeat(200), modified: new Date(now - 172_800_000) },
    { path: "4", firstMessage: "Excluded", modified: new Date(now) },
  ];
  let handler;
  let render;
  const sandbox = {
    SessionManager: {
      list: async (cwd, dir) => {
        assert.equal(cwd, "/project");
        assert.equal(dir, "/sessions");
        return sessions;
      },
    },
    VERSION: "test",
    execFileSync: () => "",
    basename: () => "project",
    Intl,
    Date,
  };
  runInNewContext(`${source}\nthis.welcome = welcome;`, sandbox);
  sandbox.welcome({
    on: (_event, fn) => {
      handler = fn;
    },
  });
  await handler(
    {},
    {
      mode: "tui",
      cwd: "/project",
      model: {},
      sessionManager: { getSessionDir: () => "/sessions", getSessionFile: () => "current" },
      ui: {
        setHeader: (factory) => {
          render = factory(null, { fg: (_color, text) => text }).render;
        },
      },
    },
  );
  const lines = render(80);
  assert.ok(lines.some((line) => line.includes("RECENT RITUALS  ·  /resume")));
  assert.ok(lines.some((line) => line.includes("Named ritual · 1 minute ago")));
  assert.ok(lines.some((line) => line.includes("First prompt · 2 hours ago")));
  assert.ok(lines.some((line) => line.includes("… · 2 days ago")));
  assert.ok(lines.every((line) => !line.includes("current session") && !line.includes("Excluded")));
  assert.ok(lines.every((line) => [...line].length <= 80));
  assert.equal(render(55).length, 1);
});

test("a session listing failure still renders the dashboard", async () => {
  let handler;
  let render;
  const sandbox = {
    SessionManager: {
      list: async () => {
        throw new Error("unavailable");
      },
    },
    VERSION: "test",
    execFileSync: () => "",
    basename: () => "project",
    Intl,
    Date,
  };
  runInNewContext(`${source}\nthis.welcome = welcome;`, sandbox);
  sandbox.welcome({
    on: (_event, fn) => {
      handler = fn;
    },
  });
  await handler(
    {},
    {
      mode: "tui",
      cwd: "/project",
      model: {},
      sessionManager: { getSessionDir: () => "/sessions", getSessionFile: () => undefined },
      ui: {
        setHeader: (factory) => {
          render = factory(null, { fg: (_color, text) => text }).render;
        },
      },
    },
  );
  assert.ok(render(80).some((line) => line.includes("SUMMONED MODEL")));
  assert.ok(render(80).every((line) => !line.includes("RECENT RITUALS")));
});
