import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { visibleWidth } from "@earendil-works/pi-tui";
import { artworks, selectArtwork } from "../.pi/agent/extensions/doom-welcome/artworks.ts";
import welcome, { dashboardLines, gitSummary } from "../.pi/agent/extensions/doom-welcome.ts";

export default function (pi: any) {
  pi.on("session_start", async () => {
    const dir = mkdtempSync(join(tmpdir(), "doom-welcome-"));
    const git = (...args: string[]) => execFileSync("git", args, { cwd: dir, stdio: "ignore" });
    try {
      assert.equal(artworks.length, 12);
      assert.equal(new Set(artworks.map((art) => art.id)).size, 12);
      for (const art of artworks) {
        assert.ok(
          art.full.length <= 15 && art.compact.length <= 4,
          `${art.id} exceeds artwork footprint`,
        );
        assert.ok(
          [...art.full, ...art.compact].every((line) => visibleWidth(line) <= art.minWidth),
          `${art.id} exceeds minWidth`,
        );
      }
      assert.equal(selectArtwork(undefined, undefined, new Date(), () => 0.99)?.id, "ritual-altar");
      assert.equal(selectArtwork("disabled", undefined), undefined);
      for (const line of [...artworks[0].full, ...artworks[0].compact]) {
        assert.doesNotMatch(line, /S L O P|C U L T|BURN TOKENS|SUMMON BUGS/);
      }
      assert.equal(selectArtwork("fixed", "reaper")?.name, "Reaper");
      assert.equal(selectArtwork("fixed", "invalid")?.id, "horned-oracle");
      assert.equal(selectArtwork("random", undefined, new Date(), () => 0.99)?.id, "ritual-altar");
      assert.equal(
        selectArtwork("daily", undefined, new Date("2026-12-15T00:00:00Z"))?.id,
        selectArtwork("daily", undefined, new Date("2026-12-15T23:59:59Z"))?.id,
      );
      const signal = new AbortController().signal;
      assert.match((await gitSummary(dir, signal)).branch, /unavailable|not a worktree/);
      git("init", "-q");
      git("config", "user.email", "test@example.com");
      git("config", "user.name", "Test");
      writeFileSync(join(dir, "a"), "one");
      git("add", "a");
      assert.match((await gitSummary(dir, signal)).changes, /1 staged/);
      git("commit", "-qm", "first ritual");
      writeFileSync(join(dir, "a"), "two");
      writeFileSync(join(dir, "new"), "new");
      let summary = await gitSummary(dir, signal);
      assert.match(summary.changes, /0 staged · 1 changed · 1 untracked/);
      assert.match(summary.changes, /upstream unavailable/);
      assert.match(summary.lastCommit, /first ritual/);
      git("checkout", "--detach", "-q");
      summary = await gitSummary(dir, signal);
      assert.match(summary.branch, /^detached /);
      const fakeBin = mkdtempSync(join(tmpdir(), "doom-git-"));
      const oldPath = process.env.PATH;
      try {
        writeFileSync(join(fakeBin, "git"), "#!/bin/sh\nexec /bin/sleep 10\n");
        chmodSync(join(fakeBin, "git"), 0o755);
        process.env.PATH = fakeBin;
        const start = Date.now();
        assert.match((await gitSummary(dir, signal)).branch, /unavailable/);
        assert.ok(Date.now() - start < 5000, "Git timeout did not bound inspection");
      } finally {
        process.env.PATH = oldPath;
        rmSync(fakeBin, { recursive: true, force: true });
      }
      const theme = {
        fg: (_name: string, text: string) => `\x1b[35m${text}\x1b[0m`,
      } as any;
      const dashboard = {
        model: "模型 👩‍💻 \x1b]0;bad\x07",
        provider: "test",
        thinking: "high",
        workspace: dir,
        git: summary,
        sessions: [{ title: "ritual\n🌙 e\u0301", modified: new Date() }],
      };
      for (const art of [...artworks, undefined])
        for (const height of [24, 50])
          for (let width = 1; width <= 120; width++) {
            const lines = dashboardLines(theme, width, { ...dashboard, art }, height);
            assert.ok(
              lines.every((line) => visibleWidth(line) <= width),
              `overflow at ${width}`,
            );
            assert.ok(
              lines.every((line) => !line.includes("\x1b]")),
              "unsafe terminal sequence",
            );
          }
      const threeSessions = [0, 1, 2].map((i) => ({
        title: `ritual ${i}`,
        modified: new Date(),
      }));
      for (const width of [20, 32, 55, 69, 70, 80]) {
        for (const height of [1, 6, 7, 18, 24, 25, 39, 40, 50]) {
          const lines = dashboardLines(
            theme,
            width,
            { ...dashboard, art: artworks[0], sessions: threeSessions },
            height,
          );
          assert.ok(
            lines.length <= Math.max(0, height - 6),
            `height overflow ${width}x${height}: ${lines.length}`,
          );
          if (height >= 24 && width >= 32) {
            assert.ok(lines.some((line) => line.includes("S L O P  C U L T")));
            assert.ok(lines.some((line) => line.includes("SUMMONED MODEL")));
            assert.ok(lines.some((line) => line.includes("LAST SACRIFICE")));
          }
        }
      }
      const uncolored = { fg: (_name: string, text: string) => text } as any;
      const cathedral = artworks.find((art) => art.id === "doom-cathedral")!;
      const artWidth = Math.max(...cathedral.full.map((line) => visibleWidth(line)));
      const prefix = " ".repeat(Math.floor((80 - artWidth) / 2));
      const renderedCathedral = dashboardLines(uncolored, 80, { ...dashboard, art: cathedral }, 60);
      for (const line of cathedral.full)
        assert.ok(renderedCathedral.includes(prefix + line), `misaligned artwork: ${line}`);
      const populated = {
        ...dashboard,
        art: artworks[0],
        sessions: threeSessions,
      };
      const compactAtForty = dashboardLines(uncolored, 55, populated, 40).join("\n");
      assert.ok(compactAtForty.includes(artworks[0].compact[0].trim()));
      assert.ok(!compactAtForty.includes(artworks[0].full[0].trim()));
      const fullAtForty = dashboardLines(uncolored, 80, populated, 40).join("\n");
      assert.ok(fullAtForty.includes(artworks[0].full[0].trim()));
      const plainTheme = {
        fg: (name: string, text: string) => `<${name}>${text}</${name}>`,
      } as any;
      const marked = dashboardLines(
        plainTheme,
        80,
        {
          ...dashboard,
          art: artworks[0],
          sessions: [
            {
              title: "## **A [ritual](https://example.com)**",
              modified: new Date(),
            },
          ],
        },
        50,
      ).join("\n");
      assert.ok(marked.includes("A ritual"));
      assert.ok(!marked.includes("https://example.com"));
      assert.ok(marked.includes("<warning>0 staged · 1 changed"));
      assert.ok(marked.includes("BURN TOKENS · SUMMON BUGS"));
      const plain = dashboardLines(
        { fg: (_name: string, text: string) => text } as any,
        80,
        {
          ...dashboard,
          art: artworks[0],
          sessions: [{ title: "**ritual**", modified: new Date() }],
        },
        50,
      );
      assert.equal(visibleWidth(plain.find((line) => line.includes("† ritual")) ?? ""), 80);
      const handlers = new Map<string, Function>();
      welcome({
        on: (name: string, handler: Function) => handlers.set(name, handler),
      } as any);
      let component: any;
      let renders = 0;
      const ctx = {
        mode: "tui",
        cwd: dir,
        model: { name: "first", id: "first", provider: "test" },
        thinkingLevel: "high",
        sessionManager: {
          getSessionDir: () => join(dir, "sessions"),
          getSessionFile: () => undefined,
        },
        ui: {
          setHeader: (factory: Function) => {
            component?.dispose();
            component = factory({ requestRender: () => renders++ }, theme);
          },
        },
      };
      handlers.get("session_start")!({}, ctx);
      assert.ok(component.render(80).join("\n").includes("first"));
      const firstArtwork = component.render(80).slice(0, 4).join("\n");
      component.render(40);
      assert.equal(component.render(80).slice(0, 4).join("\n"), firstArtwork);
      handlers.get("model_select")!({
        model: { name: "second", id: "second", provider: "test" },
      });
      assert.ok(component.render(80).join("\n").includes("second"));
      handlers.get("session_shutdown")!({}, ctx);
      const before = renders;
      await new Promise((resolve) => setTimeout(resolve, 150));
      assert.equal(renders, before, "asynchronous update after shutdown");
      rmSync(dir, { recursive: true, force: true });
      console.log("doom welcome tests passed");
      process.exit(0);
    } catch (error) {
      rmSync(dir, { recursive: true, force: true });
      console.error(error);
      process.exit(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
}
