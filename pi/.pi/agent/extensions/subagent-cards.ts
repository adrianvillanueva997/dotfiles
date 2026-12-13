import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";
import { randomUUID } from "node:crypto";
import { stripVTControlCharacters } from "node:util";

type Node = {
  id?: string;
  kind: string;
  label: string;
  agent?: string;
  state: string;
  startedAt?: number;
  endedAt?: number;
  progressText?: string;
  activity?: { currentTool?: string; toolCount?: number };
  lastTool?: string;
  goal?: string;
  children?: Node[];
};

function clean(text: unknown): string {
  return typeof text === "string"
    ? Array.from(stripVTControlCharacters(text), (char) => {
        const code = char.codePointAt(0)!;
        return code < 32 || (code >= 127 && code <= 159) ? " " : char;
      })
        .join("")
        .trim()
    : "";
}

export function agentNodes(nodes: Node[]): Node[] {
  return nodes.flatMap((node) => {
    const children = agentNodes(node.children ?? []);
    return children.length ? children : node.kind === "host-step" ? [] : [node];
  });
}

export function rememberTools(
  nodes: Node[],
  previous: Map<string, string>,
  current = new Map<string, string>(),
  parent = "",
): Node[] {
  return nodes.map((node, index) => {
    const key = `${parent}/${node.id ?? index}`;
    const lastTool = node.activity?.currentTool || previous.get(key);
    if (lastTool) current.set(key, lastTool);
    return {
      ...node,
      lastTool,
      children: node.children ? rememberTools(node.children, previous, current, key) : undefined,
    };
  });
}

const activities: Record<string, string> = {
  read: "Reading files",
  grep: "Searching files",
  find: "Finding files",
  ls: "Listing files",
  bash: "Running a command",
  edit: "Editing files",
  write: "Writing files",
  web_search: "Searching the web",
};

function activityText(node: Node): string {
  if (node.progressText) return clean(node.progressText);
  const tool = node.activity?.currentTool;
  if (tool) return activities[tool] ?? `Using ${clean(tool)}`;
  return node.state === "running" ? "Working" : node.state;
}

type Paint = (state: string, line: string) => string;
export function cardLines(
  nodes: Node[],
  width: number,
  now: number,
  paint: Paint = (_state, line) => line,
): string[] {
  if (!nodes.length || width < 4) return [];
  const columns = width >= 72 ? Math.min(3, Math.floor((width + 1) / 36)) : 1;
  const cardWidth = Math.floor((width - (columns - 1)) / columns);
  const inner = cardWidth - 4;
  const fit = (text: string) => {
    const value = truncateToWidth(clean(text), inner, "…");
    return value + " ".repeat(Math.max(0, inner - visibleWidth(value)));
  };
  const lines = [" SUBAGENTS · /subagents-fleet for details"];
  const active = nodes.filter(
    (node) => !["complete", "completed", "failed", "rejected", "stopped"].includes(node.state),
  );
  const finished = nodes.filter((node) =>
    ["complete", "completed", "failed", "rejected", "stopped"].includes(node.state),
  );
  for (let i = 0; i < Math.min(active.length, 9); i += columns) {
    const cards = active.slice(i, Math.min(i + columns, 9)).map((node) => {
      const end = node.endedAt ?? now;
      const elapsed =
        node.startedAt !== undefined
          ? ` · ${Math.max(0, Math.floor((end - node.startedAt) / 1000))}s`
          : "";
      const activity = activityText(node);
      const counts =
        node.activity?.toolCount !== undefined ? ` · ${node.activity.toolCount} tools` : "";
      const goal = node.goal || (node.agent && node.label !== node.agent ? node.label : "");
      const glyph =
        node.state === "running"
          ? "●"
          : node.state === "complete" || node.state === "completed"
            ? "✓"
            : node.state === "failed" || node.state === "rejected"
              ? "✗"
              : "◌";
      return [
        `╭${"─".repeat(cardWidth - 2)}╮`,
        `│ ${fit(`${glyph} ${node.agent || node.label} · ${node.state}${elapsed}`)} │`,
        `│ ${fit(goal || "Goal unavailable")} │`,
        `│ ${fit(activity + counts)} │`,
        `╰${"─".repeat(cardWidth - 2)}╯`,
      ].map((line) => paint(node.state, line));
    });
    for (let row = 0; row < 5; row++) lines.push(cards.map((card) => card[row]).join(" "));
  }
  if (active.length > 9) lines.push(` +${active.length - 9} more · /subagents-fleet`);
  for (const node of finished) {
    const glyph = node.state === "complete" || node.state === "completed" ? "✓" : "✗";
    const goal = node.goal || (node.agent && node.label !== node.agent ? node.label : "");
    lines.push(
      paint(
        node.state,
        ` ${glyph} ${clean(node.agent || node.label)} · ${node.state}${goal ? ` · ${clean(goal)}` : ""}`,
      ),
    );
  }
  return lines.map((line) => truncateToWidth(line, width, "…"));
}

