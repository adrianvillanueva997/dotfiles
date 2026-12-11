import assert from "node:assert/strict";
import { visibleWidth } from "@earendil-works/pi-tui";
import extension, {
  agentNodes,
  cardLines,
  rememberTools,
  visibleRoots,
} from "../.pi/agent/extensions/subagent-cards.ts";

export default function (pi: any) {
  pi.on("session_start", () => {
    try {
      const workflow = [
        {
          kind: "workflow",
          label: "workflow",
          state: "running",
          children: [
            {
              id: "a",
              kind: "step",
              label: "Review auth",
              agent: "reviewer",
              state: "running",
              activity: { currentTool: "read" },
            },
            { id: "b", kind: "step", label: "Test auth", agent: "worker", state: "failed" },
            { kind: "host-step", label: "check", state: "running" },
          ],
        },
      ];
      const nodes = agentNodes(workflow);
      assert.equal(nodes.length, 2);
      const output = cardLines(nodes, 80, 0).join("\n");
      assert.match(output, /Review auth/);
      assert.match(output, /Now: read/);
      assert.match(output, /✗ worker/);
      for (const width of [4, 20, 40, 80, 120])
        assert.ok(cardLines(nodes, width, 0).every((line) => visibleWidth(line) <= width));
      const states: string[] = [];
      cardLines(nodes, 80, 0, (state, line) => {
        states.push(state);
        return line;
      });
      assert.ok(states.includes("failed") && states.includes("running"));
      assert.equal(
        visibleRoots([{ kind: "subagent", label: "a", state: "complete", endedAt: 100 }], 10099)
          .length,
        1,
      );
      assert.equal(
        visibleRoots([{ kind: "subagent", label: "a", state: "complete", endedAt: 100 }], 10100)
          .length,
        0,
      );
      const previous = new Map<string, string>();
      rememberTools(workflow, new Map(), previous);
      const next = rememberTools(
        [
          {
            ...workflow[0],
            children: [{ ...workflow[0].children[0], activity: { toolCount: 2 } }],
          },
        ],
        previous,
      );
      assert.match(cardLines(agentNodes(next), 80, 0).join("\n"), /Last seen: read/);
      const handlers = new Map<string, Function>();
      const listeners = new Map<string, Function>();
      let widget: any;
      const fake: any = {
        on: (name: string, fn: Function) => handlers.set(name, fn),
        events: {
          on: (name: string, fn: Function) => {
            listeners.set(name, fn);
            return () => listeners.delete(name);
          },
          emit: (_name: string, request: any) =>
            listeners.get(`subagents:rpc:v1:reply:${request.requestId}`)?.({
              success: true,
              data: { asyncSnapshot: { version: 1, runs: workflow } },
            }),
        },
      };
      extension(fake);
      const ctx = {
        mode: "tui",
        ui: {
          setWidget: (_: string, value: any) => {
            widget = value;
          },
        },
      };
      handlers.get("session_start")!({}, ctx);
      setTimeout(() => {
        try {
          assert.ok(widget);
          handlers.get("tool_execution_update")!(
            {
              toolName: "subagent",
              toolCallId: "fg",
              partialResult: {
                details: {
                  progress: [
                    {
                      index: 0,
                      agent: "scout",
                      task: "Inspect files",
                      status: "running",
                      currentTool: "grep",
                      recentTools: [],
                    },
                  ],
                },
              },
            },
            ctx,
          );
          const rendered = widget({}, { fg: (_: string, text: string) => text })
            .render(120)
            .join("\n");
          assert.match(rendered, /Inspect files/);
          assert.match(rendered, /Now: grep/);
          handlers.get("tool_execution_end")!({ toolName: "subagent", toolCallId: "fg" });
          handlers.get("session_shutdown")!();
          assert.equal(widget, undefined);
          console.log("subagent cards smoke passed");
          process.exit(0);
        } catch (error) {
          console.error(error);
          process.exit(1);
        }
      }, 350);
    } catch (error) {
      console.error(error);
      process.exit(1);
    }
  });
}
