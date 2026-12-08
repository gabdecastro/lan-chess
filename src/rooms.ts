import crypto from "node:crypto";
import type { BotDifficulty } from "./bot.js";
import { ChessMatch, resolveTimeControl } from "./game.js";
import type {
  ChatMessage,
  Color,
  ColorChoice,
  LobbyRoomSummary,
  MatchSnapshot,
  PromotionPiece,
} from "./types.js";

const ROOM_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

export const ABANDON_CLAIM_GRACE_MS = 30_000;
export const STALE_ACTIVE_ROOM_TTL_MS = 5 * 60_000;

export interface SeatAssignment {
  token: string;
  name: string;
  connected: boolean;
  disconnectedAt: number | null;
  isBot?: boolean;
  botDifficulty?: "easy" | "medium" | "hard";
}

export interface RoomInstance {
  roomId: string;
  title: string;
  createdAt: number;
  match: ChessMatch;
  seats: {
    w: SeatAssignment | null;
    b: SeatAssignment | null;
  };
  scores: Map<string, number>;
  scoreRecordedForGame: boolean;
  spectatorTokens: Set<string>;
  chat: ChatMessage[];
}

export class RoomManager {
  private rooms = new Map<string, RoomInstance>();

  private generateRoomCode(): string {
    for (let attempt = 0; attempt < 50; attempt++) {
      let code = "";
      for (let i = 0; i < 4; i++) {
        const idx = crypto.randomInt(0, ROOM_ALPHABET.length);
        code += ROOM_ALPHABET[idx];
      }
      if (!this.rooms.has(code)) return code;
    }
    return crypto.randomBytes(3).toString("hex").toUpperCase();
  }

  createRoom(opts: {
    creatorToken: string;
    creatorName: string;
    timeControlId?: string;
    colorChoice?: ColorChoice;
    title?: string;
  }): { room: RoomInstance; assignedColor: Color } {
    const roomId = this.generateRoomCode();
    const timeControl = resolveTimeControl(opts.timeControlId);
    const match = new ChessMatch(timeControl);

    const choice = opts.colorChoice ?? "random";
    const assignedColor: Color =
      choice === "random" ? (crypto.randomInt(0, 2) === 0 ? "w" : "b") : choice;

    const cleanTitle = opts.title?.trim().slice(0, 40) || `Mesa de ${opts.creatorName}`;
    const seat: SeatAssignment = {
      token: opts.creatorToken,
      name: opts.creatorName,
      connected: true,
      disconnectedAt: null,
    };

    const room: RoomInstance = {
      roomId,
      title: cleanTitle,
      createdAt: Date.now(),
      match,
      seats: {
        w: assignedColor === "w" ? seat : null,
        b: assignedColor === "b" ? seat : null,
      },
      scores: new Map([[opts.creatorToken, 0]]),
      scoreRecordedForGame: false,
      spectatorTokens: new Set(),
      chat: [],
    };

    this.addSystemMessage(
      room,
      `${opts.creatorName} criou a sala #${roomId} (${timeControl.label}). Aguardando oponente na rede local...`,
    );
    this.rooms.set(roomId, room);
    return { room, assignedColor };
  }

  createBotRoom(opts: {
    creatorToken: string;
    creatorName: string;
    difficulty?: BotDifficulty;
    timeControlId?: string;
    colorChoice?: ColorChoice;
  }): { room: RoomInstance; assignedColor: Color; botColor: Color } {
    const difficulty: BotDifficulty =
      opts.difficulty === "easy" || opts.difficulty === "hard" ? opts.difficulty : "medium";
    const diffLabels: Record<BotDifficulty, string> = {
      easy: "Fácil",
      medium: "Médio",
      hard: "Difícil",
    };
    const botName = `🤖 Bot (${diffLabels[difficulty]})`;

    const { room, assignedColor } = this.createRoom({
      creatorToken: opts.creatorToken,
      creatorName: opts.creatorName,
      timeControlId: opts.timeControlId ?? "rapid_10_0",
      colorChoice: opts.colorChoice,
      title: `${opts.creatorName} vs ${botName}`,
    });

    const botColor: Color = assignedColor === "w" ? "b" : "w";
    const botToken = `bot:${room.roomId}`;
    room.seats[botColor] = {
      token: botToken,
      name: botName,
      connected: true,
      disconnectedAt: null,
      isBot: true,
      botDifficulty: difficulty,
    };
    room.scores.set(botToken, 0);
    room.chat.length = 0;
    room.match.start();
    this.addSystemMessage(
      room,
      `Partida contra ${botName} iniciada! Espectadores na rede local também podem assistir.`,
    );
    return { room, assignedColor, botColor };
  }

