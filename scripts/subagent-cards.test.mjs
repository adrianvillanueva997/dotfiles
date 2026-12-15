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
  visibleWidth: (text) => [...stripVTControlCharacters(text)].length,
  truncateToWidth: (text, width, suffix = "") =>
    [...text].length > width ? [...text].slice(0, Math.max(0, width - 1)).join("") + suffix : text,
};
runInNewContext(
  `${source}\nthis.cardLines = cardLines; this.visibleRoots = visibleRoots; this.agentNodes = agentNodes; this.defaults = defaults;`,
  sandbox,
);
const nodes = [
  {
    id: "a",
    kind: "step",
    label: "Review auth",
    agent: "reviewer",
    state: "running",
    startedAt: 0,
    activity: { currentTool: "read", toolCount: 2 },
  },
  { id: "b", kind: "step", label: "Inspect", agent: "scout", state: "paused" },
  { id: "c", kind: "step", label: "Test", agent: "worker", state: "running" },
  { id: "d", kind: "step", label: "Fourth", agent: "worker", state: "running" },
  { id: "e", kind: "step", label: "Failed", agent: "worker", state: "failed", endedAt: 100 },
];
test("responsive cards, stable attention priority and overflow", () => {
  for (const width of [20, 40, 60, 80, 120, 160]) {
    const lines = sandbox.cardLines(nodes, width, 1000);
    assert.ok(
      lines.every((line) => sandbox.visibleWidth(line) <= width),
      `width ${width}`,
    );
    if (width >= 24) {
      assert.match(lines.join("\n"), /\+1 more/);
      assert.ok(lines.join("\n").indexOf("scout") < lines.join("\n").indexOf("reviewer"));
      assert.match(lines.join("\n"), /RECENT SUMMONINGS/);
    }
  }
});
test("sanitizes escape sequences and supports ASCII fallback", () => {
  const line = sandbox
    .cardLines(
      [{ kind: "step", label: "\u001b]0;evil\u0007ok", state: "running" }],
      80,
      0,
      undefined,
      { ...sandbox.defaults, nerdFont: false },
    )
    .join("\n");
  assert.ok(!line.includes("\x1b") && !line.includes("\x07"));
  assert.match(line, /\*/);
});
test("retains failures longer than successful results", () => {
  assert.equal(
    sandbox.visibleRoots([{ kind: "step", label: "a", state: "complete", endedAt: 100 }], 15100)
      .length,
    0,
  );
  assert.equal(
    sandbox.visibleRoots([{ kind: "step", label: "a", state: "failed", endedAt: 100 }], 15100)
      .length,
    1,
  );
});
test("flattens host steps and scopes duplicate child IDs", () => {
  const roots = ["a", "b"].map((id) => ({
    id,
    kind: "workflow",
    label: id,
    state: "running",
    children: [{ id: "same", kind: "step", label: id, state: "running" }],
  }));
  const result = sandbox.agentNodes(roots);
  assert.notEqual(result[0].id, result[1].id);
});

function harness() {
  let now = 1000,
    next = 0;
  const timers = new Map(),
    listeners = new Map(),
    handlers = new Map(),
    requests = [];
  let widget;
  const schedule = (fn, delay, interval = false) => {
    const id = ++next;
    timers.set(id, { fn, at: now + delay, interval: interval ? delay : 0 });
    return id;
  };
  const bus = {
    on(name, fn) {
      if (!listeners.has(name)) listeners.set(name, new Set());
      listeners.get(name).add(fn);
      return () => listeners.get(name).delete(fn);
    },
    emit(name, data) {
      if (name === "subagents:rpc:v1:request") requests.push(data);
      for (const fn of listeners.get(name) ?? []) fn(data);
    },
  };
  class Clock extends Date {
    static now() {
      return now;
    }
  }
  const context = {
    mode: "tui",
    ui: {
      setWidget(_name, value) {
        widget = value;
      },
      notify() {},
    },
  };
  const pi = {
    events: bus,
    on(name, fn) {
      handlers.set(name, fn);
    },
    registerCommand() {},
  };
  const env = {
    ...sandbox,
    Date: Clock,
    randomUUID: () => String(++next),
    readFile: async () => {
      const error = new Error("missing");
      error.code = "ENOENT";
      throw error;
    },
    homedir: () => "/home",
    join: (...parts) => parts.join("/"),
    setTimeout: (fn, ms) => schedule(fn, ms),
    clearTimeout: (id) => timers.delete(id),
    setInterval: (fn, ms) => schedule(fn, ms, true),
    clearInterval: (id) => timers.delete(id),
  };
  runInNewContext(`${source}\nthis.extension = extension;`, env);
  env.extension(pi);
  return {
    requests,
    listeners,
    timers,
    bus,
    event: (name, value = {}) => handlers.get(name)(value, context),
    advance(ms) {
      const end = now + ms;
      while (true) {
        const entry = [...timers]
          .filter(([, t]) => t.at <= end)
          .sort((a, b) => a[1].at - b[1].at)[0];
        if (!entry) break;
        const [id, timer] = entry;
        now = timer.at;
        if (timer.interval) timer.at += timer.interval;
        else timers.delete(id);
        timer.fn();
      }
      now = end;
    },
    reply(request, runs) {
      bus.emit(`subagents:rpc:v1:reply:${request.requestId}`, {
        success: true,
        data: { asyncSnapshot: { version: 1, runs } },
      });
    },
    lines: () =>
      widget
        ? widget(null, { fg: (_color, text) => text })
            .render(100)
            .join("\n")
        : "",
  };
}

