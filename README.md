# Nexus Void

A dark hub for friends: shared chat, collaborative docs, multiplayer games, and a synced watch area — all in one room with a single invite code.

## Features

- **Hubs (rooms)** — create a hub, share the 6-character code or invite link, and everyone lands in the same space with a color-coded identity (up to 16 people per hub).
- **Shared chat** — three channels (`general`, `hangout`, `watch`) with live messages, typing indicators, member list and join/leave notes.
- **Collaborative docs** — block-based docs (text, heading, code) where edits stream to everyone in real time, with per-block "who's editing" presence. Rename docs and add/remove blocks live.
- **Multiplayer games** — Tic-Tac-Toe and Connect Four. Take a seat at a table, moves are validated on the server, and both players can start a rematch; rounds alternate who goes first.
- **Watch area** — a shared stage with three sources: *Void Drift* (an animated ambient canvas), direct video files (`.mp4`, `.webm`, `.ogg`, `.mov`), and YouTube links. Play, pause and seek stay in sync for everyone via server-timed state, with a dedicated `watch` chat channel alongside.
- **Dark theme** — deep-space violet/cyan palette, responsive down to mobile widths.

## Live-sharing limits on the current account

The account is on the **Free** plan with no Supabase project linked and no persistent disk:

- Real-time sharing works between friends **while the app is running** (the server keeps hub state in memory).
- Hub data resets whenever the app restarts or is redeployed — a hub code stops working until someone creates a new hub.
- Durable storage across restarts, accounts, or custom domains would need Supabase or a paid plan (Starter/Pro for persistent disks and domains).

## Run locally

```bash
npm install
npm start          # http://localhost:3000  (PORT env var overrides)
npm test           # node:test unit + socket integration suite
```

## How it works

- `server.js` — Express 5 static server + Socket.IO event wiring, rate limiting per socket, security headers, `/api/health` and `/api/rooms/:code`.
- `lib/hub.js` — in-memory hub state: rooms, members, chat, docs, games, watch clock, pruning.
- `lib/games.js` — pure rules for Tic-Tac-Toe and Connect Four.
- `lib/media.js` — strict validation of watch links (direct video files or YouTube only).
- `public/` — dependency-free ES-module frontend (`js/app.js` shell, `chat.js`, `docs.js`, `games.js`, `watch.js`, `store.js`, `util.js`) with the Socket.IO client.

### Socket events (client → server, ack replies `{ ok }` or `{ error }`)

`room:create`, `room:join`, `room:leave`, `chat:send`, `chat:typing`, `doc:create`, `doc:presence`, `doc:updateBlock`, `doc:addBlock`, `doc:removeBlock`, `doc:setTitle`, `game:create`, `game:join`, `game:leave`, `game:move`, `game:reset`, `watch:setSource`, `watch:control`.

Server → client: `room:state`, `room:members`, `chat:message`, `chat:system`, `chat:typing`, `doc:created`, `doc:op`, `doc:presence`, `game:updated`, `watch:state`.
