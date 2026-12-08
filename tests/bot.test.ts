import { describe, expect, it } from "vitest";
import { chooseBotMove } from "../src/bot.js";
import { RoomManager } from "../src/rooms.js";

describe("Local Chess Bot & Room abandonment rules", () => {
  it("finds mate-in-1 on hard difficulty", () => {
    // Scholar's Mate setup: White has Qh5 and Bc4 aiming at f7
    const fen = "r1bqkbnr/pppp1ppp/2n5/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 3";
    const move = chooseBotMove(fen, "hard");
    expect(move).not.toBeNull();
    expect(move?.from).toBe("h5");
    expect(move?.to).toBe("f7");
  });

  it("captures an undefended hanging queen on medium/hard difficulty", () => {
    const fen = "4k3/8/8/3q4/4P3/8/8/4K3 w - - 0 1";
    const move = chooseBotMove(fen, "hard");
    expect(move).toEqual({ from: "e4", to: "d5", promotion: undefined });
  });

  it("enforces 30s grace period before allowing abandonment victory claim", () => {
    const rooms = new RoomManager();
    const { room } = rooms.createRoom({
      creatorToken: "tok_w",
      creatorName: "Alice",
      colorChoice: "w",
    });
    rooms.joinRoom({
      roomId: room.roomId,
      playerToken: "tok_b",
      playerName: "Bruno",
    });

    // Bruno disconnects at t = 10_000
    rooms.markDisconnected(room.roomId, "tok_b", 10_000);

    // Too early at t = 25_000 (15s elapsed < 30s)
    const early = rooms.handleClaimAbandonment(room.roomId, "tok_w", 25_000);
    expect(early.ok).toBe(false);

    // Valid after 31s at t = 41_000
    const valid = rooms.handleClaimAbandonment(room.roomId, "tok_w", 41_000);
    expect(valid.ok).toBe(true);
    expect(room.match.status).toBe("finished");
    expect(room.match.winner).toBe("w");
    expect(room.match.endReason).toBe("abandonment");
    expect(room.scores.get("tok_w")).toBe(1);
  });
});