test("RPC timeout marks stale, coalesces updates, recovers and disposes listeners", async () => {
  const h = harness();
  await h.event("session_start");
  h.advance(250);
  const run = { id: "a", kind: "step", label: "scout", agent: "scout", state: "running" };
  h.reply(h.requests[0], [run]);
  h.bus.emit("subagent:jobs-changed");
  h.advance(250);
  h.bus.emit("subagent:jobs-changed");
  h.advance(250);
  assert.equal(h.requests.length, 2);
  h.advance(4750);
  assert.match(h.lines(), /stale/);
  assert.equal(h.listeners.get(`subagents:rpc:v1:reply:${h.requests[1].requestId}`).size, 0);
  h.advance(250);
  assert.equal(h.requests.length, 3);
  h.reply(h.requests[2], [run]);
  assert.doesNotMatch(h.lines(), /stale/);
  h.event("session_shutdown");
  assert.equal(h.timers.size, 0);
  assert.ok([...h.listeners.values()].every((set) => set.size === 0));
  assert.equal(h.lines(), "");
});

test("session tree and restart discard in-flight replies and state", async () => {
  const h = harness();
  await h.event("session_start");
  h.advance(250);
  const old = h.requests[0];
  h.event("session_tree");
  h.advance(250);
  h.reply(old, [{ kind: "step", label: "old", state: "running" }]);
  assert.doesNotMatch(h.lines(), /old/);
  await h.event("session_start");
  h.advance(250);
  assert.equal(h.requests.length, 3);
  h.reply(h.requests[2], [{ kind: "step", label: "new", state: "running" }]);
  assert.match(h.lines(), /new/);
  h.event("session_shutdown");
  assert.equal(h.timers.size, 0);
});

test("foreground final results reconcile by index, detach and expire", async () => {
  const h = harness();
  await h.event("session_start");
  h.event("tool_execution_update", {
    toolName: "subagent",
    toolCallId: "x",
    partialResult: {
      details: {
        progress: [
          { index: 1, agent: "worker", status: "running", task: "build", currentTool: "write" },
          { index: 2, agent: "scout", status: "detached" },
        ],
      },
    },
  });
  assert.match(h.lines(), /Tool: write/);
  assert.doesNotMatch(h.lines(), /scout/);
  h.event("tool_execution_end", {
    toolName: "subagent",
    toolCallId: "x",
    result: {
      details: {
        results: [
          { index: 1, agent: "worker", exitCode: 0, finalOutput: "finished work" },
          { index: 2, agent: "scout", detached: true },
          { index: 3, agent: "reviewer", exitCode: 1, error: "broken" },
        ],
      },
    },
  });
  assert.match(h.lines(), /finished work/);
  assert.match(h.lines(), /broken/);
  assert.doesNotMatch(h.lines(), /scout/);
  h.advance(15000);
  assert.doesNotMatch(h.lines(), /finished work/);
  assert.match(h.lines(), /broken/);
  h.advance(105000);
  assert.equal(h.lines(), "");
  h.event("session_shutdown");
});

test("stale background retries without events at a bounded rate and recovers", async () => {
  const h = harness();
  await h.event("session_start");
  h.advance(250);
  const run = { id: "a", kind: "step", label: "scout", state: "running" };
  h.reply(h.requests[0], [run]);
  h.bus.emit("subagent:jobs-changed");
  h.advance(250);
  h.advance(5000);
  assert.match(h.lines(), /stale/);
  h.advance(5249);
  assert.equal(h.requests.length, 2);
  h.advance(1);
  assert.equal(h.requests.length, 3);
  h.bus.emit(`subagents:rpc:v1:reply:${h.requests[2].requestId}`, { success: false });
  h.advance(5250);
  assert.equal(h.requests.length, 4);
  h.reply(h.requests[3], [run]);
  assert.doesNotMatch(h.lines(), /stale/);
  h.advance(10000);
  assert.equal(h.requests.length, 4);
  h.event("session_shutdown");
  assert.equal(h.timers.size, 0);
});

