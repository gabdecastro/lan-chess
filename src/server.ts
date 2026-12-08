import crypto from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket, WebSocketServer } from "ws";
import { type BotDifficulty, chooseBotMove } from "./bot.js";
import { resolveTimeControl, TIME_CONTROLS } from "./game.js";
import { buildLanInfo } from "./network.js";
import { type RoomInstance, RoomManager } from "./rooms.js";
import type { ColorChoice, OnlinePlayerSummary, PromotionPiece } from "./types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_PUBLIC_DIR = path.resolve(__dirname, "../public");

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

interface PendingChallenge {
  challengeId: string;
  fromToken: string;
  fromName: string;
  toToken: string;
  timeControlId: string;
  createdAt: number;
}

interface ConnectedClient {
  ws: WebSocket;
  clientId: string;
  token: string;
  name: string;
  roomId: string | null;
  isAlive: boolean;
}

export interface LanChessServerHandle {
  httpServer: http.Server;
  wss: WebSocketServer;
  rooms: RoomManager;
  start: (port?: number, host?: string) => Promise<number>;
  stop: () => Promise<void>;
}

function sanitizeName(raw: unknown, fallbackSuffix: string): string {
  if (typeof raw !== "string") return `Jogador-${fallbackSuffix}`;
  const cleaned = raw.trim().replace(/\s+/g, " ").slice(0, 24);
  return cleaned || `Jogador-${fallbackSuffix}`;
}

