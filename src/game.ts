import { Chess, type Square } from "chess.js";
import type {
  CapturedSummary,
  ClockSnapshot,
  Color,
  EndReason,
  LegalTarget,
  MatchStatus,
  MoveEntry,
  PieceType,
  PromotionPiece,
  TimeControlPreset,
} from "./types.js";

export const TIME_CONTROLS: TimeControlPreset[] = [
  { id: "bullet_1_0", label: "1 min", category: "bullet", initialMs: 60_000, incrementMs: 0 },
  { id: "bullet_2_1", label: "2 | 1", category: "bullet", initialMs: 120_000, incrementMs: 1_000 },
  { id: "blitz_3_0", label: "3 min", category: "blitz", initialMs: 180_000, incrementMs: 0 },
  { id: "blitz_3_2", label: "3 | 2", category: "blitz", initialMs: 180_000, incrementMs: 2_000 },
  { id: "blitz_5_0", label: "5 min", category: "blitz", initialMs: 300_000, incrementMs: 0 },
  { id: "rapid_10_0", label: "10 min", category: "rapid", initialMs: 600_000, incrementMs: 0 },
  { id: "rapid_15_10", label: "15 | 10", category: "rapid", initialMs: 900_000, incrementMs: 10_000 },
  { id: "casual", label: "Sem Relógio", category: "casual", initialMs: null, incrementMs: 0 },
];

const PIECE_VALUES: Record<PieceType, number> = {
  p: 1,
  n: 3,
  b: 3,
  r: 5,
  q: 9,
  k: 0,
};

const STARTING_COUNTS: Record<Exclude<PieceType, "k">, number> = {
  q: 1,
  r: 2,
  b: 2,
  n: 2,
  p: 8,
};

export function resolveTimeControl(id?: string): TimeControlPreset {
  return TIME_CONTROLS.find((tc) => tc.id === id) ?? TIME_CONTROLS[4]!;
}

export class ChessMatch {
  readonly timeControl: TimeControlPreset;
  private chess: Chess;
  status: MatchStatus = "waiting";
  winner: Color | "draw" | null = null;
  endReason: EndReason | null = null;

  moves: MoveEntry[] = [];
  drawOfferedBy: Color | null = null;
  rematchOfferedBy: Color | null = null;

  private whiteMs: number;
  private blackMs: number;
  private lastTickAt: number | null = null;

  constructor(timeControl: TimeControlPreset) {
    this.timeControl = timeControl;
    this.chess = new Chess();
    this.whiteMs = timeControl.initialMs ?? 0;
    this.blackMs = timeControl.initialMs ?? 0;
  }

  start(): void {
    if (this.status === "waiting") {
      this.status = "active";
    }
  }

  resetForRematch(now = Date.now()): void {
    this.chess = new Chess();
    this.status = "active";
    this.winner = null;
    this.endReason = null;
    this.moves = [];
    this.drawOfferedBy = null;
    this.rematchOfferedBy = null;
    this.whiteMs = this.timeControl.initialMs ?? 0;
    this.blackMs = this.timeControl.initialMs ?? 0;
    this.lastTickAt = null;
    void now;
  }

  get turn(): Color {
    return this.chess.turn();
  }

  get fen(): string {
    return this.chess.fen();
  }

  get inCheck(): boolean {
    return this.chess.inCheck();
  }

  private clocksTicking(): boolean {
    return (
      this.status === "active" &&
      this.timeControl.initialMs !== null &&
      this.moves.length >= 1 &&
      this.lastTickAt !== null
    );
  }

  syncClocks(now = Date.now()): boolean {
    if (!this.clocksTicking() || this.lastTickAt === null) {
      return false;
    }
    const elapsed = Math.max(0, now - this.lastTickAt);
    this.lastTickAt = now;

    if (this.turn === "w") {
      this.whiteMs = Math.max(0, this.whiteMs - elapsed);
      if (this.whiteMs === 0) {
        this.finishByTimeout("w");
        return true;
      }
    } else {
      this.blackMs = Math.max(0, this.blackMs - elapsed);
      if (this.blackMs === 0) {
        this.finishByTimeout("b");
        return true;
      }
    }
    return false;
  }

  private hasMatingMaterial(color: Color): boolean {
    let minorCount = 0;
    for (const row of this.chess.board()) {
      for (const cell of row) {
        if (!cell || cell.color !== color || cell.type === "k") continue;
        if (cell.type === "p" || cell.type === "r" || cell.type === "q") {
          return true;
        }
        minorCount += 1;
        if (minorCount >= 2) return true;
      }
    }
    return false;
  }

