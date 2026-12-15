# THE LEGION

`subagent-cards.ts` complements `/subagents-fleet` using pi-subagents' version-1 status RPC and foreground tool progress. It does not control agents. `/subagent-cards` toggles visibility; `/subagent-cards compact` and `/subagent-cards detailed` select a view for the current session. No shortcut is registered.

Optional `subagent-cards.json` in Pi's configured agent directory (normally `~/.pi/agent/`; restart or `/reload` after editing):

```json
{
  "enabled": true,
  "mode": "detailed",
  "maxAgents": 3,
  "completedRetentionMs": 15000,
  "failedRetentionMs": 120000,
  "animation": true,
  "animationIntervalMs": 1000,
  "metrics": true,
  "nerdFont": true,
  "icons": {},
  "refreshTimeoutMs": 5000
}
```

Set `nerdFont` to false for ASCII agent and flame markers. `icons` maps agent names to glyphs. Durations are milliseconds in configuration. The animation interval is clamped to at least 250 ms; numeric settings are bounded. Results are session-local and best-effort, not a replacement for FleetView. Run `/reload` to reload the existing extension; no extra installation is needed when the dotfiles are stowed.

The public background snapshot does not provide token totals, context utilization, costs, or full results. Foreground progress can include tokens and model; final foreground output or errors appear in the recent list, clipped to the available width. Cards show up to two wrapped rows each for the task and current activity, then place metrics in unused rows and omit metrics that do not fit. Counts reflect the bounded visible snapshot and retained foreground results, not authoritative lifetime totals. A failed or timed-out status request marks the last background snapshot stale; while stale active cards remain, requests retry after five seconds plus the refresh debounce until one succeeds. Other refreshes are triggered by lifecycle events, with a 30-second reconciliation while background work is reported active to recover from missed events. Stale cards show elapsed time as last known at the last successful refresh. Interrupted foreground cards expire after the completed retention window; paused background cards remain visible while reported. Pi-subagents may drop completed async records before the configured retention window, especially across reloads.
