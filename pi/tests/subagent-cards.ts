import assert from "node:assert/strict";
import { visibleWidth } from "@earendil-works/pi-tui";
import { agentNodes, cardLines, visibleRoots } from "../.pi/agent/extensions/subagent-cards.ts";

export default function (pi: any) {
  pi.on("session_start", () => {
    const nodes = agentNodes([
      {
        kind: "workflow",
        label: "workflow",
        state: "running",
        children: [
          {
            id: "a",
            kind: "step",
            label: "Review 認証",
            agent: "reviewer",
            state: "running",
            activity: { currentTool: "read" },
          },
          { id: "b", kind: "step", label: "Test", agent: "worker", state: "failed", endedAt: 100 },
        ],
      },
    ]);
    for (const width of [20, 40, 60, 80, 120, 160]) {
      assert.ok(cardLines(nodes, width, 1000).every((line) => visibleWidth(line) <= width));
    }
    assert.match(cardLines(nodes, 80, 1000).join("\n"), /THE LEGION/);
    const responsive = [
      {
        kind: "step",
        label: "worker",
        agent: "worker",
        state: "running",
        model: "openai/a-very-long-model-name",
        activity: { currentTool: "read", toolCount: 7, lastActivityAt: 0 },
      },
    ];
    for (const width of [40, 60, 80, 120]) {
      const lines = cardLines(responsive, width, 1000);
      assert.ok(lines.every((line) => visibleWidth(line) <= width));
      assert.match(lines.join("\n"), /Tool: read/);
      assert.match(lines.join("\n"), /7 tools/);
      assert.match(lines.join("\n"), /activity 00:01 ago/);
    }
    const wrapped = cardLines(
      [
        {
          kind: "step",
          label: "worker",
          agent: "worker",
          state: "running",
          goal: "認証".repeat(60),
          progressText: "進捗".repeat(60),
        },
      ],
      40,
      0,
    );
    assert.ok(wrapped.every((line) => visibleWidth(line) <= 40));
    assert.equal(wrapped.filter((line) => line.includes("認証")).length, 2);
    assert.equal(wrapped.filter((line) => line.includes("進捗")).length, 2);
    assert.equal(wrapped.filter((line) => /認証|進捗/.test(line) && line.includes("…")).length, 2);
    assert.equal(
      visibleRoots([{ kind: "step", label: "paused", state: "paused", endedAt: 0 }], 999999).length,
      1,
    );
    console.log("subagent cards smoke passed");
    process.exit(0);
  });
}
