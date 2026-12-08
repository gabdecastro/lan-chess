import { Chess, type Move } from "chess.js";
import type { PromotionPiece } from "./types.js";

export type BotDifficulty = "easy" | "medium" | "hard";

const PIECE_SCORE: Record<string, number> = {
  p: 100,
  n: 320,
  b: 330,
  r: 500,
  q: 900,
  k: 20_000,
};

// Simplified Piece-Square Tables (from White's perspective, rank 8 -> rank 1)
const PAWN_PST = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [50, 50, 50, 50, 50, 50, 50, 50],
  [10, 10, 20, 30, 30, 20, 10, 10],
  [5, 5, 10, 25, 25, 10, 5, 5],
  [0, 0, 0, 22, 22, 0, 0, 0],
  [5, -5, -10, 0, 0, -10, -5, 5],
  [5, 10, 10, -20, -20, 10, 10, 5],
  [0, 0, 0, 0, 0, 0, 0, 0],
];

const KNIGHT_PST = [
  [-50, -40, -30, -30, -30, -30, -40, -50],
  [-40, -20, 0, 0, 0, 0, -20, -40],
  [-30, 0, 10, 15, 15, 10, 0, -30],
  [-30, 5, 15, 20, 20, 15, 5, -30],
  [-30, 0, 15, 20, 20, 15, 0, -30],
  [-30, 5, 10, 15, 15, 10, 5, -30],
  [-40, -20, 0, 5, 5, 0, -20, -40],
  [-50, -40, -30, -30, -30, -30, -40, -50],
];

const CENTER_CONTROL_PST = [
  [-20, -10, -10, -10, -10, -10, -10, -20],
  [-10, 0, 0, 0, 0, 0, 0, -10],
  [-10, 0, 10, 12, 12, 10, 0, -10],
  [-10, 5, 10, 16, 16, 10, 5, -10],
  [-10, 0, 10, 16, 16, 10, 0, -10],
  [-10, 10, 10, 12, 12, 10, 10, -10],
  [-10, 5, 0, 0, 0, 0, 5, -10],
  [-20, -10, -10, -10, -10, -10, -10, -20],
];

function positionalBonus(type: string, row: number, col: number, color: "w" | "b"): number {
  const r = color === "w" ? row : 7 - row;
  if (type === "p") return PAWN_PST[r]?.[col] ?? 0;
  if (type === "n") return KNIGHT_PST[r]?.[col] ?? 0;
  if (type === "b" || type === "q") return CENTER_CONTROL_PST[r]?.[col] ?? 0;
  return 0;
}

/**
 * Evaluate board from side-to-move's perspective (Negamax convention).
 */
function evaluateBoard(chess: Chess): number {
  if (chess.isCheckmate()) return -99_000;
  if (chess.isDraw()) return 0;

  let whiteTotal = 0;
  const board = chess.board();
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const cell = board[r]?.[c];
      if (!cell) continue;
      const val = (PIECE_SCORE[cell.type] ?? 0) + positionalBonus(cell.type, r, c, cell.color);
      whiteTotal += cell.color === "w" ? val : -val;
    }
  }
  return chess.turn() === "w" ? whiteTotal : -whiteTotal;
}

function scoreMoveOrdering(mv: Move): number {
  let score = 0;
  if (mv.captured) {
    score += 10 * (PIECE_SCORE[mv.captured] ?? 100) - (PIECE_SCORE[mv.piece] ?? 100);
  }
  if (mv.promotion) {
    score += PIECE_SCORE[mv.promotion] ?? 800;
  }
  if (mv.san.includes("+")) {
    score += 45;
  }
  return score;
}

function negamax(chess: Chess, depth: number, alpha: number, beta: number): number {
  if (depth === 0 || chess.isGameOver()) {
    return evaluateBoard(chess);
  }

  const moves = chess.moves({ verbose: true });
  moves.sort((a, b) => scoreMoveOrdering(b) - scoreMoveOrdering(a));

  let best = -Infinity;
  for (const mv of moves) {
    chess.move(mv);
    const val = -negamax(chess, depth - 1, -beta, -alpha);
    chess.undo();

    if (val > best) best = val;
    if (val > alpha) alpha = val;
    if (alpha >= beta) break;
  }
  return best;
}

export function chooseBotMove(
  fen: string,
  difficulty: BotDifficulty = "medium",
): { from: string; to: string; promotion?: PromotionPiece } | null {
  const chess = new Chess(fen);
  const legal = chess.moves({ verbose: true });
  if (legal.length === 0) return null;

  const depthByDiff: Record<BotDifficulty, number> = {
    easy: 1,
    medium: 2,
    hard: 3,
  };
  const noiseByDiff: Record<BotDifficulty, number> = {
    easy: 140,
    medium: 25,
    hard: 0,
  };

  const searchDepth = depthByDiff[difficulty];
  const jitter = noiseByDiff[difficulty];

  legal.sort((a, b) => scoreMoveOrdering(b) - scoreMoveOrdering(a));

  let bestMove = legal[0]!;
  let bestScore = -Infinity;
  let rootAlpha = -Infinity;

  for (const mv of legal) {
    chess.move(mv);
    const childBeta = jitter === 0 ? -rootAlpha : Infinity;
    let score = -negamax(chess, searchDepth - 1, -Infinity, childBeta);
    chess.undo();

    if (jitter > 0) {
      score += (Math.random() - 0.5) * jitter;
    }

    if (score > bestScore) {
      bestScore = score;
      bestMove = mv;
    }
    if (jitter === 0 && score > rootAlpha) {
      rootAlpha = score;
    }
  }

  return {
    from: bestMove.from,
    to: bestMove.to,
    promotion: (bestMove.promotion as PromotionPiece | undefined) ?? undefined,
  };
}
