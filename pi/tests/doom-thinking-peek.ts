import assert from "node:assert/strict";
import thinkingPeek, { thinkingTail } from "../.pi/agent/extensions/doom-thinking-peek.ts";

export default function (pi: any) {
  pi.on("session_start", () => {
    try {
      assert.equal(
        thinkingTail([{ type: "thinking", thinking: "first\n\u001b[31mlast\u001b[0m" }]),
        "last",
      );
      assert.equal(thinkingTail([{ type: "text", text: "answer" }]), "");
      const handlers = new Map<string, Function>();
      thinkingPeek({ on: (name: string, handler: Function) => handlers.set(name, handler) } as any);
      let widget: any;
      const ctx = {
        mode: "tui",
        ui: {
          setWidget: (_key: string, value: any) => {
            widget = value;
          },
        },
      };
      handlers.get("message_update")!(
        {
          assistantMessageEvent: { type: "thinking_delta" },
          message: { content: [{ type: "thinking", thinking: "working" }] },
        },
        ctx,
      );
      assert.ok(widget);
      const component = widget({}, { fg: (_color: string, text: string) => text });
      assert.ok(component.render(10)[0].includes("working"));
      handlers.get("message_update")!({ assistantMessageEvent: { type: "thinking_end" } }, ctx);
      assert.equal(widget, undefined);
      console.log("thinking peek smoke passed");
      process.exit(0);
    } catch (error) {
      console.error(error);
      process.exit(1);
    }
  });
}
