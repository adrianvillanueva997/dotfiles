import {
  getAgentDir,
  type ExtensionAPI,
  type ExtensionContext,
} from "@earendil-works/pi-coding-agent";
import { truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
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
  goal?: string;
  model?: string;
  tokens?: number;
  stale?: boolean;
  lastVerifiedAt?: number;
  foregroundEnded?: boolean;
  parent?: string;
  lastTool?: string;
  result?: string;
  activity?: { currentTool?: string; toolCount?: number; lastActivityAt?: number };
  children?: Node[];
};
type Config = {
  enabled: boolean;
  mode: "compact" | "detailed";
  maxAgents: number;
  completedRetentionMs: number;
  failedRetentionMs: number;
  animation: boolean;
  animationIntervalMs: number;
  metrics: boolean;
  nerdFont: boolean;
  icons: Record<string, string>;
  refreshTimeoutMs: number;
};
const defaults: Config = {
  enabled: true,
  mode: "detailed",
  maxAgents: 3,
  completedRetentionMs: 15000,
  failedRetentionMs: 120000,
  animation: true,
  animationIntervalMs: 1000,
  metrics: true,
  nerdFont: true,
  icons: {},
  refreshTimeoutMs: 5000,
};
const icons: Record<string, string> = {
  scout: "\uf06e",
  reviewer: "\uf05b",
  worker: "\uf0ad",
  researcher: "\uf02d",
  oracle: "\uf0d0",
  delegate: "\uf0c0",
  "evidence-auditor": "\uf002",
  "claude-code": "\uf120",
  "claude-code-writer": "\uf040",
  "codex-exec": "\uf121",
  "codex-exec-writer": "\uf044",
  "cursor-agent": "\uf245",
  "cursor-agent-writer": "\uf11c",
};
const terminal = new Set([
  "complete",
  "completed",
  "failed",
  "rejected",
  "stopped",
  "partial",
  "aborted",
]);
const failure = new Set(["failed", "rejected", "partial"]);
const LIMIT = 200;
const RECONCILE_MS = 30000;
const text = (value: unknown) => (typeof value === "string" ? value.slice(0, 4096) : undefined);
function validNode(
  value: unknown,
  depth = 0,
  budget = { remaining: LIMIT, invalid: false },
): Node | undefined {
  if (depth > 8) {
    budget.invalid = true;
    return undefined;
  }
  if (budget.remaining-- <= 0) return undefined;
  if (!value || typeof value !== "object") {
    budget.invalid = true;
    return undefined;
  }
  const n = value as Record<string, any>;
  if (
    typeof n.kind !== "string" ||
    typeof n.label !== "string" ||
    typeof n.state !== "string" ||
    (n.children !== undefined && !Array.isArray(n.children))
  ) {
    budget.invalid = true;
    return undefined;
  }
  const number = (v: unknown) =>
    typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : undefined;
  const a = n.activity && typeof n.activity === "object" ? n.activity : {};
  return {
    id: text(n.id),
    kind: text(n.kind)!,
    label: text(n.label)!,
    state: text(n.state)!,
    agent: text(n.agent),
    model: text(n.model),
    progressText: text(n.progressText),
    startedAt: number(n.startedAt),
    endedAt: number(n.endedAt),
    activity: {
      currentTool: text(a.currentTool),
      toolCount: number(a.toolCount),
      lastActivityAt: number(a.lastActivityAt),
    },
    children: Array.isArray(n.children)
      ? (n.children
          .slice(0, LIMIT)
          .map((child: unknown) => validNode(child, depth + 1, budget))
          .filter(Boolean) as Node[])
      : undefined,
  };
}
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
export function agentNodes(nodes: Node[], parent = "", path = ""): Node[] {
  return nodes.flatMap<Node>((node, index) => {
    const id = `${path}/${node.id ?? index}`;
    const children = agentNodes(node.children ?? [], node.agent || parent, id).map((child) => ({
      ...child,
      endedAt: child.endedAt ?? (terminal.has(child.state) ? node.endedAt : undefined),
    }));
    return children.length
      ? children
      : node.kind === "host-step"
        ? []
        : [{ ...node, id, parent: parent || undefined }];
  });
}
export function visibleRoots(roots: Node[], now: number, config: Config = defaults): Node[] {
  return roots.filter(
    (node) =>
      (node.state === "paused" && !node.foregroundEnded) ||
      (!terminal.has(node.state) && node.endedAt === undefined) ||
      (node.endedAt !== undefined &&
        now - node.endedAt <
          (failure.has(node.state) ? config.failedRetentionMs : config.completedRetentionMs)),
  );
}
function duration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const seconds = String(s % 60).padStart(2, "0");
  return s < 3600
    ? `${String(Math.floor(s / 60)).padStart(2, "0")}:${seconds}`
    : `${String(Math.floor(s / 3600)).padStart(2, "0")}:${String(Math.floor(s / 60) % 60).padStart(2, "0")}:${seconds}`;
}
function state(node: Node): string {
  if (node.stale && !terminal.has(node.state)) return "stale";
  if (node.state === "complete") return "completed";
  if (node.state === "stopped" || node.state === "aborted") return "cancelled";
  if (["queued", "pending"].includes(node.state)) return "queued";
  return [
    "running",
    "waiting",
    "blocked",
    "paused",
    "completed",
    "failed",
    "rejected",
    "partial",
  ].includes(node.state)
    ? node.state
    : "unknown";
}
type Paint = (state: string, line: string) => string;
export function cardLines(
  nodes: Node[],
  width: number,
  now: number,
  paint: Paint = (_state, line) => line,
  config: Config = defaults,
  frame = 0,
): string[] {
  if (!nodes.length || width < 1) return [];
  const ordered = [...nodes].sort(
    (a, b) =>
      Number(["paused", "blocked", "stale"].includes(state(b))) -
      Number(["paused", "blocked", "stale"].includes(state(a))),
  );
  const active = ordered.filter(
    (n) => n.state === "paused" || (!terminal.has(n.state) && n.endedAt === undefined),
  );
  const finished = ordered
    .filter((n) => n.state !== "paused" && (terminal.has(n.state) || n.endedAt !== undefined))
    .sort((a, b) => Number(failure.has(b.state)) - Number(failure.has(a.state)));
  const counts = `${active.filter((n) => state(n) === "running").length} running · ${active.filter((n) => state(n) === "queued").length} queued · ${finished.filter((n) => ["complete", "completed"].includes(n.state)).length} done · ${finished.filter((n) => failure.has(n.state)).length} failed`;
  if (width < 24 || config.mode === "compact") {
    const attention = [...active, ...finished].find((node) =>
      ["stale", "paused", "blocked", "failed", "rejected", "partial"].includes(state(node)),
    );
    const summary = attention
      ? `${state(attention)} ${clean(attention.agent || attention.label)} · ${counts}`
      : counts;
    return [truncateToWidth(paint("accent", ` † LEGION · ${summary}`), width, "…")];
  }
  const lines = [paint("accent", " † THE LEGION · /subagents-fleet"), paint("dim", ` ${counts}`)];
  const columns =
    width >= 72
      ? Math.max(1, Math.min(active.length || 1, config.maxAgents, Math.floor((width + 1) / 36)))
      : 1;
  const cardWidth = Math.floor((width - columns + 1) / columns);
  const inner = cardWidth - 4;
  const fit = (text: string) => {
    const value = truncateToWidth(clean(text), inner, "…");
    return value + " ".repeat(Math.max(0, inner - visibleWidth(value)));
  };
  for (let i = 0; i < Math.min(active.length, config.maxAgents); i += columns) {
    const cards = active.slice(i, Math.min(i + columns, config.maxAgents)).map((node) => {
      const status = state(node);
      const glyph = config.nerdFont
        ? config.icons[node.agent || ""] || icons[node.agent || ""] || "\uf013"
        : "*";
      const flame = status === "running" ? (config.nerdFont ? "\uf06d" : "*") : "";
      const elapsed =
        node.startedAt === undefined
          ? ""
          : ` · ${status === "stale" ? "last known " : ""}${duration((node.endedAt ?? (node.stale ? node.lastVerifiedAt : undefined) ?? now) - node.startedAt)}`;
      const activity =
        clean(node.progressText) ||
        (node.activity?.currentTool
          ? `Tool: ${clean(node.activity.currentTool)}`
          : node.lastTool
            ? `Last: ${clean(node.lastTool)}`
            : "");
      const metrics = config.metrics
        ? [
            node.activity?.toolCount === undefined ? "" : `${node.activity.toolCount} tools`,
            node.tokens === undefined ? "" : `${node.tokens} tokens`,
            node.activity?.lastActivityAt === undefined
              ? ""
              : `activity ${duration(now - node.activity.lastActivityAt)} ago`,
            node.model,
            node.parent ? `parent ${node.parent}` : "",
          ].filter((value): value is string => Boolean(value))
        : [];
      const goal = clean(node.goal || (node.agent && node.label !== node.agent ? node.label : ""));
      const statusColor = ["failed", "rejected", "partial"].includes(status)
        ? "error"
        : ["paused", "blocked", "stale", "waiting"].includes(status)
          ? "warning"
          : "muted";
      const head = `${paint("accent", clean(glyph))} ${paint("text", clean(node.agent || node.label))} · ${paint(statusColor, status)}${elapsed} ${paint(config.animation && frame % 2 ? "dim" : "accent", flame)}`;
      const clipped = truncateToWidth(head, inner, "…");
      const border = (text: string) =>
        paint(status === "running" ? "borderAccent" : "borderMuted", text);
      const row = (text: string, color: string) =>
        `${border("│")} ${paint(color, fit(text))} ${border("│")}`;
      const content: [string, string][] = [];
      const appendWrapped = (text: string, color: string, max: number) => {
        const wrapped = wrapTextWithAnsi(text, inner);
        for (const line of wrapped.slice(0, max)) content.push([line, color]);
        if (wrapped.length > max && max > 0)
          content[content.length - 1][0] = truncateToWidth(
            content[content.length - 1][0] + "…",
            inner,
            "…",
          );
      };
      if (goal) appendWrapped(goal, "text", 2);
      if (activity) appendWrapped(activity, "muted", 2);
      for (const metric of metrics) {
        const last = content.at(-1);
        if (last?.[1] === "dim" && visibleWidth(`${last[0]} · ${metric}`) <= inner)
          last[0] += ` · ${metric}`;
        else if (content.length < 5 && visibleWidth(metric) <= inner) content.push([metric, "dim"]);
      }
      return [
        border(`╭${"─".repeat(cardWidth - 2)}╮`),
        `${border("│")} ${clipped}${" ".repeat(Math.max(0, inner - visibleWidth(clipped)))} ${border("│")}`,
        ...content.map(([text, color]) => row(text, color)),
        ...Array.from({ length: 5 - content.length }, () => row("", "dim")),
        border(`╰${"─".repeat(cardWidth - 2)}╯`),
      ];
    });
    for (let row = 0; row < 8; row++) lines.push(cards.map((card) => card[row]).join(" "));
  }
  if (active.length > config.maxAgents)
    lines.push(` +${active.length - config.maxAgents} more · /subagents-fleet`);
  if (finished.length) lines.push(paint("accent", " † RECENT SUMMONINGS"));
  for (const node of finished.slice(0, 3)) {
    const elapsed =
      node.startedAt !== undefined && node.endedAt !== undefined
        ? ` · ${duration(node.endedAt - node.startedAt)}`
        : "";
    const color = failure.has(node.state)
      ? "error"
      : ["complete", "completed"].includes(node.state)
        ? "success"
        : "muted";
    const marker = failure.has(node.state)
      ? "!"
      : ["complete", "completed"].includes(node.state)
        ? "✓"
        : "·";
    lines.push(
      paint(
        color,
        ` ${marker} ${clean(node.agent || node.label)} · ${state(node)}${elapsed}${node.activity?.toolCount === undefined ? "" : ` · ${node.activity.toolCount} tools`}${node.result ? ` · ${clean(node.result)}` : ""}`,
      ),
    );
  }
  if (finished.length > 3) lines.push(` +${finished.length - 3} recent · /subagents-fleet`);
  return lines.map((line) => truncateToWidth(line, width, "…"));
}