export function visibleRoots(roots: Node[], now: number): Node[] {
  return roots.filter(
    (run) =>
      ["running", "queued", "paused"].includes(run.state) ||
      (run.endedAt !== undefined && now - run.endedAt < 10000),
  );
}

export default function (pi: ExtensionAPI) {
  let ctx: ExtensionContext | undefined;
  let roots: Node[] = [];
  let foreground = new Map<string, Node[]>();
  let recentTools = new Map<string, string>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let clock: ReturnType<typeof setInterval> | undefined;
  let inFlight = false;
  let dirty = false;
  let disposeReply: (() => void) | undefined;
  let replyTimeout: ReturnType<typeof setTimeout> | undefined;

  const draw = () => {
    if (ctx?.mode !== "tui") return;
    const display = [...agentNodes(visibleRoots(roots, Date.now())), ...foreground.values()].flat();
    if (!display.length) {
      if (clock) clearInterval(clock);
      clock = undefined;
      return ctx.ui.setWidget("subagent-cards", undefined);
    }
    if (!clock) clock = setInterval(draw, 1000);
    ctx.ui.setWidget("subagent-cards", (_tui, theme) => ({
      render: (width) =>
        cardLines(display, width, Date.now(), (state, line) =>
          theme.fg(
            state === "failed" || state === "rejected"
              ? "error"
              : state === "complete" || state === "completed"
                ? "success"
                : state === "paused" || state === "stopped"
                  ? "warning"
                  : "muted",
            line,
          ),
        ).map((line, index) => (index === 0 ? theme.fg("accent", line) : line)),
      invalidate() {},
    }));
  };
  const refresh = () => {
    if (!ctx || ctx.mode !== "tui") return;
    if (inFlight) {
      dirty = true;
      return;
    }
    inFlight = true;
    const requestId = randomUUID();
    disposeReply = pi.events.on(`subagents:rpc:v1:reply:${requestId}`, (reply: any) => {
      disposeReply?.();
      disposeReply = undefined;
      if (replyTimeout) clearTimeout(replyTimeout);
      replyTimeout = undefined;
      inFlight = false;
      if (
        reply?.success &&
        reply.data?.asyncSnapshot?.version === 1 &&
        Array.isArray(reply.data.asyncSnapshot.runs)
      ) {
        const current = new Map<string, string>();
        roots = rememberTools(
          visibleRoots(reply.data.asyncSnapshot.runs, Date.now()),
          recentTools,
          current,
        );
        recentTools = current;
        draw();
      }
      if (dirty) {
        dirty = false;
        schedule();
      }
    });
    replyTimeout = setTimeout(() => {
      disposeReply?.();
      disposeReply = undefined;
      replyTimeout = undefined;
      inFlight = false;
      roots = [];
      draw();
      if (dirty) {
        dirty = false;
        schedule();
      }
    }, 5000);
    pi.events.emit("subagents:rpc:v1:request", { version: 1, requestId, method: "status" });
  };
  const schedule = () => {
    if (timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      refresh();
    }, 250);
  };
  const unsubscribe = pi.events.on("subagent:jobs-changed", schedule);
  const unsubscribeReady = pi.events.on("subagents:rpc:v1:ready", schedule);
  pi.on("tool_execution_update", (event, context) => {
    if (context.mode !== "tui" || event.toolName !== "subagent") return;
    const progress = (event.partialResult.details as { progress?: any[] } | undefined)?.progress;
    if (!Array.isArray(progress) || !progress.length) return;
    ctx = context;
    foreground.set(
      event.toolCallId,
      progress.map((p) => ({
        kind: "step",
        id: String(p.index),
        agent: p.agent,
        label: p.agent,
        goal: p.task,
        state: p.status,
        startedAt: typeof p.durationMs === "number" ? Date.now() - p.durationMs : undefined,
        progressText: p.progressText,
        activity: { currentTool: p.currentTool, toolCount: p.toolCount },
        lastTool: p.recentTools?.at(-1)?.tool,
      })),
    );
    draw();
  });
  pi.on("tool_execution_end", (event) => {
    if (event.toolName === "subagent" && foreground.delete(event.toolCallId)) draw();
  });
  pi.on("session_start", (_event, context) => {
    ctx = context;
    schedule();
  });
  pi.on("session_tree", () => {
    roots = [];
    foreground.clear();
    recentTools.clear();
    draw();
    schedule();
  });
  pi.on("session_shutdown", () => {
    unsubscribe();
    unsubscribeReady();
    disposeReply?.();
    if (replyTimeout) clearTimeout(replyTimeout);
    if (timer) clearTimeout(timer);
    if (clock) clearInterval(clock);
    if (ctx?.mode === "tui") ctx.ui.setWidget("subagent-cards", undefined);
    ctx = undefined;
  });
}
