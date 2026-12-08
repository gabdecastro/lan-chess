export type Color = "w" | "b";
export type ColorChoice = "w" | "b" | "random";
export type PieceType = "p" | "n" | "b" | "r" | "q" | "k";
export type PromotionPiece = "q" | "r" | "b" | "n";

export type MatchStatus = "waiting" | "active" | "finished";

export type EndReason =
  | "checkmate"
  | "timeout"
  | "resignation"
  | "abandonment"
  | "draw_agreement"
  | "stalemate"
  | "threefold_repetition"
  | "insufficient_material"
  | "fifty_move_rule";

export interface TimeControlPreset {
  id: string;
  label: string;
  category: "bullet" | "blitz" | "rapid" | "casual";
  initialMs: number | null;
  incrementMs: number;
}

export interface MoveEntry {
  ply: number;
  color: Color;
  san: string;
  from: string;
  to: string;
  fenAfter: string;
  flags: string;
  captured?: PieceType;
  promotion?: PromotionPiece;
}

export interface LegalTarget {
  to: string;
  isCapture: boolean;
  isPromotion: boolean;
  isCastle: boolean;
}

export interface CapturedSummary {
  byWhite: PieceType[];
  byBlack: PieceType[];
  whiteAdvantage: number;
}

export interface ClockSnapshot {
  enabled: boolean;
  whiteMs: number;
  blackMs: number;
  incrementMs: number;
  tickingColor: Color | null;
  serverTime: number;
}

export interface PlayerSeatInfo {
  name: string;
  connected: boolean;
  disconnectedAt: number | null;
  score: number;
  isBot?: boolean;
}

export interface ChatMessage {
  id: string;
  sender: string;
  role: "w" | "b" | "spectator" | "system";
  text: string;
  timestamp: number;
}

export interface MatchSnapshot {
  roomId: string;
  title: string;
  timeControl: TimeControlPreset;
  status: MatchStatus;
  fen: string;
  turn: Color;
  inCheck: boolean;
  kingSquares: { w: string; b: string };
  lastMove: { from: string; to: string; san: string; flags: string } | null;
  moves: MoveEntry[];
  legalMoves: Record<string, LegalTarget[]>;
  captured: CapturedSummary;
  clocks: ClockSnapshot;
  result: {
    winner: Color | "draw" | null;
    reason: EndReason | null;
  };
  players: {
    w: PlayerSeatInfo | null;
    b: PlayerSeatInfo | null;
  };
  spectatorCount: number;
  drawOfferedBy: Color | null;
  rematchOfferedBy: Color | null;
  chat: ChatMessage[];
  pgn: string;
}

export interface LobbyRoomSummary {
  roomId: string;
  title: string;
  status: MatchStatus;
  timeControl: TimeControlPreset;
  whiteName: string | null;
  blackName: string | null;
  moveCount: number;
  spectatorCount: number;
  createdAt: number;
}

export interface OnlinePlayerSummary {
  id: string;
  name: string;
  roomId: string | null;
  status: "lobby" | "playing" | "spectating";
}
