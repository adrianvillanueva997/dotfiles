import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { stripVTControlCharacters } from "node:util";
import { runInNewContext } from "node:vm";

const extensionDir = new URL("../pi/.pi/agent/extensions/", import.meta.url);
const load = (path) =>
  stripTypeScriptTypes(readFileSync(new URL(path, extensionDir), "utf8"))
    .replace(/^import [\s\S]*?;\n/gm, "")
    .replace(/\bexport default function/g, "function welcome")
    .replace(/\bexport (?:const|function|async function) /g, (match) =>
      match.replace("export ", ""),
    );

function createDashboard(sessions) {
  const handlers = new Map();
  let render;
  const sandbox = {
    SessionManager: {
      list: async () => {
        if (sessions instanceof Error) throw sessions;
        return sessions;
      },
    },
    VERSION: "test",
    execFile: (_file, _args, _options, callback) => callback(new Error("no git"), ""),
    basename: (path) => path.split("/").at(-1),
    stripVTControlCharacters,
    replaceControlCharacters: (text) =>
      Array.from(text, (char) => {
        const code = char.codePointAt(0);
        return code < 32 || (code >= 127 && code <= 159) ? " " : char;
      }).join(""),
    visibleWidth: (text) => [...text].length,
    truncateToWidth: (text, width, ellipsis) =>
      [...text].length <= width
        ? text
        : width
          ? [...text].slice(0, width - 1).join("") + ellipsis
          : "",
    AbortController,
    process: { env: {} },
    Intl,
    Date,
  };
  runInNewContext(
    `${load("doom-welcome/artworks.ts")}\n${load("doom-welcome.ts")}\nthis.welcome = welcome;`,
    sandbox,
  );
  sandbox.welcome({ on: (event, fn) => handlers.set(event, fn) });
  handlers.get("session_start")(
    {},
    {
      mode: "tui",
      cwd: "/project",
      model: { name: "test model", provider: "test" },
      sessionManager: {
        getSessionDir: () => "/sessions",
        getSessionFile: () => "current",
      },
      ui: {
        setHeader: (factory) => {
          render = factory(
            { terminal: { rows: 50 }, requestRender() {} },
            { fg: (_color, text) => text },
          ).render;
        },
      },
    },
  );
  return () => render;
}

test("all artwork previews match the definitions and the mascot contains no branding", () => {
  const context = {};
  runInNewContext(`${load("doom-welcome/artworks.ts")}\nthis.artworks = artworks;`, context);
  const preview = readFileSync(new URL("doom-welcome-art.md", extensionDir), "utf8");
  assert.equal(context.artworks.length, 12);
  for (const artwork of context.artworks) {
    assert.ok(preview.includes(`## ${artwork.name} (${artwork.id})`));
    assert.ok(preview.includes(`\`\`\`text\n${artwork.full.join("\n")}\n\`\`\``));
    assert.ok(preview.includes(`\`\`\`text\n${artwork.compact.join("\n")}\n\`\`\``));
  }
  assert.doesNotMatch(
    context.artworks[0].full.join("\n") + context.artworks[0].compact.join("\n"),
    /S L O P|C U L T|BURN TOKENS|SUMMON BUGS/,
  );
});

test("recent sessions are sorted, sanitized, bounded and exclude the current session", async () => {
  const now = Date.now();
  const render = createDashboard([
    { path: "current", name: "current session", modified: new Date(now) },
    { path: "1", name: "Named\nritual", modified: new Date(now - 60_000) },
    {
      path: "2",
      firstMessage: "First prompt",
      modified: new Date(now - 7_200_000),
    },
    {
      path: "3",
      firstMessage: "A".repeat(200),
      modified: new Date(now - 172_800_000),
    },
    {
      path: "4",
      firstMessage: "Excluded",
      modified: new Date(now - 259_200_000),
    },
  ]);
  await new Promise(setImmediate);
  const lines = render()(80);
  assert.ok(lines.some((line) => line.includes("RECENT RITUALS")));
  assert.ok(lines.some((line) => line.includes("Named ritual") && line.includes("minute ago")));
  assert.ok(lines.some((line) => line.includes("First prompt") && line.includes("hours ago")));
  assert.ok(lines.some((line) => line.includes("…") && line.includes("days ago")));
  assert.ok(lines.every((line) => !line.includes("current session") && !line.includes("Excluded")));
  assert.ok(lines.every((line) => [...line].length <= 80));
  assert.ok(render()(20).length <= 3);
});

test("a session listing failure still renders the dashboard", async () => {
  const render = createDashboard(new Error("unavailable"));
  await new Promise(setImmediate);
  const lines = render()(80);
  assert.ok(lines.some((line) => line.includes("SUMMONED MODEL")));
  assert.ok(lines.some((line) => line.includes("Recent rituals unavailable or loading")));
});