test("terminal background without timestamp retains first observation across snapshots", async () => {
  const h = harness();
  await h.event("session_start");
  h.advance(250);
  const run = {
    id: "a",
    kind: "workflow",
    label: "workflow",
    state: "complete",
    children: [{ id: "b", kind: "step", label: "reviewer", state: "complete" }],
  };
  h.reply(h.requests[0], [run]);
  assert.match(h.lines(), /reviewer.*completed/);
  h.advance(10000);
  h.bus.emit("subagent:jobs-changed");
  h.advance(250);
  h.reply(h.requests[1], [run]);
  assert.match(h.lines(), /reviewer/);
  h.advance(4750);
  assert.doesNotMatch(h.lines(), /reviewer/);
  h.bus.emit("subagent:jobs-changed");
  h.advance(250);
  h.reply(h.requests[2], []);
  assert.doesNotMatch(h.lines(), /reviewer/);
  h.event("session_shutdown");
});

test("foreground rejection and interruption retain appropriately", async () => {
  const h = harness();
  await h.event("session_start");
  h.event("tool_execution_end", {
    toolName: "subagent",
    toolCallId: "x",
    result: {
      details: {
        results: [
          { index: 1, agent: "reviewer", exitCode: 0, acceptance: { status: "rejected" } },
          { index: 2, agent: "worker", exitCode: 0, interrupted: true },
        ],
      },
    },
  });
  assert.match(h.lines(), /reviewer · rejected/);
  assert.match(h.lines(), /worker · paused/);
  h.advance(15000);
  assert.doesNotMatch(h.lines(), /worker/);
  assert.match(h.lines(), /reviewer · rejected/);
  h.advance(105000);
  assert.equal(h.lines(), "");
  h.event("session_shutdown");
});

test("completed foreground sibling does not reappear after retention or final results", async () => {
  const h = harness();
  await h.event("session_start");
  const update = () =>
    h.event("tool_execution_update", {
      toolName: "subagent",
      toolCallId: "x",
      partialResult: {
        details: {
          progress: [
            { index: 1, agent: "reviewer", status: "completed" },
            { index: 2, agent: "worker", status: "running" },
          ],
        },
      },
    });
  update();
  assert.match(h.lines(), /reviewer · completed/);
  h.advance(15000);
  assert.doesNotMatch(h.lines(), /reviewer/);
  update();
  assert.doesNotMatch(h.lines(), /reviewer/);
  h.event("tool_execution_end", {
    toolName: "subagent",
    toolCallId: "x",
    result: {
      details: {
        results: [
          { index: 1, agent: "reviewer", exitCode: 0 },
          { index: 2, agent: "worker", exitCode: 0 },
        ],
      },
    },
  });
  assert.doesNotMatch(h.lines(), /reviewer/);
  assert.match(h.lines(), /worker · completed/);
  h.event("session_shutdown");
});

test("lifecycle event expedites stale retry and session tree cancels pending retry", async () => {
  const h = harness();
  await h.event("session_start");
  h.advance(250);
  h.reply(h.requests[0], [{ id: "a", kind: "step", label: "scout", state: "running" }]);
  h.bus.emit("subagent:jobs-changed");
  h.advance(250);
  h.bus.emit(`subagents:rpc:v1:reply:${h.requests[1].requestId}`, { success: false });
  h.bus.emit("subagent:jobs-changed");
  h.advance(250);
  assert.equal(h.requests.length, 3);
  h.bus.emit(`subagents:rpc:v1:reply:${h.requests[2].requestId}`, { success: false });
  h.event("session_tree");
  h.advance(250);
  assert.equal(h.requests.length, 4);
  h.reply(h.requests[3], []);
  h.advance(10000);
  assert.equal(h.requests.length, 4);
  h.event("session_shutdown");
  assert.equal(h.timers.size, 0);
});

test("terminal background without timestamp survives removal from the next snapshot", async () => {
  const h = harness();
  await h.event("session_start");
  h.advance(250);
  h.reply(h.requests[0], [{ id: "a", kind: "step", label: "reviewer", state: "complete" }]);
  h.bus.emit("subagent:jobs-changed");
  h.advance(250);
  h.reply(h.requests[1], []);
  assert.match(h.lines(), /reviewer · completed/);
  h.advance(14750);
  assert.equal(h.lines(), "");
  h.event("session_shutdown");
});
