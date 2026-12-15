import { execFile } from "node:child_process";
import { basename } from "node:path";
import { stripVTControlCharacters } from "node:util";
import {
  type ExtensionAPI,
  SessionManager,
  type Theme,
  VERSION,
} from "@earendil-works/pi-coding-agent";
import { replaceControlCharacters, truncateToWidth, visibleWidth } from "@earendil-works/pi-tui";

import { type Artwork, selectArtwork } from "./doom-welcome/artworks.ts";

type GitSummary = { branch: string; changes: string; lastCommit: string };
type Dashboard = {
  model: string;
  provider: string;
  thinking: string;
  workspace: string;
  git: GitSummary;
  sessions: { title: string; modified: Date }[] | undefined;
  art: Artwork | undefined;
};

function command(cwd: string, args: string[], signal: AbortSignal): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile(
      "git",
      args,
      { cwd, encoding: "utf8", timeout: 2000, maxBuffer: 1024 * 1024, signal },
      (error, stdout) => resolve(error ? undefined : stdout.trimEnd()),
    );
  });
}

export async function gitSummary(cwd: string, signal: AbortSignal): Promise<GitSummary> {
  const [inside, status, branch, head, divergence, commit] = await Promise.all([
    command(cwd, ["rev-parse", "--is-inside-work-tree"], signal),
    command(cwd, ["status", "--porcelain=v1", "-z", "--untracked-files=normal"], signal),
    command(cwd, ["symbolic-ref", "--quiet", "--short", "HEAD"], signal),
    command(cwd, ["rev-parse", "--short", "HEAD"], signal),
    command(cwd, ["rev-list", "--left-right", "--count", "@{upstream}...HEAD"], signal),
    command(cwd, ["log", "-1", "--format=%h · %cr · %s"], signal),
  ]);
  if (inside !== "true")
    return {
      branch: "Git unavailable or not a worktree",
      changes: "unavailable",
      lastCommit: "unavailable",
    };
  let changes = "status unavailable";
  if (status !== undefined) {
    let staged = 0,
      modified = 0,
      untracked = 0;
    const entries = status.split("\0");
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      if (!entry) continue;
      if (entry.startsWith("??")) untracked++;
      else {
        if (entry[0] !== " ") staged++;
        if (entry[1] !== " ") modified++;
        if (entry[0] === "R" || entry[0] === "C" || entry[1] === "R" || entry[1] === "C") i++;
      }
    }
    changes = `${staged} staged · ${modified} changed · ${untracked} untracked`;
    if (divergence && /^\d+\s+\d+$/.test(divergence)) {
      const [behind, ahead] = divergence.split(/\s+/);
      changes += ` · ↑${ahead} ↓${behind}`;
    } else changes += " · upstream unavailable";
  }
  return {
    branch: branch || (head ? `detached ${head}` : "branch unavailable"),
    changes,
    lastCommit: commit || "commit unavailable or no history",
  };
}

function safe(text: string): string {
  return replaceControlCharacters(stripVTControlCharacters(text)).replace(/\s+/g, " ").trim();
}

