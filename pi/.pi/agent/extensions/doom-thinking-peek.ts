import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { truncateToWidth } from "@earendil-works/pi-tui";
import { stripVTControlCharacters } from "node:util";

export function thinkingTail(content: unknown): string {
  if (!Array.isArray(content)) return "";
  const thinking = content
    .filter((part) => part?.type === "thinking" && typeof part.thinking === "string")
    .map((part) => part.thinking)
    .join("\n");
  return (
    Array.from(stripVTControlCharacters(thinking), (char) => {
      const code = char.codePointAt(0)!;
      return (code < 32 && code !== 10) || (code >= 127 && code <= 159) ? " " : char;
    })
      .join("")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
      .at(-1)
      ?.slice(-500) ?? ""
  );
}

export default function (pi: ExtensionAPI) {
  let lastUpdate = 0;
  const clear = (ctx: ExtensionContext) => {
    if (ctx.mode === "tui") ctx.ui.setWidget("doom-thinking-peek", undefined);
  };

  pi.on("message_start", (_event, ctx) => {
    lastUpdate = 0;
    clear(ctx);
  });
  pi.on("message_update", (event, ctx) => {
    if (ctx.mode !== "tui") return;
    if (event.assistantMessageEvent.type !== "thinking_delta") {
      if (event.assistantMessageEvent.type === "thinking_end") clear(ctx);
      return;
    }
    if (Date.now() - lastUpdate < 100) return;
    const tail = thinkingTail(event.message.content);
    if (!tail) return;
    lastUpdate = Date.now();
    ctx.ui.setWidget("doom-thinking-peek", (_tui, theme) => ({
      render: (width) => [truncateToWidth(theme.fg("muted", `󰧑 ${tail}`), width, "…")],
      invalidate() {},
    }));
  });
  pi.on("message_end", (_event, ctx) => clear(ctx));
  pi.on("agent_settled", (_event, ctx) => clear(ctx));
  pi.on("session_shutdown", (_event, ctx) => clear(ctx));
}
