import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { WebSocket } from "ws";
import { createLanChessServer, type LanChessServerHandle } from "../src/server.js";

interface TestWsClient {
  ws: WebSocket;
  messages: Array<Record<string, any>>;
  send: (payload: Record<string, unknown>) => void;
  waitFor: (
    predicate: (msg: Record<string, any>) => boolean,
    timeoutMs?: number,
  ) => Promise<Record<string, any>>;
  close: () => Promise<void>;
}

async function connectClient(port: number): Promise<TestWsClient> {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`);
  const messages: Array<Record<string, any>> = [];
  const waiters: Array<{
    predicate: (msg: Record<string, any>) => boolean;
    resolve: (msg: Record<string, any>) => void;
  }> = [];

  ws.on("message", (raw) => {
    const parsed = JSON.parse(String(raw)) as Record<string, any>;
    messages.push(parsed);
    for (let i = waiters.length - 1; i >= 0; i--) {
      if (waiters[i]!.predicate(parsed)) {
        const [hit] = waiters.splice(i, 1);
        hit!.resolve(parsed);
      }
    }
  });

  await new Promise<void>((resolve, reject) => {
    ws.once("open", () => resolve());
    ws.once("error", reject);
  });

  return {
    ws,
    messages,
    send: (payload) => ws.send(JSON.stringify(payload)),
    waitFor: (predicate, timeoutMs = 4000) => {
      const existing = messages.find(predicate);
      if (existing) return Promise.resolve(existing);
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error("Timed out waiting for WebSocket message"));
        }, timeoutMs);
        waiters.push({
          predicate,
          resolve: (msg) => {
            clearTimeout(timer);
            resolve(msg);
          },
        });
      });
    },
    close: () =>
      new Promise<void>((resolve) => {
        if (ws.readyState === WebSocket.CLOSED) {
          resolve();
          return;
        }
        ws.once("close", () => resolve());
        ws.close();
      }),
  };
}

describe("LAN Chess HTTP & WebSocket multiplayer server", () => {
  let server: LanChessServerHandle;
  let port: number;

  beforeEach(async () => {
    server = createLanChessServer({ botDelayMs: 15 });
    port = await server.start(0, "127.0.0.1");
  });

  afterEach(async () => {
    await server.stop();
  });

  it("exposes health, LAN QR info, and static web UI assets", async () => {
    const health = await fetch(`http://127.0.0.1:${port}/api/health`).then((r) => r.json());
    expect(health.status).toBe("ok");

    const lanInfo = await fetch(`http://127.0.0.1:${port}/api/lan-info?room=A7K9`).then((r) =>
      r.json(),
    );
    expect(lanInfo.qrSvg).toContain("<svg");
    expect(lanInfo.inviteUrl).toContain("/?room=A7K9");
    expect(Array.isArray(lanInfo.timeControls)).toBe(true);

    const htmlRes = await fetch(`http://127.0.0.1:${port}/`);
    expect(htmlRes.status).toBe(200);
    const html = await htmlRes.text();
    expect(html).toContain("LAN Chess");
  });

  it("plays a full multiplayer match with spectators, reconnection, chat, and color-swap rematch", async () => {
    const alice = await connectClient(port);
    const bruno = await connectClient(port);
    const carlos = await connectClient(port);

    alice.send({ type: "hello", name: "Alice" });
    const aliceWelcome = await alice.waitFor((m) => m.type === "welcome");

    bruno.send({ type: "hello", name: "Bruno" });
    const brunoWelcome = await bruno.waitFor((m) => m.type === "welcome");

    carlos.send({ type: "hello", name: "Carlos" });
    await carlos.waitFor((m) => m.type === "welcome");

    // Alice creates a room choosing White
    alice.send({
      type: "create_room",
      timeControlId: "blitz_5_0",
      colorChoice: "w",
      title: "Desafio Wi-Fi",
    });
    const createdMsg = await alice.waitFor(
      (m) => m.type === "room_state" && m.snapshot.status === "waiting",
    );
    const roomId: string = createdMsg.snapshot.roomId;
    expect(createdMsg.role).toBe("w");

    // Bruno joins the room and becomes Black -> match starts!
    bruno.send({ type: "join_room", roomId });
    const activeMsg = await bruno.waitFor(
      (m) => m.type === "room_state" && m.snapshot.status === "active",
    );
    expect(activeMsg.role).toBe("b");

    // Carlos joins as spectator
    carlos.send({ type: "join_room", roomId, asSpectator: true });
    const specMsg = await carlos.waitFor(
      (m) => m.type === "room_state" && m.role === "spectator",
    );
    expect(specMsg.snapshot.spectatorCount).toBe(1);

    // Spectator cannot move pieces
    carlos.send({ type: "move", from: "e2", to: "e4" });
    const specErr = await carlos.waitFor((m) => m.type === "error");
    expect(specErr.message).toContain("Apenas os jogadores");

    // Simulate Bruno dropping Wi-Fi and reconnecting with his saved token
    await bruno.close();
    const brunoReconnected = await connectClient(port);
    brunoReconnected.send({
      type: "hello",
      token: brunoWelcome.token,
      name: "Bruno",
      roomId,
    });
    const restoredSeat = await brunoReconnected.waitFor(
      (m) => m.type === "room_state" && m.role === "b",
    );
    expect(restoredSeat.snapshot.players.b.connected).toBe(true);

    // Chat message broadcast
    alice.messages.length = 0;
    brunoReconnected.send({ type: "chat", text: "Bom jogo!" });
    const chatState = await alice.waitFor(
      (m) =>
        m.type === "room_state" &&
        m.snapshot.chat.some((c: { text: string }) => c.text === "Bom jogo!"),
    );
    expect(chatState.snapshot.roomId).toBe(roomId);

    // Play Fool's Mate over WebSockets
    alice.send({ type: "move", from: "f2", to: "f3" });
    await brunoReconnected.waitFor(
      (m) => m.type === "room_state" && m.snapshot.moves.length === 1,
    );

    brunoReconnected.send({ type: "move", from: "e7", to: "e5" });
    await alice.waitFor((m) => m.type === "room_state" && m.snapshot.moves.length === 2);

    alice.send({ type: "move", from: "g2", to: "g4" });
    await brunoReconnected.waitFor(
      (m) => m.type === "room_state" && m.snapshot.moves.length === 3,
    );

    brunoReconnected.send({ type: "move", from: "d8", to: "h4" });
    const checkmateState = await carlos.waitFor(
      (m) => m.type === "room_state" && m.snapshot.status === "finished",
    );
    expect(checkmateState.snapshot.result.winner).toBe("b");
    expect(checkmateState.snapshot.result.reason).toBe("checkmate");

    // Rematch swaps colors: Alice becomes Black ("b"), Bruno becomes White ("w")
    alice.messages.length = 0;
    brunoReconnected.messages.length = 0;
    alice.send({ type: "offer_rematch" });
    await brunoReconnected.waitFor(
      (m) => m.type === "room_state" && m.snapshot.rematchOfferedBy === "w",
    );

    brunoReconnected.send({ type: "offer_rematch" });
    const aliceNewRole = await alice.waitFor(
      (m) =>
        m.type === "room_state" &&
        m.snapshot.status === "active" &&
        m.snapshot.moves.length === 0,
    );
    expect(aliceNewRole.role).toBe("b");
    // Series score persists with player across color swaps (Bruno won game 1 -> score 1 as new White)
    expect(aliceNewRole.snapshot.players.w.score).toBe(1);
    expect(aliceNewRole.snapshot.players.b.score).toBe(0);
    expect(aliceWelcome.token).toBeTruthy();

    await alice.close();
    await brunoReconnected.close();
    await carlos.close();
  });

  it("supports direct LAN challenges, multi-tab presence safety, and solo bot replies", async () => {
    const p1TabA = await connectClient(port);
    const p1TabB = await connectClient(port);
    const p2 = await connectClient(port);

    p1TabA.send({ type: "hello", name: "Marina" });
    const p1Welcome = await p1TabA.waitFor((m) => m.type === "welcome");

    // Second tab sharing Marina's token
    p1TabB.send({ type: "hello", token: p1Welcome.token, name: "Marina" });
    await p1TabB.waitFor((m) => m.type === "welcome");

    p2.send({ type: "hello", name: "Lucas" });
    const p2Welcome = await p2.waitFor((m) => m.type === "welcome");

    // Marina challenges Lucas directly from the lobby
    p1TabA.send({
      type: "challenge_player",
      targetPlayerId: p2Welcome.playerId,
      timeControlId: "blitz_3_2",
    });
    const received = await p2.waitFor((m) => m.type === "challenge_received");
    expect(received.fromName).toBe("Marina");

    // Lucas accepts -> both players enter an active room automatically
    p2.send({
      type: "respond_challenge",
      challengeId: received.challengeId,
      accept: true,
    });
    const started = await p1TabA.waitFor(
      (m) => m.type === "room_state" && m.snapshot.status === "active",
    );
    const challengeRoomId: string = started.snapshot.roomId;

    // Tab B joins the same room, then closes — Marina must remain connected via Tab A!
    p1TabB.send({ type: "join_room", roomId: challengeRoomId });
    await p1TabB.waitFor((m) => m.type === "room_state");
    await p1TabB.close();

    const roomAfterTabClose = server.rooms.getRoom(challengeRoomId)!;
    const marinaColor = server.rooms.getPlayerColor(roomAfterTabClose, p1Welcome.token)!;
    expect(roomAfterTabClose.seats[marinaColor]?.connected).toBe(true);

    // Lucas starts a solo bot match as White and receives an automatic Black reply
    p2.messages.length = 0;
    p2.send({ type: "play_bot", difficulty: "easy", colorChoice: "w" });
    const botStart = await p2.waitFor(
      (m) => m.type === "room_state" && m.snapshot.players.b?.isBot === true,
    );
    expect(botStart.role).toBe("w");

    p2.send({ type: "move", from: "e2", to: "e4" });
    const botReplied = await p2.waitFor(
      (m) => m.type === "room_state" && m.snapshot.moves.length === 2,
    );
    expect(botReplied.snapshot.turn).toBe("w");

    await p1TabA.close();
    await p2.close();
  });
});