export function dashboardLines(
  theme: Theme,
  width: number,
  dashboard: Dashboard,
  height = 24,
): string[] {
  width = Math.max(0, Math.floor(width));
  const budget = Math.max(0, Math.floor(height) - 6);
  if (!width || !budget) return [];
  const fit = (text: string, size = width) => truncateToWidth(text, Math.max(0, size), "…");
  const center = (text: string) =>
    " ".repeat(Math.max(0, Math.floor((width - visibleWidth(text)) / 2))) + fit(text);
  const color = (name: Parameters<Theme["fg"]>[0], text: string) => theme.fg(name, text);
  if (width < 32)
    return [
      fit(color("accent", "SLOP CULT · BURN TOKENS")),
      fit(color("text", safe(dashboard.model))),
      fit(color("dim", safe(dashboard.git.branch))),
    ].slice(0, budget);
  const body = Math.min(width, 80);
  const pad = " ".repeat(Math.floor((width - body) / 2));
  const line = (text: string) => pad + fit(text, body);
  const rule = () => line(color("border", "─".repeat(body)));
  const field = (label: string, value: string) =>
    `${color("accent", label)} ${color("text", safe(value))}`;
  const model = [
    field("SUMMONED MODEL", dashboard.model),
    field("Provider", dashboard.provider),
    field("Thinking", dashboard.thinking),
  ];
  const realm = [
    field("CURSED REALM", basename(dashboard.workspace) || dashboard.workspace),
    color("dim", safe(dashboard.workspace)),
    field("Branch", dashboard.git.branch),
  ];
  const cards =
    body >= 70
      ? model.map((left, i) => {
          const col = Math.floor((body - 3) / 2);
          const clipped = fit(left, col);
          return line(
            clipped +
              " ".repeat(Math.max(0, col - visibleWidth(clipped))) +
              color("border", " │ ") +
              fit(realm[i], body - col - 3),
          );
        })
      : [...model, ...realm].map(line);
  const now = Date.now();
  const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });
  const sessions = (dashboard.sessions ?? []).map(({ title, modified }) => {
    const minutes = Math.max(0, Math.floor((now - modified.getTime()) / 60_000));
    const time = !Number.isFinite(minutes)
      ? "unknown"
      : minutes < 60
        ? relative.format(-minutes, "minute")
        : minutes < 1440
          ? relative.format(-Math.floor(minutes / 60), "hour")
          : relative.format(-Math.floor(minutes / 1440), "day");
    const suffix = ` · ${time}`;
    const cleanTitle = safe(title)
      .replace(/!?\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/[`*_~#]/g, "")
      .trim();
    const clipped = fit(cleanTitle, body - 2 - visibleWidth(suffix));
    return line(
      color("accent", "† ") +
        color("text", clipped) +
        " ".repeat(Math.max(0, body - 2 - visibleWidth(clipped) - visibleWidth(suffix))) +
        color("dim", suffix),
    );
  });
  const artLines = (full: boolean) => {
    if (!dashboard.art || width < dashboard.art.minWidth) return [];
    const lines = full ? dashboard.art.full : dashboard.art.compact;
    const footprint = full ? 15 : 4;
    const artWidth = Math.max(0, ...lines.map((text) => visibleWidth(text)));
    const left = " ".repeat(Math.max(0, Math.floor((width - artWidth) / 2)));
    return [...lines, ...Array(Math.max(0, footprint - lines.length)).fill("")].map(
      (text) => left + color("accent", text),
    );
  };
  const statusColor = dashboard.git.changes.startsWith("0 staged · 0 changed · 0 untracked")
    ? "success"
    : /^\d+ staged/.test(dashboard.git.changes)
      ? "warning"
      : "dim";
  const title = center(color("mdHeading", "S L O P  C U L T"));
  const slogan = center(color("dim", `BURN TOKENS · SUMMON BUGS  ·  v${VERSION}`));
  const motto = dashboard.art ? [center(color("dim", dashboard.art.motto))] : [];
  const status = line(color(statusColor, safe(dashboard.git.changes)));
  const sacrifice = line(field("LAST SACRIFICE", dashboard.git.lastCommit));
  const controls = line(color("dim", "[Shift+Tab] Plan  [/] Commands  [!] Bash"));
  const recent = line(color("accent", "RECENT RITUALS") + color("dim", " · /resume"));
  const full = [
    ...artLines(true),
    center(color("mdHeading", "S L O P  C U L T")),
    center(color("dim", `BURN TOKENS · SUMMON BUGS  ·  v${VERSION}`)),
    ...(dashboard.art ? [center(color("dim", dashboard.art.motto))] : []),
    rule(),
    ...cards,
    rule(),
    line(color("accent", "CHAOS REPORT")),
    line(color(statusColor, safe(dashboard.git.changes))),
    line(field("LAST SACRIFICE", dashboard.git.lastCommit)),
    rule(),
    line(color("accent", "RECENT RITUALS") + color("dim", " · /resume")),
    ...(sessions.length
      ? sessions
      : [
          line(
            color(
              "dim",
              dashboard.sessions ? "No recent rituals" : "Recent rituals unavailable or loading",
            ),
          ),
        ]),
    controls,
  ];
  if (height >= 40 && full.length <= budget) return full;

  const core = [title, slogan, ...cards, status, sacrifice, controls];
  if (core.length > budget) {
    return [
      title,
      cards[0],
      ...(body >= 70 ? [cards[2]] : [cards[3], cards[5]]),
      status,
      sacrifice,
      controls,
    ].slice(0, budget);
  }
  const art = artLines(false);
  const minimumRecent = sessions.length ? 2 : 0;
  const showArt = art.length > 0 && core.length + minimumRecent + art.length <= budget;
  const decoration = showArt ? art : [];
  const remaining = budget - core.length - decoration.length;
  const recentCount =
    sessions.length && remaining >= 2 ? Math.min(sessions.length, remaining - 1) : 0;
  const recentLines = recentCount ? [recent, ...sessions.slice(0, recentCount)] : [];
  const showMotto =
    showArt && core.length + recentLines.length + art.length + motto.length <= budget;
  return [
    ...decoration,
    title,
    slogan,
    ...(showMotto ? motto : []),
    ...cards,
    status,
    sacrifice,
    ...recentLines,
    controls,
  ];
}

export default function (pi: ExtensionAPI) {
  let stop = () => {};
  pi.on("session_start", (_event, ctx) => {
    stop();
    if (ctx.mode !== "tui") return;
    const controller = new AbortController();
    let active = true;
    let redraw = () => {};
    stop = () => {
      active = false;
      controller.abort();
    };
    const dashboard: Dashboard = {
      model: ctx.model?.name || ctx.model?.id || "No model selected",
      provider: ctx.model?.provider || "Unknown provider",
      thinking: ctx.thinkingLevel || "unknown",
      workspace: ctx.cwd,
      git: {
        branch: "inspecting…",
        changes: "inspecting…",
        lastCommit: "inspecting…",
      },
      sessions: undefined,
      art: selectArtwork(process.env.SLOP_CULT_ART_MODE, process.env.SLOP_CULT_ART),
    };
    ctx.ui.setHeader((tui, theme) => {
      redraw = () => tui.requestRender();
      return {
        render: (width) => dashboardLines(theme, width, dashboard, tui.terminal?.rows),
        invalidate() {},
        dispose: stop,
      };
    });
    void gitSummary(ctx.cwd, controller.signal).then((git) => {
      if (active) {
        dashboard.git = git;
        redraw();
      }
    });
    void SessionManager.list(
      ctx.cwd,
      ctx.sessionManager.getSessionDir(),
      undefined,
      controller.signal,
    )
      .then((sessions) => {
        if (!active) return;
        dashboard.sessions = sessions
          .filter((session) => session.path !== ctx.sessionManager.getSessionFile())
          .sort((a, b) => b.modified.getTime() - a.modified.getTime())
          .slice(0, 3)
          .map((session) => ({
            title: session.name || session.firstMessage || "Untitled session",
            modified: session.modified,
          }));
        redraw();
      })
      .catch(() => {});
    updateModel = (model, thinking) => {
      if (!active) return;
      if (model) {
        dashboard.model = model.name || model.id;
        dashboard.provider = model.provider;
      }
      if (thinking) dashboard.thinking = thinking;
      redraw();
    };
  });
  let updateModel: (
    model?: { name?: string; id: string; provider: string },
    thinking?: string,
  ) => void = () => {};
  pi.on("model_select", (event) => updateModel(event.model));
  pi.on("thinking_level_select", (event) => updateModel(undefined, event.level));
  pi.on("session_shutdown", () => stop());
}
