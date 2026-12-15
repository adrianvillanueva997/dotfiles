import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import { test } from "node:test";
import { runInNewContext } from "node:vm";
import { stripVTControlCharacters } from "node:util";

const source = stripTypeScriptTypes(
  readFileSync(new URL("../pi/.pi/agent/extensions/subagent-cards.ts", import.meta.url), "utf8"),
)
  .replace(/^import [\s\S]*?;\n/gm, "")
  .replace(/^export default function/m, "function extension")
  .replace(/^export /gm, "");
const sandbox = {
  stripVTControlCharacters,
  wrapTextWithAnsi: (text, width) => text.match(new RegExp(`.{1,${width}}`, "gu")) ?? [],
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

function harness(config) {
  let now = 1000,
    next = 0;
  const timers = new Map(),
    listeners = new Map(),
    handlers = new Map(),
    requests = [];
  let widget,
    installs = 0,
    renders = 0,
    configPath;
  const notifications = [];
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
        if (value) installs++;
        widget = value
          ? value(
              {
                requestRender() {
                  renders++;
                },
              },
              { fg: (_color, text) => text },
            )
          : undefined;
      },
      notify(message) {
        notifications.push(message);
      },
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
    readFile: async (path) => {
      configPath = path;
      if (config !== undefined) return config;
      const error = new Error("missing");
      error.code = "ENOENT";
      throw error;
    },
    getAgentDir: () => "/home/.pi/agent",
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
    notifications,
    stats: () => ({ installs, renders, configPath }),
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
    lines: () => (widget ? widget.render(100).join("\n") : ""),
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
  h.advance(100);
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
  h.advance(100);
  assert.match(h.lines(), /reviewer · completed/);
  h.advance(14900);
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

test("periodic reconciliation recovers from lost lifecycle events", async () => {
  const h = harness();
  await h.event("session_start");
  h.advance(250);
  h.reply(h.requests[0], [{ id: "a", kind: "step", label: "worker", state: "running" }]);
  h.advance(30250);
  assert.equal(h.requests.length, 2);
  h.reply(h.requests[1], []);
  assert.equal(h.lines(), "");
  h.event("session_shutdown");
  assert.equal(h.timers.size, 0);
});

test("malformed snapshots and foreground updates do not crash or invent outcomes", async () => {
  const h = harness();
  await h.event("session_start");
  h.advance(250);
  h.reply(h.requests[0], [{ id: "a", kind: "step", label: "worker", state: "running" }]);
  h.bus.emit("subagent:jobs-changed");
  h.advance(250);
  h.reply(h.requests[1], [null, 17]);
  assert.match(h.lines(), /stale/);
  h.event("tool_execution_update", {
    toolName: "subagent",
    toolCallId: "x",
    partialResult: {
      details: {
        progress: [null, { index: 0, agent: "worker", status: "running", recentTools: {} }],
      },
    },
  });
  h.advance(100);
  h.event("tool_execution_end", {
    toolName: "subagent",
    toolCallId: "x",
    result: { details: { results: [null, { index: 0, agent: "worker" }] } },
  });
  assert.match(h.lines(), /worker · unknown/);
  h.event("session_shutdown");
  assert.equal(h.timers.size, 0);
});

test("compact mode shows attention and a single wide card uses full width", () => {
  const worker = { kind: "step", label: "worker", agent: "worker", state: "paused" };
  assert.match(
    sandbox
      .cardLines([worker], 80, 0, undefined, { ...sandbox.defaults, mode: "compact" })
      .join(""),
    /paused worker/,
  );
  const border = sandbox.cardLines([worker], 120, 0)[2];
  assert.equal(sandbox.visibleWidth(border), 120);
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

test("goal and activity wrap within their row limits with truncation", () => {
  const lines = sandbox.cardLines(
    [
      {
        kind: "step",
        label: "worker",
        agent: "worker",
        state: "running",
        goal: "G".repeat(120),
        progressText: "A".repeat(120),
      },
    ],
    40,
    0,
  );
  assert.equal(lines.filter((line) => line.includes("G".repeat(4))).length, 2);
  assert.equal(lines.filter((line) => line.includes("A".repeat(4))).length, 2);
  assert.equal(lines.filter((line) => /[GA]{4}/.test(line) && line.includes("…")).length, 2);
  assert.ok(lines.every((line) => sandbox.visibleWidth(line) <= 40));
});

test("malformed mixed and nested snapshots retain the verified state", async () => {
  const h = harness();
  await h.event("session_start");
  h.advance(250);
  const run = { id: "a", kind: "step", label: "worker", state: "running", startedAt: 0 };
  h.reply(h.requests[0], [run]);
  h.advance(3000);
  h.bus.emit("subagent:jobs-changed");
  h.advance(250);
  h.reply(h.requests[1], [{ ...run, children: [null] }, null]);
  assert.match(h.lines(), /stale.*last known 00:01/);
  h.advance(2000);
  assert.match(h.lines(), /stale.*last known 00:01/);
  h.event("session_shutdown");
});

test("malformed foreground fields are ignored and redraws are coalesced in one widget", async () => {
  const h = harness();
  await h.event("session_start");
  const update = (extra = {}) =>
    h.event("tool_execution_update", {
      toolName: "subagent",
      toolCallId: "x",
      partialResult: {
        details: {
          progress: [
            {
              index: 0,
              agent: "worker",
              status: "running",
              model: {},
              currentTool: {},
              task: {},
              ...extra,
            },
          ],
        },
      },
    });
  update();
  update();
  assert.equal(h.stats().installs, 0);
  h.advance(100);
  assert.equal(h.stats().installs, 1);
  update({ progressText: "new" });
  update({ progressText: "latest" });
  h.advance(100);
  assert.equal(h.stats().installs, 1);
  assert.equal(h.stats().renders, 1);
  assert.match(h.lines(), /latest/);
  h.event("tool_execution_end", {
    toolName: "subagent",
    toolCallId: "x",
    result: { details: { results: [{ index: 0, agent: {}, exitCode: 0, finalOutput: {} }] } },
  });
  assert.match(h.lines(), /completed/);
  h.event("session_shutdown");
  assert.equal(h.timers.size, 0);
});

test("configured agent directory and invalid configuration", async () => {
  const h = harness(
    JSON.stringify({ mode: "compact", maxAgents: 0, nerdFont: false, refreshTimeoutMs: 100 }),
  );
  await h.event("session_start");
  assert.equal(h.stats().configPath, "/home/.pi/agent/subagent-cards.json");
  h.advance(250);
  h.reply(h.requests[0], [{ kind: "step", label: "worker", state: "running" }]);
  assert.match(h.lines(), /LEGION/);
  assert.doesNotMatch(h.lines(), /╭/);
  h.event("session_shutdown");
  const bad = harness("{");
  await bad.event("session_start");
  assert.equal(bad.notifications.length, 1);
  bad.advance(250);
  bad.reply(bad.requests[0], [{ kind: "step", label: "worker", state: "running" }]);
  assert.match(bad.lines(), /╭/);
  bad.event("session_shutdown");
  assert.equal(bad.timers.size, 0);
});

test("tree change and shutdown cancel queued foreground draws and reconciliation", async () => {
  const h = harness();
  await h.event("session_start");
  h.advance(250);
  h.reply(h.requests[0], [{ kind: "step", label: "worker", state: "running" }]);
  h.event("tool_execution_update", {
    toolName: "subagent",
    toolCallId: "x",
    partialResult: { details: { progress: [{ index: 0, agent: "worker", status: "running" }] } },
  });
  h.event("session_tree");
  h.advance(250);
  h.reply(h.requests[1], []);
  h.advance(31000);
  assert.equal(h.requests.length, 2);
  assert.equal(h.lines(), "");
  h.event("session_shutdown");
  assert.equal(h.timers.size, 0);
});

test("configured timeout and retention control timers", async () => {
  const h = harness(JSON.stringify({ refreshTimeoutMs: 100, completedRetentionMs: 200 }));
  await h.event("session_start");
  h.advance(250);
  h.reply(h.requests[0], [{ kind: "step", label: "worker", state: "running" }]);
  h.bus.emit("subagent:jobs-changed");
  h.advance(350);
  assert.match(h.lines(), /stale/);
  h.event("tool_execution_end", {
    toolName: "subagent",
    toolCallId: "x",
    result: { details: { results: [{ index: 0, agent: "reviewer", exitCode: 0 }] } },
  });
  assert.match(h.lines(), /reviewer · completed/);
  h.advance(200);
  assert.doesNotMatch(h.lines(), /reviewer/);
  h.event("session_shutdown");
  assert.equal(h.timers.size, 0);
});
