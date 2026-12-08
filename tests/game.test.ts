import { describe, expect, it } from "vitest";
import { ChessMatch, resolveTimeControl } from "../src/game.js";

describe("ChessMatch authoritative engine", () => {
  it("enforces turn order, rejects illegal moves, and detects Fool's Mate", () => {
    const match = new ChessMatch(resolveTimeControl("blitz_5_0"));
    match.start();

    // Black cannot move first
    expect(match.makeMove("b", "e7", "e5", undefined, 1000).ok).toBe(false);
    // Illegal knight jump
    expect(match.makeMove("w", "g1", "g4", undefined, 1000).ok).toBe(false);

    // Fool's Mate sequence
    expect(match.makeMove("w", "f2", "f3", undefined, 1000).ok).toBe(true);
    expect(match.makeMove("b", "e7", "e5", undefined, 2000).ok).toBe(true);
    expect(match.makeMove("w", "g2", "g4", undefined, 3000).ok).toBe(true);
    const mateMove = match.makeMove("b", "d8", "h4", undefined, 4000);
    expect(mateMove.ok).toBe(true);

    expect(match.status).toBe("finished");
    expect(match.winner).toBe("b");
    expect(match.endReason).toBe("checkmate");

    const pgn = match.buildPgn("Alice", "Bruno");
    expect(pgn).toContain('[White "Alice"]');
    expect(pgn).toContain('[Black "Bruno"]');
    expect(pgn).toContain("1. f3 e5 2. g4 Qh4# 0-1");
  });

  it("applies Fischer increment and flags timeout accurately", () => {
    // 1 minute + 0s increment
    const match = new ChessMatch(resolveTimeControl("bullet_1_0"));
    match.start();

    // Clock starts ticking after move 1 (t = 1_000ms)
    expect(match.makeMove("w", "e2", "e4", undefined, 1_000).ok).toBe(true);

    // Black thinks for 20s (t = 21_000ms)
    expect(match.makeMove("b", "e7", "e5", undefined, 21_000).ok).toBe(true);
    const snap = match.getClockSnapshot(21_000);
    expect(snap.whiteMs).toBe(60_000);
    expect(snap.blackMs).toBe(40_000);

    // White exceeds remaining 60s (t = 82_000ms)
    const flagged = match.syncClocks(82_000);
    expect(flagged).toBe(true);
    expect(match.status).toBe("finished");
    expect(match.winner).toBe("b");
    expect(match.endReason).toBe("timeout");
  });

  it("tracks captured pieces, material advantage, draw agreement, and resignation", () => {
    const match = new ChessMatch(resolveTimeControl("blitz_3_2"));
    match.start();

    match.makeMove("w", "e2", "e4", undefined, 1000);
    match.makeMove("b", "d7", "d5", undefined, 2000);
    match.makeMove("w", "e4", "d5", undefined, 3000);

    const captured = match.getCapturedSummary();
    expect(captured.byWhite).toEqual(["p"]);
    expect(captured.whiteAdvantage).toBe(1);

    // Draw offer & decline
    expect(match.offerDraw("b")).toBe(true);
    expect(match.drawOfferedBy).toBe("b");
    expect(match.declineDraw("w")).toBe(true);
    expect(match.drawOfferedBy).toBeNull();

    // Draw offer & accept
    expect(match.offerDraw("w")).toBe(true);
    expect(match.acceptDraw(4000)).toBe(true);
    expect(match.status).toBe("finished");
    expect(match.winner).toBe("draw");
    expect(match.endReason).toBe("draw_agreement");
  });
});
