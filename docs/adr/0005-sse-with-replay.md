# ADR 5: Server-Sent Events with replay

**Status:** accepted

**Context.** Dashboard updates travel one way, from server to browser. A browser that loses its connection must catch up without a gap, on any replica.

**Decision.** Use SSE. The snapshot includes a stream cursor read before the machine rows. The browser streams from that cursor and passes its last event id when it reconnects. The gateway subscribes, replays from the stream, then goes live. If the cursor is older than five minutes, it asks the browser for a fresh snapshot.

Each replica sends one frame per organisation every 250 ms, with the newest reading per machine. Alerts and offline events are never merged.

**Trade-offs.** Events can repeat, so the browser drops anything not newer than what it holds. Our code reconnects instead of the browser, because the browser's own retry has no jitter and stops after an error status.

**Alternatives.** WebSockets add two-way messaging this page does not need, and have no built-in event id. Polling alone is simpler, and is what the page falls back to when Redis is down.