  private finishByTimeout(flaggedColor: Color): void {
    this.status = "finished";
    this.lastTickAt = null;
    this.drawOfferedBy = null;
    const opponent: Color = flaggedColor === "w" ? "b" : "w";
    if (this.hasMatingMaterial(opponent)) {
      this.winner = opponent;
      this.endReason = "timeout";
    } else {
      this.winner = "draw";
      this.endReason = "insufficient_material";
    }
  }

  makeMove(
    playerColor: Color,
    from: string,
    to: string,
    promotion?: PromotionPiece,
    now = Date.now(),
  ): { ok: true; move: MoveEntry } | { ok: false; error: string } {
    if (this.status !== "active") {
      return { ok: false, error: "A partida ainda não está ativa." };
    }
    if (this.syncClocks(now)) {
      return { ok: false, error: "Tempo esgotado." };
    }
    if (this.turn !== playerColor) {
      return { ok: false, error: "Não é a sua vez de jogar." };
    }

    let result;
    try {
      result = this.chess.move({
        from: from as Square,
        to: to as Square,
        promotion: promotion ?? "q",
      });
    } catch {
      return { ok: false, error: "Movimento ilegal." };
    }

    if (!result) {
      return { ok: false, error: "Movimento ilegal." };
    }

    // Apply Fischer increment once clock is running (or start clock after move 1)
    if (this.timeControl.initialMs !== null) {
      if (this.moves.length >= 1) {
        if (playerColor === "w") {
          this.whiteMs += this.timeControl.incrementMs;
        } else {
          this.blackMs += this.timeControl.incrementMs;
        }
      }
      this.lastTickAt = now;
    }

    // Any move clears an unanswered draw offer from the opponent
    if (this.drawOfferedBy && this.drawOfferedBy !== playerColor) {
      this.drawOfferedBy = null;
    }

    const entry: MoveEntry = {
      ply: this.moves.length + 1,
      color: playerColor,
      san: result.san,
      from: result.from,
      to: result.to,
      fenAfter: this.chess.fen(),
      flags: result.flags,
      captured: result.captured as PieceType | undefined,
      promotion: result.promotion as PromotionPiece | undefined,
    };
    this.moves.push(entry);

    this.evaluateTerminalBoardState();
    return { ok: true, move: entry };
  }

  private evaluateTerminalBoardState(): void {
    if (!this.chess.isGameOver()) return;

    this.status = "finished";
    this.lastTickAt = null;
    this.drawOfferedBy = null;

    if (this.chess.isCheckmate()) {
      this.winner = this.turn === "w" ? "b" : "w";
      this.endReason = "checkmate";
    } else if (this.chess.isStalemate()) {
      this.winner = "draw";
      this.endReason = "stalemate";
    } else if (this.chess.isThreefoldRepetition()) {
      this.winner = "draw";
      this.endReason = "threefold_repetition";
    } else if (this.chess.isInsufficientMaterial()) {
      this.winner = "draw";
      this.endReason = "insufficient_material";
    } else {
      this.winner = "draw";
      this.endReason = "fifty_move_rule";
    }
  }

  resign(color: Color, now = Date.now()): boolean {
    if (this.status !== "active") return false;
    this.syncClocks(now);
    if ((this.status as MatchStatus) === "finished") return false;
    this.status = "finished";
    this.lastTickAt = null;
    this.drawOfferedBy = null;
    this.winner = color === "w" ? "b" : "w";
    this.endReason = "resignation";
    return true;
  }

  claimAbandonment(claimingColor: Color, now = Date.now()): boolean {
    if (this.status !== "active") return false;
    this.syncClocks(now);
    if ((this.status as MatchStatus) === "finished") return false;
    this.status = "finished";
    this.lastTickAt = null;
    this.drawOfferedBy = null;
    this.winner = claimingColor;
    this.endReason = "abandonment";
    return true;
  }

  offerDraw(color: Color): boolean {
    if (this.status !== "active") return false;
    if (this.drawOfferedBy === color) return false;
    if (this.drawOfferedBy && this.drawOfferedBy !== color) {
      return this.acceptDraw();
    }
    this.drawOfferedBy = color;
    return true;
  }

  acceptDraw(now = Date.now()): boolean {
    if (this.status !== "active" || !this.drawOfferedBy) return false;
    this.syncClocks(now);
    if ((this.status as MatchStatus) === "finished") return false;
    this.status = "finished";
    this.lastTickAt = null;
    this.drawOfferedBy = null;
    this.winner = "draw";
    this.endReason = "draw_agreement";
    return true;
  }

