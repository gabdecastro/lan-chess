# ♞ LAN Chess — Local-Network Multiplayer Chess Platform

[![License: MIT](https://img.shields.io/badge/License-MIT-81b64c.svg)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.x-3178C6.svg)](tsconfig.json)

**LAN Chess** is a lightweight, **100% offline-capable local-network multiplayer chess platform** over WebSockets — bringing a Chess.com-style gameplay experience to friends, offices, classrooms, and homes sharing the same Wi-Fi or Ethernet LAN.

Zero accounts, zero external CDNs, and zero internet connection required. Start the server on one machine and anyone on the local network can scan the generated Wi-Fi QR Code or open `http://<local-ip>:3000` on their phone, tablet, or laptop to play immediately.

---

## Features

- **Automatic LAN Discovery & Offline QR Code:** Detects your private LAN IPv4 address (`192.168.x.x` / `10.x.x.x`) and renders an inline SVG QR Code so mobile players join in seconds.
- **Real-Time WebSocket Lobby:**
  - **1-Click Quick Play** across 8 presets (*Bullet 1+0, 2|1 · Blitz 3+0, 3|2, 5+0 · Rapid 10+0, 15|10 · Casual Unlimited*).
  - **Custom Rooms** with short 4-character codes (`#A7K9`), color preference (*White / Random / Black*), and direct shareable URLs (`/?room=A7K9`).
  - **Live Online Players & Spectator Mode** (`👁 Assistir`) for ongoing matches on the LAN.
- **Authoritative Server Engine (`chess.js`):**
  - Full FIDE rules validated server-side: Castling, *En Passant*, Pawn Promotion (`Q/R/B/N`), Check, Checkmate, Stalemate, Threefold Repetition, 50-Move Rule, and Insufficient Material.
  - **Millisecond Fischer Clocks** with increment and automatic timeout flag-fall detection.
  - **Wi-Fi Drop Resilience:** Persistent `localStorage` session token automatically restores your seat if you refresh the page or switch Wi-Fi access points.
- **Chess.com-Inspired Board UX:**
  - Crisp offline **Staunton SVG vector pieces** & 3 board themes (*Emerald*, *Classic Wood*, *Ocean Slate*).
  - Unified **Drag-and-Drop** (desktop mouse + mobile touchscreens) and **Click-to-Move** with legal-move dots, capture rings, last-move highlights, and King-in-check glow.
  - Synthesized **Web Audio API** acoustic sound effects (move, capture, castle, check, promotion, game start/end) — zero audio files required.
  - **Interactive SAN Move Scrubber** (`|<`, `<`, `>`, `>|` + keyboard `←`/`→`), captured material counter (`+3`), 1-click **PGN export**, Draw offers, 2-step safe Resign, **Rematch with automatic color swap**, and live Room Chat.

---

## Quickstart

```bash
# Install dependencies
pnpm install

# Start the LAN server (binds to 0.0.0.0:3000 by default)
pnpm start

# Or run in watch mode during development
pnpm dev
```

When started, the terminal prints both your local URL and the exact LAN URL to share:

```text
♟️  LAN Chess Server iniciado!
   Local:      http://localhost:3000
   Rede Local: http://192.168.1.42:3000
```

Custom port example:

```bash
PORT=8080 pnpm start
```

---

## Architecture

```mermaid
flowchart LR
  C1["Player A Browser\n(Laptop / Phone)"] <-->|"WebSocket /ws"| S["Node.js HTTP + WS Server\n(src/server.ts)"]
  C2["Player B Browser\n(Same Wi-Fi LAN)"] <-->|"WebSocket /ws"| S
  C3["Spectators\n(Same Wi-Fi LAN)"] <-->|"WebSocket /ws"| S
  S --> R["RoomManager\n(Seats, Tokens, Chat)"]
  R --> G["ChessMatch Engine\n(chess.js + Fischer Clocks)"]
  S --> N["LAN IPv4 & Offline SVG QR\n(src/network.ts)"]
```

---

## Testing & Typechecking

```bash
# Run TypeScript strict typecheck
pnpm typecheck

# Run unit + multi-client WebSocket integration tests (Vitest)
pnpm test
```

---

## License

MIT © Gabriel Castro