  joinRoom(opts: {
    roomId: string;
    playerToken: string;
    playerName: string;
    asSpectator?: boolean;
  }):
    | { ok: true; room: RoomInstance; role: "w" | "b" | "spectator"; startedNow: boolean }
    | { ok: false; error: string } {
    const code = opts.roomId.trim().replace(/^#/, "").toUpperCase();
    const room = this.rooms.get(code);
    if (!room) {
      return { ok: false, error: `Sala #${code} não encontrada.` };
    }

    // Reconnection to existing seat
    if (room.seats.w?.token === opts.playerToken) {
      room.seats.w.connected = true;
      room.seats.w.disconnectedAt = null;
      room.seats.w.name = opts.playerName;
      room.spectatorTokens.delete(opts.playerToken);
      return { ok: true, room, role: "w", startedNow: false };
    }
    if (room.seats.b?.token === opts.playerToken) {
      room.seats.b.connected = true;
      room.seats.b.disconnectedAt = null;
      room.seats.b.name = opts.playerName;
      room.spectatorTokens.delete(opts.playerToken);
      return { ok: true, room, role: "b", startedNow: false };
    }

    // Take open seat unless explicitly joining as spectator
    if (!opts.asSpectator && room.match.status === "waiting") {
      const openColor: Color | null = !room.seats.w ? "w" : !room.seats.b ? "b" : null;
      if (openColor) {
        room.seats[openColor] = {
          token: opts.playerToken,
          name: opts.playerName,
          connected: true,
          disconnectedAt: null,
        };
        if (!room.scores.has(opts.playerToken)) {
          room.scores.set(opts.playerToken, 0);
        }
        room.spectatorTokens.delete(opts.playerToken);
        let startedNow = false;
        if (room.seats.w && room.seats.b) {
          room.match.start();
          startedNow = true;
          const colorLabel = openColor === "w" ? "Brancas" : "Pretas";
          this.addSystemMessage(
            room,
            `${opts.playerName} assumiu as ${colorLabel}. Partida iniciada!`,
          );
        }
        return { ok: true, room, role: openColor, startedNow };
      }
    }

    room.spectatorTokens.add(opts.playerToken);
    return { ok: true, room, role: "spectator", startedNow: false };
  }

  quickPlay(opts: {
    playerToken: string;
    playerName: string;
    timeControlId?: string;
  }): { room: RoomInstance; role: "w" | "b"; created: boolean; startedNow: boolean } {
    const targetTc = opts.timeControlId;
    for (const room of this.rooms.values()) {
      if (room.match.status !== "waiting") continue;
      if (room.seats.w?.token === opts.playerToken || room.seats.b?.token === opts.playerToken) {
        continue;
      }
      if (targetTc && room.match.timeControl.id !== targetTc) continue;

      const joined = this.joinRoom({
        roomId: room.roomId,
        playerToken: opts.playerToken,
        playerName: opts.playerName,
      });
      if (joined.ok && (joined.role === "w" || joined.role === "b")) {
        return {
          room: joined.room,
          role: joined.role,
          created: false,
          startedNow: joined.startedNow,
        };
      }
    }

    const { room, assignedColor } = this.createRoom({
      creatorToken: opts.playerToken,
      creatorName: opts.playerName,
      timeControlId: targetTc,
      colorChoice: "random",
    });
    return { room, role: assignedColor, created: true, startedNow: false };
  }

  markDisconnected(roomId: string, playerToken: string, now = Date.now()): void {
    const room = this.rooms.get(roomId);
    if (!room) return;
    if (room.seats.w?.token === playerToken) {
      room.seats.w.connected = false;
      room.seats.w.disconnectedAt = now;
    } else if (room.seats.b?.token === playerToken) {
      room.seats.b.connected = false;
      room.seats.b.disconnectedAt = now;
    }
    room.spectatorTokens.delete(playerToken);
    this.pruneRoomIfAbandoned(room, now);
  }

  leaveRoom(roomId: string, playerToken: string, now = Date.now()): void {
    const room = this.rooms.get(roomId);
    if (!room) return;

    if (room.match.status === "waiting") {
      if (room.seats.w?.token === playerToken || room.seats.b?.token === playerToken) {
        this.rooms.delete(roomId);
        return;
      }
    }

    if (room.seats.w?.token === playerToken) {
      room.seats.w.connected = false;
      room.seats.w.disconnectedAt = now;
    } else if (room.seats.b?.token === playerToken) {
      room.seats.b.connected = false;
      room.seats.b.disconnectedAt = now;
    }
    room.spectatorTokens.delete(playerToken);
    this.pruneRoomIfAbandoned(room, now);
  }

  private pruneRoomIfAbandoned(room: RoomInstance, now = Date.now()): void {
    const wHumanConnected = Boolean(room.seats.w?.connected && !room.seats.w.isBot);
    const bHumanConnected = Boolean(room.seats.b?.connected && !room.seats.b.isBot);
    if (wHumanConnected || bHumanConnected || room.spectatorTokens.size > 0) {
      return;
    }
    if (room.match.status !== "active") {
      this.rooms.delete(room.roomId);
      return;
    }
    // Both humans disconnected from an active game: clean up immediately if vs bot, or after TTL
    if (room.seats.w?.isBot || room.seats.b?.isBot) {
      this.rooms.delete(room.roomId);
      return;
    }
    const wDisc = room.seats.w?.disconnectedAt ?? now;
    const bDisc = room.seats.b?.disconnectedAt ?? now;
    if (now - Math.max(wDisc, bDisc) >= STALE_ACTIVE_ROOM_TTL_MS) {
      this.rooms.delete(room.roomId);
    }
  }

  getPlayerColor(room: RoomInstance, playerToken: string): Color | null {
    if (room.seats.w?.token === playerToken) return "w";
    if (room.seats.b?.token === playerToken) return "b";
    return null;
  }

  handleMove(
    roomId: string,
    playerToken: string,
    from: string,
    to: string,
    promotion?: PromotionPiece,
    now = Date.now(),
  ): { ok: true; room: RoomInstance } | { ok: false; error: string } {
    const room = this.rooms.get(roomId);
    if (!room) return { ok: false, error: "Sala não encontrada." };
    const color = this.getPlayerColor(room, playerToken);
    if (!color) return { ok: false, error: "Apenas os jogadores da mesa podem mover peças." };

    const res = room.match.makeMove(color, from, to, promotion, now);
    if (!res.ok) return res;

    if (room.match.status === "finished") {
      this.announceGameOver(room);
    }
    return { ok: true, room };
  }

  handleOfferRematch(
    roomId: string,
    playerToken: string,
  ): { ok: boolean; restarted: boolean; room?: RoomInstance } {
    const room = this.rooms.get(roomId);
    if (!room || room.match.status !== "finished") {
      return { ok: false, restarted: false };
    }
    const color = this.getPlayerColor(room, playerToken);
    if (!color || !room.seats.w || !room.seats.b) {
      return { ok: false, restarted: false };
    }

    const oppColor: Color = color === "w" ? "b" : "w";
    const oppSeat = room.seats[oppColor];
    if (
      oppSeat?.isBot ||
      (room.match.rematchOfferedBy && room.match.rematchOfferedBy !== color)
    ) {
      // Swap seats for fair alternating colors!
      const prevWhite = room.seats.w;
      room.seats.w = room.seats.b;
      room.seats.b = prevWhite;
      room.scoreRecordedForGame = false;
      room.match.resetForRematch();
      this.addSystemMessage(
        room,
        `Revanche iniciada! Cores invertidas: ${room.seats.w.name} (Brancas) vs ${room.seats.b.name} (Pretas).`,
      );
      return { ok: true, restarted: true, room };
    }

    room.match.rematchOfferedBy = color;
    const playerName = room.seats[color]?.name ?? "Jogador";
    this.addSystemMessage(room, `${playerName} convidou para uma revanche.`);
    return { ok: true, restarted: false, room };
  }

  addChatMessage(
    room: RoomInstance,
    playerToken: string,
    senderName: string,
    rawText: string,
  ): ChatMessage | null {
    const text = rawText.trim().slice(0, 280);
    if (!text) return null;
    const color = this.getPlayerColor(room, playerToken);
    const msg: ChatMessage = {
      id: crypto.randomUUID(),
      sender: senderName,
      role: color ?? "spectator",
      text,
      timestamp: Date.now(),
    };
    room.chat.push(msg);
    if (room.chat.length > 80) {
      room.chat.splice(0, room.chat.length - 80);
    }
    return msg;
  }

  addSystemMessage(room: RoomInstance, text: string): void {
    room.chat.push({
      id: crypto.randomUUID(),
      sender: "Sistema",
      role: "system",
      text,
      timestamp: Date.now(),
    });
    if (room.chat.length > 80) {
      room.chat.splice(0, room.chat.length - 80);
    }
  }

  handleClaimAbandonment(
    roomId: string,
    playerToken: string,
    now = Date.now(),
    graceMs = ABANDON_CLAIM_GRACE_MS,
  ): { ok: true; room: RoomInstance } | { ok: false; error: string } {
    const room = this.rooms.get(roomId);
    if (!room || room.match.status !== "active") {
      return { ok: false, error: "A partida não está em andamento." };
    }
    const color = this.getPlayerColor(room, playerToken);
    if (!color) {
      return { ok: false, error: "Apenas jogadores da partida podem reivindicar vitória." };
    }
    const oppColor: Color = color === "w" ? "b" : "w";
    const oppSeat = room.seats[oppColor];
    if (!oppSeat || oppSeat.connected || oppSeat.disconnectedAt === null) {
      return { ok: false, error: "O oponente continua conectado na sala." };
    }
    const elapsed = now - oppSeat.disconnectedAt;
    if (elapsed < graceMs) {
      const remainingSec = Math.ceil((graceMs - elapsed) / 1000);
      return {
        ok: false,
        error: `Aguarde mais ${remainingSec}s para reivindicar vitória por abandono.`,
      };
    }
    if (!room.match.claimAbandonment(color, now)) {
      return { ok: false, error: "Não foi possível encerrar a partida." };
    }
    this.announceGameOver(room);
    return { ok: true, room };
  }

  private recordSeriesScore(room: RoomInstance): void {
    if (room.scoreRecordedForGame || room.match.status !== "finished") return;
    room.scoreRecordedForGame = true;
    const wToken = room.seats.w?.token;
    const bToken = room.seats.b?.token;
    if (room.match.winner === "w" && wToken) {
      room.scores.set(wToken, (room.scores.get(wToken) ?? 0) + 1);
    } else if (room.match.winner === "b" && bToken) {
      room.scores.set(bToken, (room.scores.get(bToken) ?? 0) + 1);
    } else if (room.match.winner === "draw") {
      if (wToken) room.scores.set(wToken, (room.scores.get(wToken) ?? 0) + 0.5);
      if (bToken) room.scores.set(bToken, (room.scores.get(bToken) ?? 0) + 0.5);
    }
  }

  announceGameOver(room: RoomInstance): void {
    this.recordSeriesScore(room);
    const { winner, endReason } = room.match;
    const wName = room.seats.w?.name ?? "Brancas";
    const bName = room.seats.b?.name ?? "Pretas";
    const winnerName = winner === "w" ? wName : winner === "b" ? bName : null;

    const reasonLabels: Record<string, string> = {
      checkmate: "Xeque-mate",
      timeout: "Tempo esgotado",
      resignation: "Desistência",
      abandonment: "Abandono de partida",
      draw_agreement: "Empate por comum acordo",
      stalemate: "Empate por afogamento",
      threefold_repetition: "Empate por tripla repetição",
      insufficient_material: "Empate por material insuficiente",
      fifty_move_rule: "Empate pela regra dos 50 lances",
    };
    const label = (endReason && reasonLabels[endReason]) ?? "Fim de jogo";
    const summary = winnerName ? `${label}! Vitória de ${winnerName}.` : `${label}!`;
    this.addSystemMessage(room, summary);
  }

  tickAllClocks(now = Date.now()): RoomInstance[] {
    const timedOutRooms: RoomInstance[] = [];
    for (const room of Array.from(this.rooms.values())) {
      if (room.match.status === "active" && room.match.syncClocks(now)) {
        this.announceGameOver(room);
        timedOutRooms.push(room);
      }
      this.pruneRoomIfAbandoned(room, now);
    }
    return timedOutRooms;
  }

  getRoom(roomId: string): RoomInstance | undefined {
    return this.rooms.get(roomId.trim().replace(/^#/, "").toUpperCase());
  }

  getSnapshot(room: RoomInstance, now = Date.now()): MatchSnapshot {
    const clocks = room.match.getClockSnapshot(now);
    const lastEntry = room.match.moves.at(-1) ?? null;
    const whiteName = room.seats.w?.name ?? "Aguardando...";
    const blackName = room.seats.b?.name ?? "Aguardando...";

    return {
      roomId: room.roomId,
      title: room.title,
      timeControl: room.match.timeControl,
      status: room.match.status,
      fen: room.match.fen,
      turn: room.match.turn,
      inCheck: room.match.inCheck,
      kingSquares: room.match.getKingSquares(),
      lastMove: lastEntry
        ? {
            from: lastEntry.from,
            to: lastEntry.to,
            san: lastEntry.san,
            flags: lastEntry.flags,
          }
        : null,
      moves: room.match.moves,
      legalMoves: room.match.getLegalMovesMap(),
      captured: room.match.getCapturedSummary(),
      clocks,
      result: {
        winner: room.match.winner,
        reason: room.match.endReason,
      },
      players: {
        w: room.seats.w
          ? {
              name: room.seats.w.name,
              connected: room.seats.w.connected,
              disconnectedAt: room.seats.w.disconnectedAt,
              score: room.scores.get(room.seats.w.token) ?? 0,
              isBot: room.seats.w.isBot,
            }
          : null,
        b: room.seats.b
          ? {
              name: room.seats.b.name,
              connected: room.seats.b.connected,
              disconnectedAt: room.seats.b.disconnectedAt,
              score: room.scores.get(room.seats.b.token) ?? 0,
              isBot: room.seats.b.isBot,
            }
          : null,
      },
      spectatorCount: room.spectatorTokens.size,
      drawOfferedBy: room.match.drawOfferedBy,
      rematchOfferedBy: room.match.rematchOfferedBy,
      chat: room.chat,
      pgn: room.match.buildPgn(whiteName, blackName),
    };
  }

  listLobbyRooms(): LobbyRoomSummary[] {
    const list: LobbyRoomSummary[] = [];
    for (const room of this.rooms.values()) {
      list.push({
        roomId: room.roomId,
        title: room.title,
        status: room.match.status,
        timeControl: room.match.timeControl,
        whiteName: room.seats.w?.name ?? null,
        blackName: room.seats.b?.name ?? null,
        moveCount: room.match.moves.length,
        spectatorCount: room.spectatorTokens.size,
        createdAt: room.createdAt,
      });
    }
    list.sort((a, b) => {
      const order = { waiting: 0, active: 1, finished: 2 };
      if (order[a.status] !== order[b.status]) {
        return order[a.status] - order[b.status];
      }
      return b.createdAt - a.createdAt;
    });
    return list;
  }
}