export default function (pi: ExtensionAPI) {
  let ctx: ExtensionContext | undefined;
  let config = { ...defaults };
  let roots: Node[] = [];
  const foreground = new Map<string, Node[]>();
  const foregroundEndedAt = new Map<string, Map<string, number>>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retry: ReturnType<typeof setTimeout> | undefined;
  let reconcile: ReturnType<typeof setTimeout> | undefined;
  let foregroundDraw: ReturnType<typeof setTimeout> | undefined;
  let requestRender: (() => void) | undefined;
  let display: Node[] = [];
  let lastVerifiedAt: number | undefined;
  let clock: ReturnType<typeof setInterval> | undefined;
  let replyTimeout: ReturnType<typeof setTimeout> | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let generation = 0;
  let unsubscribers: (() => void)[] = [];
  let disposeReply: (() => void) | undefined;
  let inFlight = false,
    dirty = false,
    stopped = false,
    frame = 0;
  const draw = () => {
    if (ctx?.mode !== "tui") return;
    const now = Date.now();
    for (const [id, nodes] of foreground) {
      const retained = visibleRoots(nodes, now, config);
      if (retained.length) foreground.set(id, retained);
      else foreground.delete(id);
    }
    display = [...visibleRoots(roots, now, config), ...[...foreground.values()].flat()];
    if (!config.enabled || !display.length) {
      if (clock) clearInterval(clock);
      if (expiry) clearTimeout(expiry);
      clock = undefined;
      expiry = undefined;
      if (requestRender) ctx.ui.setWidget("subagent-cards", undefined);
      requestRender = undefined;
      return;
    }
    const running = display.some((node) => state(node) === "running");
    if (running && !clock)
      clock = setInterval(
        () => {
          frame++;
          draw();
        },
        Math.max(250, config.animationIntervalMs),
      );
    if (!running && clock) {
      clearInterval(clock);
      clock = undefined;
    }
    if (expiry) clearTimeout(expiry);
    const deadlines = display
      .filter(
        (node) => (node.state !== "paused" || node.foregroundEnded) && node.endedAt !== undefined,
      )
      .map(
        (node) =>
          node.endedAt! +
          (failure.has(node.state) ? config.failedRetentionMs : config.completedRetentionMs),
      );
    expiry = deadlines.length
      ? setTimeout(draw, Math.max(1, Math.min(...deadlines) - now))
      : undefined;
    if (requestRender) {
      requestRender();
      return;
    }
    ctx.ui.setWidget("subagent-cards", (tui, theme) => {
      requestRender = () => tui.requestRender();
      return {
        render: (width) =>
          cardLines(
            display,
            width,
            Date.now(),
            (color, line) => theme.fg(color as any, line),
            config,
            frame,
          ),
        invalidate() {},
      };
    });
  };
  const schedule = () => {
    if (stopped || ctx?.mode !== "tui") return;
    if (retry) clearTimeout(retry);
    retry = undefined;
    if (timer) return;
    timer = setTimeout(() => {
      timer = undefined;
      refresh();
    }, 250);
  };
  const refresh = () => {
    if (!ctx || stopped) return;
    if (inFlight) {
      dirty = true;
      return;
    }
    inFlight = true;
    const requestId = randomUUID();
    const requestGeneration = generation;
    const finish = (reply?: any) => {
      if (!inFlight || stopped || requestGeneration !== generation) return;
      disposeReply?.();
      disposeReply = undefined;
      if (replyTimeout) clearTimeout(replyTimeout);
      replyTimeout = undefined;
      inFlight = false;
      const runs = reply?.data?.asyncSnapshot?.runs;
      const budget = { remaining: LIMIT, invalid: false };
      const valid = Array.isArray(runs)
        ? (runs
            .slice(0, LIMIT)
            .map((node: unknown) => validNode(node, 0, budget))
            .filter(Boolean) as Node[])
        : [];
      const success =
        reply?.success === true &&
        reply.data?.asyncSnapshot?.version === 1 &&
        Array.isArray(runs) &&
        !budget.invalid;
      if (success) {
        lastVerifiedAt = Date.now();
        const next: Node[] = agentNodes(valid).map((node) => {
          const previous = roots.find((item) => item.id === node.id);
          return {
            ...node,
            endedAt:
              node.endedAt ??
              (terminal.has(node.state)
                ? ((previous && terminal.has(previous.state) ? previous.endedAt : undefined) ??
                  Date.now())
                : undefined),
            lastTool: node.activity?.currentTool || previous?.lastTool,
          };
        });
        const ids = new Set(next.map((node) => node.id));
        roots = [
          ...next,
          ...visibleRoots(roots, Date.now(), config).filter(
            (node) => terminal.has(node.state) && node.id && !ids.has(node.id),
          ),
        ].slice(0, 200);
      } else
        roots = roots.map((node) => ({
          ...node,
          stale: true,
          lastVerifiedAt,
          children: node.children?.map(markStale),
        }));
      draw();
      if (reconcile) clearTimeout(reconcile);
      reconcile = undefined;
      if (
        success &&
        roots.some((node) => !terminal.has(node.state) && node.endedAt === undefined)
      ) {
        reconcile = setTimeout(() => {
          reconcile = undefined;
          schedule();
        }, RECONCILE_MS);
      }
      if (dirty) {
        dirty = false;
        schedule();
      } else if (
        !success &&
        roots.some(
          (node) =>
            node.stale &&
            !terminal.has(node.state) &&
            (node.state === "paused" || node.endedAt === undefined),
        )
      ) {
        retry = setTimeout(() => {
          retry = undefined;
          schedule();
        }, 5000);
      }
    };
    const markStale = (node: Node): Node => ({
      ...node,
      stale: true,
      children: node.children?.map(markStale),
    });
    disposeReply = pi.events.on(`subagents:rpc:v1:reply:${requestId}`, finish);
    replyTimeout = setTimeout(() => finish(), config.refreshTimeoutMs);
    pi.events.emit("subagents:rpc:v1:request", { version: 1, requestId, method: "status" });
  };
  const eventNames = [
    "subagent:jobs-changed",
    "subagent:async-started",
    "subagent:async-complete",
    "subagent:child-status",
    "subagent:process-terminal",
    "subagents:rpc:v1:ready",
  ];
  pi.on("tool_execution_update", (event, context) => {
    if (stopped || context.mode !== "tui" || event.toolName !== "subagent") return;
    const incoming = (event.partialResult?.details as { progress?: any[] } | undefined)?.progress;
    if (!Array.isArray(incoming)) return;
    const progress = incoming
      .slice(0, LIMIT)
      .filter(
        (p) =>
          p &&
          typeof p === "object" &&
          Number.isSafeInteger(p.index) &&
          p.index >= 0 &&
          typeof p.agent === "string" &&
          typeof p.status === "string",
      );
    if (!progress.length) return;
    ctx = context;
    if (!foreground.has(event.toolCallId) && foreground.size >= LIMIT) return;
    const previous = foreground.get(event.toolCallId) ?? [];
    const endedAt = foregroundEndedAt.get(event.toolCallId) ?? new Map<string, number>();
    foregroundEndedAt.set(event.toolCallId, endedAt);
    for (const p of progress) {
      const id = String(p.index);
      if (terminal.has(p.status) && !endedAt.has(id)) endedAt.set(id, Date.now());
    }
    foreground.set(
      event.toolCallId,
      progress
        .filter((p) => p.status !== "detached")
        .map((p) => ({
          kind: "step",
          id: String(p.index),
          agent: text(p.agent),
          label: text(p.agent) || "agent",
          goal: text(p.task),
          state: text(p.status)!,
          startedAt:
            typeof p.durationMs === "number" && Number.isFinite(p.durationMs) && p.durationMs >= 0
              ? Date.now() - p.durationMs
              : undefined,
          endedAt: terminal.has(p.status) ? endedAt.get(String(p.index)) : undefined,
          progressText: text(p.progressText),
          model: text(p.model),
          tokens:
            typeof p.tokens === "number" && Number.isFinite(p.tokens) && p.tokens >= 0
              ? p.tokens
              : undefined,
          lastTool:
            text(p.currentTool) ||
            (Array.isArray(p.recentTools) ? text(p.recentTools.at(-1)?.tool) : undefined) ||
            previous.find((node) => node.id === String(p.index))?.lastTool,
          result: text(p.error),
          activity: {
            currentTool: text(p.currentTool),
            toolCount:
              typeof p.toolCount === "number" && Number.isFinite(p.toolCount) && p.toolCount >= 0
                ? p.toolCount
                : undefined,
            lastActivityAt:
              typeof p.lastActivityAt === "number" &&
              Number.isFinite(p.lastActivityAt) &&
              p.lastActivityAt >= 0
                ? p.lastActivityAt
                : undefined,
          },
        })),
    );

    if (!foregroundDraw)
      foregroundDraw = setTimeout(() => {
        foregroundDraw = undefined;
        draw();
      }, 100);
  });
  pi.on("tool_execution_end", (event) => {
    if (stopped || event.toolName !== "subagent") return;
    const incoming = (event.result?.details as { results?: any[] } | undefined)?.results;
    const results = Array.isArray(incoming)
      ? incoming
          .slice(0, LIMIT)
          .filter(
            (r) => r && typeof r === "object" && Number.isSafeInteger(r.index) && r.index >= 0,
          )
      : [];
    if (!foreground.has(event.toolCallId) && foreground.size >= LIMIT) return;
    const endedAt = foregroundEndedAt.get(event.toolCallId);
    foregroundEndedAt.delete(event.toolCallId);
    const nodes = foreground.get(event.toolCallId) ?? [];
    for (const result of Array.isArray(results) ? results : []) {
      if (
        typeof result.agent === "string" &&
        result.agent &&
        !nodes.some((node) => node.id === String(result.index))
      )
        nodes.push({
          kind: "step",
          id: String(result.index),
          agent: text(result.agent),
          label: text(result.agent)!,
          state: "unknown",
        });
    }
    if (!nodes.length) return;
    foreground.set(
      event.toolCallId,
      nodes
        .filter(
          (node) =>
            node.state !== "detached" &&
            !(
              Array.isArray(results) &&
              results.find((item) => String(item.index) === node.id)?.detached === true
            ),
        )
        .map((node) => {
          const result = Array.isArray(results)
            ? results.find((item) => String(item.index) === node.id)
            : undefined;
          const finalState = result
            ? result.interrupted === true
              ? "paused"
              : result.stopped === true
                ? "stopped"
                : result.acceptance?.status === "rejected"
                  ? "rejected"
                  : result.timedOut === true ||
                      (typeof result.exitCode === "number" &&
                        Number.isFinite(result.exitCode) &&
                        result.exitCode !== 0)
                    ? "failed"
                    : result.exitCode === 0
                      ? "completed"
                      : "unknown"
            : terminal.has(node.state)
              ? node.state
              : event.isError
                ? "failed"
                : "unknown";
          return {
            ...node,
            state: finalState,
            result: text(result?.error) || text(result?.finalOutput) || node.result,
            endedAt: node.endedAt ?? endedAt?.get(node.id!) ?? Date.now(),
            foregroundEnded: finalState === "paused",
          };
        }),
    );
    draw();
  });
  pi.registerCommand("subagent-cards", {
    description: "Toggle subagent cards or set compact/detailed mode",
    handler: async (args, context) => {
      if (args.trim() === "compact" || args.trim() === "detailed") {
        config.mode = args.trim() as Config["mode"];
        config.enabled = true;
      } else config.enabled = !config.enabled;
      ctx = context;
      draw();
    },
  });
  pi.on("session_start", async (_event, context) => {
    stopped = false;
    const currentGeneration = ++generation;
    disposeReply?.();
    disposeReply = undefined;
    if (replyTimeout) clearTimeout(replyTimeout);
    if (timer) clearTimeout(timer);
    if (retry) clearTimeout(retry);
    if (reconcile) clearTimeout(reconcile);
    if (foregroundDraw) clearTimeout(foregroundDraw);
    reconcile = undefined;
    foregroundDraw = undefined;
    lastVerifiedAt = undefined;
    replyTimeout = undefined;
    timer = undefined;
    retry = undefined;
    inFlight = false;
    dirty = false;
    roots = [];
    foreground.clear();
    foregroundEndedAt.clear();
    draw();
    unsubscribers.forEach((unsubscribe) => unsubscribe());
    unsubscribers = eventNames.map((event) => pi.events.on(event, schedule));
    config = { ...defaults };
    ctx = context;
    try {
      const input = JSON.parse(await readFile(join(getAgentDir(), "subagent-cards.json"), "utf8"));
      if (stopped || generation !== currentGeneration) return;
      for (const key of ["enabled", "animation", "metrics", "nerdFont"] as const)
        if (typeof input[key] === "boolean") config[key] = input[key];
      if (input.mode === "compact" || input.mode === "detailed") config.mode = input.mode;
      for (const key of [
        "maxAgents",
        "completedRetentionMs",
        "failedRetentionMs",
        "animationIntervalMs",
        "refreshTimeoutMs",
      ] as const)
        if (Number.isFinite(input[key]) && input[key] >= (key === "maxAgents" ? 1 : 0))
          config[key] = Math.min(key === "maxAgents" ? 20 : 86400000, Math.floor(input[key]));
      if (input.icons && typeof input.icons === "object" && !Array.isArray(input.icons))
        config.icons = Object.fromEntries(
          Object.entries(input.icons).filter(
            (entry): entry is [string, string] =>
              typeof entry[1] === "string" && entry[1].length <= 8,
          ),
        );
    } catch (error: any) {
      if (!stopped && generation === currentGeneration && error?.code !== "ENOENT")
        context.ui.notify("Invalid subagent-cards.json; using defaults", "warning");
    }
    if (!stopped && generation === currentGeneration) schedule();
  });
  pi.on("session_tree", () => {
    generation++;
    disposeReply?.();
    disposeReply = undefined;
    if (replyTimeout) clearTimeout(replyTimeout);
    if (retry) clearTimeout(retry);
    if (reconcile) clearTimeout(reconcile);
    if (foregroundDraw) clearTimeout(foregroundDraw);
    reconcile = undefined;
    foregroundDraw = undefined;
    lastVerifiedAt = undefined;
    replyTimeout = undefined;
    retry = undefined;
    inFlight = false;
    dirty = false;
    roots = [];
    foreground.clear();
    foregroundEndedAt.clear();
    draw();
    schedule();
  });
  pi.on("session_shutdown", () => {
    stopped = true;
    generation++;
    unsubscribers.forEach((unsubscribe) => unsubscribe());
    unsubscribers = [];
    disposeReply?.();
    if (replyTimeout) clearTimeout(replyTimeout);
    if (timer) clearTimeout(timer);
    if (retry) clearTimeout(retry);
    if (clock) clearInterval(clock);
    if (expiry) clearTimeout(expiry);
    if (reconcile) clearTimeout(reconcile);
    if (foregroundDraw) clearTimeout(foregroundDraw);
    reconcile = undefined;
    foregroundDraw = undefined;
    requestRender = undefined;
    lastVerifiedAt = undefined;
    replyTimeout = undefined;
    timer = undefined;
    retry = undefined;
    clock = undefined;
    expiry = undefined;
    inFlight = false;
    dirty = false;
    if (ctx?.mode === "tui") ctx.ui.setWidget("subagent-cards", undefined);
    ctx = undefined;
    roots = [];
    foreground.clear();
    foregroundEndedAt.clear();
  });
}