  declineDraw(color: Color): boolean {
    if (!this.drawOfferedBy || this.drawOfferedBy === color) return false;
    this.drawOfferedBy = null;
    return true;
  }

  getClockSnapshot(now = Date.now()): ClockSnapshot {
    this.syncClocks(now);
    return {
      enabled: this.timeControl.initialMs !== null,
      whiteMs: Math.round(this.whiteMs),
      blackMs: Math.round(this.blackMs),
      incrementMs: this.timeControl.incrementMs,
      tickingColor: this.clocksTicking() ? this.turn : null,
      serverTime: now,
    };
  }

  getKingSquares(): { w: string; b: string } {
    let w = "e1";
    let b = "e8";
    const files = ["a", "b", "c", "d", "e", "f", "g", "h"];
    const board = this.chess.board();
    for (let r = 0; r < 8; r++) {
      for (let f = 0; f < 8; f++) {
        const piece = board[r]?.[f];
        if (piece?.type === "k") {
          const sq = `${files[f]}${8 - r}`;
          if (piece.color === "w") w = sq;
          else b = sq;
        }
      }
    }
    return { w, b };
  }

  getLegalMovesMap(): Record<string, LegalTarget[]> {
    if (this.status !== "active") return {};
    const verbose = this.chess.moves({ verbose: true });
    const map: Record<string, LegalTarget[]> = {};
    const seen = new Set<string>();

    for (const mv of verbose) {
      const key = `${mv.from}->${mv.to}`;
      if (seen.has(key)) continue;
      seen.add(key);

      const list = (map[mv.from] ??= []);
      list.push({
        to: mv.to,
        isCapture: mv.flags.includes("c") || mv.flags.includes("e"),
        isPromotion: mv.flags.includes("p"),
        isCastle: mv.flags.includes("k") || mv.flags.includes("q"),
      });
    }
    return map;
  }

  getCapturedSummary(): CapturedSummary {
    const remaining: Record<Color, Record<Exclude<PieceType, "k">, number>> = {
      w: { q: 0, r: 0, b: 0, n: 0, p: 0 },
      b: { q: 0, r: 0, b: 0, n: 0, p: 0 },
    };
    let whiteMaterial = 0;
    let blackMaterial = 0;

    for (const row of this.chess.board()) {
      for (const cell of row) {
        if (!cell || cell.type === "k") continue;
        remaining[cell.color][cell.type] += 1;
        if (cell.color === "w") whiteMaterial += PIECE_VALUES[cell.type];
        else blackMaterial += PIECE_VALUES[cell.type];
      }
    }

    const order: Array<Exclude<PieceType, "k">> = ["q", "r", "b", "n", "p"];
    const byWhite: PieceType[] = [];
    const byBlack: PieceType[] = [];

    for (const p of order) {
      const lostByBlack = Math.max(0, STARTING_COUNTS[p] - remaining.b[p]);
      for (let i = 0; i < lostByBlack; i++) byWhite.push(p);

      const lostByWhite = Math.max(0, STARTING_COUNTS[p] - remaining.w[p]);
      for (let i = 0; i < lostByWhite; i++) byBlack.push(p);
    }

    return {
      byWhite,
      byBlack,
      whiteAdvantage: whiteMaterial - blackMaterial,
    };
  }

  buildPgn(whiteName: string, blackName: string): string {
    const resultTag =
      this.winner === "w"
        ? "1-0"
        : this.winner === "b"
          ? "0-1"
          : this.winner === "draw"
            ? "1/2-1/2"
            : "*";

    const dateStr = new Date().toISOString().slice(0, 10).replaceAll("-", ".");
    const headers = [
      `[Event "LAN Chess Match (${this.timeControl.label})"]`,
      `[Site "Local Network"]`,
      `[Date "${dateStr}"]`,
      `[White "${whiteName}"]`,
      `[Black "${blackName}"]`,
      `[Result "${resultTag}"]`,
    ];

    const movePairs: string[] = [];
    for (let i = 0; i < this.moves.length; i += 2) {
      const moveNum = Math.floor(i / 2) + 1;
      const wSan = this.moves[i]!.san;
      const bSan = this.moves[i + 1]?.san;
      movePairs.push(bSan ? `${moveNum}. ${wSan} ${bSan}` : `${moveNum}. ${wSan}`);
    }
    const body = movePairs.length > 0 ? `${movePairs.join(" ")} ${resultTag}` : resultTag;
    return `${headers.join("\n")}\n\n${body}`;
  }
}