export function createLanChessServer(opts?: {
  publicDir?: string;
  botDelayMs?: number;
}): LanChessServerHandle {
  const publicDir = path.resolve(opts?.publicDir ?? DEFAULT_PUBLIC_DIR);
  const botDelayMs = opts?.botDelayMs ?? 260;
  const rooms = new RoomManager();
  const clients = new Map<WebSocket, ConnectedClient>();
  const challenges = new Map<string, PendingChallenge>();
  const pendingBotTimers = new Set<NodeJS.Timeout>();
  let boundPort = 3000;

  function findClientsByToken(token: string): ConnectedClient[] {
    const matches: ConnectedClient[] = [];
    for (const c of clients.values()) {
      if (c.token === token) matches.push(c);
    }
    return matches;
  }

  function findClientById(clientId: string): ConnectedClient | undefined {
    for (const c of clients.values()) {
      if (c.clientId === clientId) return c;
    }
    return undefined;
  }

  function hasOtherTabInRoom(excludeWs: WebSocket, token: string, roomId: string): boolean {
    for (const [otherWs, other] of clients.entries()) {
      if (otherWs !== excludeWs && other.token === token && other.roomId === roomId) {
        return true;
      }
    }
    return false;
  }

  function sendJson(ws: WebSocket, payload: unknown): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  function listOnlinePlayers(): OnlinePlayerSummary[] {
    const byToken = new Map<string, OnlinePlayerSummary>();
    for (const c of clients.values()) {
      let status: OnlinePlayerSummary["status"] = "lobby";
      if (c.roomId) {
        const room = rooms.getRoom(c.roomId);
        if (room) {
          const color = rooms.getPlayerColor(room, c.token);
          status = color ? "playing" : "spectating";
        }
      }
      byToken.set(c.token, {
        id: c.clientId,
        name: c.name,
        roomId: c.roomId,
        status,
      });
    }
    return Array.from(byToken.values());
  }

  function broadcastLobby(): void {
    const payload = {
      type: "lobby_state",
      rooms: rooms.listLobbyRooms(),
      onlinePlayers: listOnlinePlayers(),
    };
    for (const c of clients.values()) {
      sendJson(c.ws, payload);
    }
  }

  function classifyMoveSound(room: RoomInstance): string {
    const lastMove = room.match.moves.at(-1);
    if (room.match.status === "finished") return "game_end";
    if (room.match.inCheck) return "check";
    if (lastMove?.promotion) return "promote";
    if (lastMove?.flags.includes("k") || lastMove?.flags.includes("q")) return "castle";
    if (lastMove?.captured) return "capture";
    return "move";
  }

  function scheduleBotTurnIfNeeded(room: RoomInstance): void {
    if (room.match.status !== "active") return;
    const turnSeat = room.seats[room.match.turn];
    if (!turnSeat?.isBot) return;

    const botToken = turnSeat.token;
    const difficulty = turnSeat.botDifficulty ?? "medium";
    const timer = setTimeout(() => {
      pendingBotTimers.delete(timer);
      const latestRoom = rooms.getRoom(room.roomId);
      if (!latestRoom || latestRoom.match.status !== "active") return;
      const activeSeat = latestRoom.seats[latestRoom.match.turn];
      if (!activeSeat?.isBot || activeSeat.token !== botToken) return;

      const chosen = chooseBotMove(latestRoom.match.fen, difficulty);
      if (!chosen) return;

      const res = rooms.handleMove(
        latestRoom.roomId,
        botToken,
        chosen.from,
        chosen.to,
        chosen.promotion,
      );
      if (res.ok) {
        broadcastRoom(latestRoom, classifyMoveSound(latestRoom));
        if ((latestRoom.match.status as string) === "finished") {
          broadcastLobby();
        }
      }
    }, botDelayMs);
    pendingBotTimers.add(timer);
  }

  function broadcastRoom(room: RoomInstance, soundHint?: string): void {
    const snapshot = rooms.getSnapshot(room);
    for (const c of clients.values()) {
      if (c.roomId !== room.roomId) continue;
      const seatColor = rooms.getPlayerColor(room, c.token);
      const role = seatColor ?? "spectator";
      sendJson(c.ws, {
        type: "room_state",
        role,
        soundHint: soundHint ?? null,
        snapshot,
      });
    }
  }

  const httpServer = http.createServer(async (req, res) => {
    try {
      const reqUrl = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);

      if (req.method === "GET" && reqUrl.pathname === "/api/health") {
        const body = JSON.stringify({
          status: "ok",
          onlinePlayers: clients.size,
          rooms: rooms.listLobbyRooms().length,
        });
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(body);
        return;
      }

      if (req.method === "GET" && reqUrl.pathname === "/api/lan-info") {
        const roomParam = reqUrl.searchParams.get("room") ?? undefined;
        const lanInfo = await buildLanInfo(boundPort, roomParam);
        const body = JSON.stringify({
          ...lanInfo,
          timeControls: TIME_CONTROLS,
        });
        res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
        res.end(body);
        return;
      }

      // Static file serving with strict path-boundary protection
      let decodedPathname: string;
      try {
        decodedPathname = decodeURIComponent(reqUrl.pathname);
      } catch {
        res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Bad Request");
        return;
      }

      const relativePath = decodedPathname === "/" ? "index.html" : decodedPathname.replace(/^\/+/, "");
      const resolvedPath = path.resolve(publicDir, relativePath);
      if (resolvedPath !== publicDir && !resolvedPath.startsWith(publicDir + path.sep)) {
        res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
        res.end("Forbidden");
        return;
      }

      let targetFile = resolvedPath;
      try {
        const stat = await fs.stat(targetFile);
        if (stat.isDirectory()) {
          targetFile = path.join(targetFile, "index.html");
        }
      } catch {
        // SPA fallback for index.html when extensionless route is requested
        if (!path.extname(relativePath)) {
          targetFile = path.join(publicDir, "index.html");
        } else {
          res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
          res.end("Not Found");
          return;
        }
      }

      const content = await fs.readFile(targetFile);
      const ext = path.extname(targetFile).toLowerCase();
      res.writeHead(200, {
        "Content-Type": MIME_TYPES[ext] ?? "application/octet-stream",
        "Cache-Control": "no-cache",
        "X-Content-Type-Options": "nosniff",
      });
      res.end(content);
    } catch {
      res.writeHead(500, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Internal Server Error");
    }
  });

  const wss = new WebSocketServer({
    server: httpServer,
    path: "/ws",
    maxPayload: 32 * 1024,
  });

  wss.on("connection", (ws) => {
    const shortId = crypto.randomBytes(2).toString("hex").toUpperCase();
    const client: ConnectedClient = {
      ws,
      clientId: crypto.randomUUID(),
      token: crypto.randomUUID(),
      name: `Jogador-${shortId}`,
      roomId: null,
      isAlive: true,
    };
    clients.set(ws, client);

    ws.on("pong", () => {
      client.isAlive = true;
    });

    ws.on("message", (raw) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(String(raw)) as Record<string, unknown>;
      } catch {
        sendJson(ws, { type: "error", message: "Payload JSON inválido." });
        return;
      }

      const msgType = msg.type;

      if (msgType === "hello") {
        if (typeof msg.token === "string" && msg.token.trim().length >= 8) {
          client.token = msg.token.trim();
        }
        client.name = sanitizeName(msg.name, shortId);

        sendJson(ws, {
          type: "welcome",
          playerId: client.clientId,
          token: client.token,
          name: client.name,
          timeControls: TIME_CONTROLS,
        });

        if (typeof msg.roomId === "string" && msg.roomId.trim()) {
          const joined = rooms.joinRoom({
            roomId: msg.roomId,
            playerToken: client.token,
            playerName: client.name,
          });
          if (joined.ok) {
            client.roomId = joined.room.roomId;
            broadcastRoom(joined.room, joined.startedNow ? "game_start" : undefined);
          }
        }
        broadcastLobby();
        return;
      }

      if (msgType === "set_name") {
        client.name = sanitizeName(msg.name, shortId);
        if (client.roomId) {
          const room = rooms.getRoom(client.roomId);
          if (room) {
            if (room.seats.w?.token === client.token) room.seats.w.name = client.name;
            if (room.seats.b?.token === client.token) room.seats.b.name = client.name;
            broadcastRoom(room);
          }
        }
        sendJson(ws, { type: "name_updated", name: client.name });
        broadcastLobby();
        return;
      }

      if (msgType === "create_room") {
        if (client.roomId) {
          rooms.leaveRoom(client.roomId, client.token);
        }
        const colorChoice: ColorChoice =
          msg.colorChoice === "w" || msg.colorChoice === "b" ? msg.colorChoice : "random";
        const { room } = rooms.createRoom({
          creatorToken: client.token,
          creatorName: client.name,
          timeControlId: typeof msg.timeControlId === "string" ? msg.timeControlId : undefined,
          colorChoice,
          title: typeof msg.title === "string" ? msg.title : undefined,
        });
        client.roomId = room.roomId;
        broadcastRoom(room);
        broadcastLobby();
        return;
      }

      if (msgType === "join_room") {
        if (typeof msg.roomId !== "string" || !msg.roomId.trim()) {
          sendJson(ws, { type: "error", message: "Informe o código da sala." });
          return;
        }
        if (client.roomId && client.roomId !== msg.roomId.trim().toUpperCase()) {
          rooms.leaveRoom(client.roomId, client.token);
        }
        const res = rooms.joinRoom({
          roomId: msg.roomId,
          playerToken: client.token,
          playerName: client.name,
          asSpectator: Boolean(msg.asSpectator),
        });
        if (!res.ok) {
          sendJson(ws, { type: "error", message: res.error });
          return;
        }
        client.roomId = res.room.roomId;
        broadcastRoom(res.room, res.startedNow ? "game_start" : undefined);
        broadcastLobby();
        return;
      }

      if (msgType === "quick_play") {
        if (client.roomId) {
          rooms.leaveRoom(client.roomId, client.token);
        }
        const res = rooms.quickPlay({
          playerToken: client.token,
          playerName: client.name,
          timeControlId: typeof msg.timeControlId === "string" ? msg.timeControlId : undefined,
        });
        client.roomId = res.room.roomId;
        broadcastRoom(res.room, res.startedNow ? "game_start" : undefined);
        broadcastLobby();
        return;
      }

      if (msgType === "play_bot") {
        if (client.roomId) {
          rooms.leaveRoom(client.roomId, client.token);
        }
        const difficulty: BotDifficulty =
          msg.difficulty === "easy" || msg.difficulty === "hard" ? msg.difficulty : "medium";
        const colorChoice: ColorChoice =
          msg.colorChoice === "w" || msg.colorChoice === "b" ? msg.colorChoice : "random";
        const { room } = rooms.createBotRoom({
          creatorToken: client.token,
          creatorName: client.name,
          difficulty,
          timeControlId: typeof msg.timeControlId === "string" ? msg.timeControlId : "rapid_10_0",
          colorChoice,
        });
        client.roomId = room.roomId;
        broadcastRoom(room, "game_start");
        broadcastLobby();
        scheduleBotTurnIfNeeded(room);
        return;
      }

      if (msgType === "challenge_player") {
        const targetId = typeof msg.targetPlayerId === "string" ? msg.targetPlayerId : "";
        const target = findClientById(targetId);
        if (!target || target.token === client.token) {
          sendJson(ws, { type: "error", message: "Jogador não disponível para desafio." });
          return;
        }
        if (target.roomId) {
          sendJson(ws, { type: "error", message: `${target.name} já está em uma mesa.` });
          return;
        }
        const tc = resolveTimeControl(
          typeof msg.timeControlId === "string" ? msg.timeControlId : undefined,
        );
        const challengeId = crypto.randomUUID();
        challenges.set(challengeId, {
          challengeId,
          fromToken: client.token,
          fromName: client.name,
          toToken: target.token,
          timeControlId: tc.id,
          createdAt: Date.now(),
        });

        for (const rc of findClientsByToken(target.token)) {
          sendJson(rc.ws, {
            type: "challenge_received",
            challengeId,
            fromName: client.name,
            timeControlLabel: tc.label,
          });
        }
        sendJson(ws, {
          type: "challenge_sent",
          challengeId,
          toName: target.name,
          timeControlLabel: tc.label,
        });
        return;
      }

      if (msgType === "respond_challenge") {
        const challengeId = typeof msg.challengeId === "string" ? msg.challengeId : "";
        const pending = challenges.get(challengeId);
        if (!pending || pending.toToken !== client.token) {
          sendJson(ws, { type: "error", message: "Este desafio expirou." });
          return;
        }
        challenges.delete(challengeId);

        const challengerSockets = findClientsByToken(pending.fromToken);
        if (!msg.accept) {
          for (const cs of challengerSockets) {
            sendJson(cs.ws, {
              type: "challenge_declined",
              byName: client.name,
            });
          }
          return;
        }

        const primaryChallenger = challengerSockets[0];
        if (!primaryChallenger) {
          sendJson(ws, { type: "error", message: "O desafiante desconectou." });
          return;
        }

        if (primaryChallenger.roomId) {
          rooms.leaveRoom(primaryChallenger.roomId, primaryChallenger.token);
        }
        if (client.roomId) {
          rooms.leaveRoom(client.roomId, client.token);
        }

        const { room } = rooms.createRoom({
          creatorToken: primaryChallenger.token,
          creatorName: primaryChallenger.name,
          timeControlId: pending.timeControlId,
          colorChoice: "random",
          title: `${primaryChallenger.name} vs ${client.name}`,
        });
        const joined = rooms.joinRoom({
          roomId: room.roomId,
          playerToken: client.token,
          playerName: client.name,
        });

        for (const cs of challengerSockets) {
          cs.roomId = room.roomId;
        }
        for (const ts of findClientsByToken(client.token)) {
          ts.roomId = room.roomId;
        }

        if (joined.ok) {
          broadcastRoom(room, "game_start");
          broadcastLobby();
        }
        return;
      }

      if (msgType === "leave_room") {
        if (client.roomId) {
          const oldId = client.roomId;
          client.roomId = null;
          rooms.leaveRoom(oldId, client.token);
          const remaining = rooms.getRoom(oldId);
          if (remaining) broadcastRoom(remaining);
          sendJson(ws, { type: "left_room" });
          broadcastLobby();
        }
        return;
      }

      if (!client.roomId) {
        sendJson(ws, { type: "error", message: "Você não está em nenhuma sala." });
        return;
      }

      const activeRoom = rooms.getRoom(client.roomId);
      if (!activeRoom) {
        client.roomId = null;
        sendJson(ws, { type: "left_room" });
        broadcastLobby();
        return;
      }

      if (msgType === "move") {
        const from = typeof msg.from === "string" ? msg.from : "";
        const to = typeof msg.to === "string" ? msg.to : "";
        const promo =
          msg.promotion === "q" ||
          msg.promotion === "r" ||
          msg.promotion === "b" ||
          msg.promotion === "n"
            ? (msg.promotion as PromotionPiece)
            : undefined;

        const res = rooms.handleMove(activeRoom.roomId, client.token, from, to, promo);
        if (!res.ok) {
          sendJson(ws, { type: "error", message: res.error });
          broadcastRoom(activeRoom);
          return;
        }

        broadcastRoom(activeRoom, classifyMoveSound(activeRoom));
        if (activeRoom.match.status === "finished") {
          broadcastLobby();
        } else {
          scheduleBotTurnIfNeeded(activeRoom);
        }
        return;
      }

      if (msgType === "resign") {
        const color = rooms.getPlayerColor(activeRoom, client.token);
        if (color && activeRoom.match.resign(color)) {
          rooms.announceGameOver(activeRoom);
          broadcastRoom(activeRoom, "game_end");
          broadcastLobby();
        }
        return;
      }

      if (msgType === "claim_abandonment") {
        const res = rooms.handleClaimAbandonment(activeRoom.roomId, client.token);
        if (!res.ok) {
          sendJson(ws, { type: "error", message: res.error });
          return;
        }
        broadcastRoom(res.room, "game_end");
        broadcastLobby();
        return;
      }

      if (msgType === "offer_draw") {
        const color = rooms.getPlayerColor(activeRoom, client.token);
        if (!color) return;
        const oppSeat = activeRoom.seats[color === "w" ? "b" : "w"];
        if (oppSeat?.isBot) {
          rooms.addSystemMessage(activeRoom, `${oppSeat.name} recusou o empate e quer jogar!`);
          broadcastRoom(activeRoom);
          return;
        }
        if (activeRoom.match.offerDraw(color)) {
          if ((activeRoom.match.status as string) === "finished") {
            rooms.announceGameOver(activeRoom);
            broadcastRoom(activeRoom, "game_end");
            broadcastLobby();
          } else {
            rooms.addSystemMessage(activeRoom, `${client.name} propôs empate.`);
            broadcastRoom(activeRoom, "notify");
          }
        }
        return;
      }

      if (msgType === "accept_draw") {
        const color = rooms.getPlayerColor(activeRoom, client.token);
        if (
          color &&
          activeRoom.match.drawOfferedBy &&
          activeRoom.match.drawOfferedBy !== color &&
          activeRoom.match.acceptDraw()
        ) {
          rooms.announceGameOver(activeRoom);
          broadcastRoom(activeRoom, "game_end");
          broadcastLobby();
        }
        return;
      }

      if (msgType === "decline_draw") {
        const color = rooms.getPlayerColor(activeRoom, client.token);
        if (color && activeRoom.match.declineDraw(color)) {
          rooms.addSystemMessage(activeRoom, `${client.name} recusou o pedido de empate.`);
          broadcastRoom(activeRoom);
        }
        return;
      }

      if (msgType === "offer_rematch") {
        const res = rooms.handleOfferRematch(activeRoom.roomId, client.token);
        if (res.ok && res.room) {
          broadcastRoom(res.room, res.restarted ? "game_start" : "notify");
          if (res.restarted) {
            broadcastLobby();
            scheduleBotTurnIfNeeded(res.room);
          }
        }
        return;
      }

      if (msgType === "chat") {
        if (typeof msg.text === "string") {
          const added = rooms.addChatMessage(activeRoom, client.token, client.name, msg.text);
          if (added) {
            broadcastRoom(activeRoom);
          }
        }
      }
    });

    ws.on("close", () => {
      clients.delete(ws);
      if (client.roomId) {
        const prevId = client.roomId;
        if (!hasOtherTabInRoom(ws, client.token, prevId)) {
          rooms.markDisconnected(prevId, client.token);
          const stillExists = rooms.getRoom(prevId);
          if (stillExists) {
            broadcastRoom(stillExists);
          }
        }
      }
      broadcastLobby();
    });
  });

  const clockInterval = setInterval(() => {
    const flagged = rooms.tickAllClocks();
    if (flagged.length > 0) {
      for (const room of flagged) {
        broadcastRoom(room, "game_end");
      }
      broadcastLobby();
    }
  }, 250);

  const heartbeatInterval = setInterval(() => {
    const now = Date.now();
    for (const [cid, ch] of challenges.entries()) {
      if (now - ch.createdAt > 60_000) challenges.delete(cid);
    }
    for (const [ws, client] of clients.entries()) {
      if (!client.isAlive) {
        ws.terminate();
        continue;
      }
      client.isAlive = false;
      ws.ping();
    }
  }, 25_000);

  async function start(port = 3000, host = "0.0.0.0"): Promise<number> {
    return new Promise<number>((resolve, reject) => {
      httpServer.once("error", reject);
      httpServer.listen(port, host, () => {
        const addr = httpServer.address();
        boundPort = typeof addr === "object" && addr ? addr.port : port;
        resolve(boundPort);
      });
    });
  }

  async function stop(): Promise<void> {
    clearInterval(clockInterval);
    clearInterval(heartbeatInterval);
    for (const t of pendingBotTimers) {
      clearTimeout(t);
    }
    pendingBotTimers.clear();
    for (const ws of clients.keys()) {
      ws.terminate();
    }
    clients.clear();
    await new Promise<void>((resolve) => wss.close(() => resolve()));
    if (httpServer.listening) {
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
    }
  }

  return { httpServer, wss, rooms, start, stop };
}
