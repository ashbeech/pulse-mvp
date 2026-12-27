# Phase 3: live dashboard

## What was built

| Part | What it does | Start reading at |
| --- | --- | --- |
| Login | Encrypted cookie session, same answer for any failed login | `services/auth.service.ts` |
| Snapshot and history | Current state with a cursor, and bucketed charts | `services/fleet.service.ts` |
| Gateway | Rooms per organisation, one frame every 250 ms | `realtime/gateway.ts` |
| Replay | Reads what a browser missed, or asks it to start again | `realtime/replay.ts` |
| Live client | Snapshot, stream, reconnect, poll | `live/sse-client.ts` |
| Live store | Machines by id, safe to apply an event twice | `live/live-store.ts` |
| Pages | Fleet, machine and alerts | `features/fleet/FleetTable.tsx` |

## Terms to know

- **Snapshot and delta.** Load the whole state once, then apply changes.
- **Cursor.** A stream position. It is read before the data, so an overlap is possible but a gap is not.
- **Backpressure.** A browser that reads too slowly is disconnected before it uses up the server's memory.
- **Selective subscription.** Each table cell reads one value and renders only when that value changes.
- **Virtualisation.** The table holds 700 machines but only draws the visible rows.
- **Decoupled rates.** Events arrive continuously. The screen updates at most ten times a second.

## Problems this phase solves

- **An event arrives during replay.** The gateway subscribes before it reads the stream, holds live frames, then removes the overlap.
- **The gateway itself loses Redis.** Its browsers stay connected and would never know. The gateway remembers the last id, reads what it missed, and tells browsers when delivery is degraded.
- **An offline event arrives late.** It carries the machine's last sequence, so a browser holding a newer reading ignores it.

## How it was checked

- 64 unit tests and 51 integration tests pass.
- Isolation tests try to reach the other organisation over REST and SSE. Machine lookups answer 404, exactly as for a machine that does not exist.
- Ten clients replayed while 60 events arrived. Each received all 60 once, in order.
- In Chrome, the page showed 700 machines for Acme and 300 for Globex, about 0.2 to 0.4 seconds behind the readings.
