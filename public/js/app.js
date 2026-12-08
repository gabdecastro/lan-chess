import { createBoardController } from "./board.js";
import { copyTextToClipboard, downloadTextFile, flashButtonLabel } from "./clipboard.js";
import { createLobbyController } from "./lobby.js";
import { formatCapturedPieces } from "./pieces.js";
import { createSoundEngine } from "./sound.js";

const INITIAL_FEN = "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1";

const END_REASON_PT = {
  checkmate: "Xeque-mate",
  timeout: "Tempo esgotado",
  resignation: "Desistência",
  abandonment: "Abandono do oponente",
  draw_agreement: "Empate por acordo",
  stalemate: "Empate por afogamento",
  threefold_repetition: "Empate por tripla repetição",
  insufficient_material: "Material insuficiente",
  fifty_move_rule: "Regra dos 50 lances",
};

// Progressive enhancement fallback for browsers without native <dialog closedby="any">
if (!("closedBy" in HTMLDialogElement.prototype)) {
  const outside = (e, dlg) => {
    const r = dlg.getBoundingClientRect();
    return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
  };
  for (const dlg of document.querySelectorAll('dialog[closedby="any"]')) {
    let pressedOutside = false;
    dlg.addEventListener("pointerdown", (e) => {
      pressedOutside = outside(e, dlg);
    });
    dlg.addEventListener("pointerup", (e) => {
      if (pressedOutside && outside(e, dlg)) dlg.close();
    });
  }
}

const sound = createSoundEngine();
const soundToggleBtn = document.getElementById("sound-toggle-btn");
function syncSoundBtn() {
  const on = sound.isEnabled();
  soundToggleBtn.textContent = on ? "Som: ON" : "Som: OFF";
  soundToggleBtn.setAttribute("aria-pressed", String(on));
}
syncSoundBtn();
soundToggleBtn.addEventListener("click", () => {
  sound.toggle();
  syncSoundBtn();
});

// Two-state system-aware color-scheme toggle
document.getElementById("theme-toggle-btn").addEventListener("click", () => {
  const meta = document.querySelector('meta[name="color-scheme"]');
  const sysDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
  const sysScheme = sysDark ? "dark" : "light";
  let stored = null;
  try {
    stored = localStorage.getItem("lan-chess-scheme");
  } catch {}
  const rendered = stored === "dark" || stored === "light" ? stored : sysScheme;
  const target = rendered === "dark" ? "light" : "dark";
  if (target === sysScheme) {
    try {
      localStorage.removeItem("lan-chess-scheme");
    } catch {}
    meta.content = "light dark";
  } else {
    try {
      localStorage.setItem("lan-chess-scheme", target);
    } catch {}
    meta.content = target;
  }
});

// Persistent player identity
function getStored(key) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
function setStored(key, val) {
  try {
    localStorage.setItem(key, val);
  } catch {}
}

let playerToken = getStored("lan-chess-token") || "";
let playerName = getStored("lan-chess-name") || "";

const nameInput = document.getElementById("player-name-input");
const saveNameBtn = document.getElementById("save-name-btn");
const wsStatusPill = document.getElementById("ws-status-pill");
const srAnnouncer = document.getElementById("sr-announcer");

const lobbyView = document.getElementById("lobby-view");
const matchView = document.getElementById("match-view");
const challengeBannerEl = document.getElementById("challenge-banner");

let ws = null;
let reconnectTimer = null;
let currentRoomSnapshot = null;
let currentRole = "spectator";
let lastAssignedRoleForOrientation = null;
let viewingPly = null; // null = live board; 0..moves.length = historical review
let clockSyncedPerfNow = performance.now();
let lastGameOverShownForMoveCount = -1;
let resignArmedUntil = 0;

function announce(text) {
  srAnnouncer.textContent = text;
}

function sendWs(payload) {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify(payload));
  }
}

const lobby = createLobbyController({
  onQuickPlay: (timeControlId) => sendWs({ type: "quick_play", timeControlId }),
  onCreateRoom: ({ title, timeControlId, colorChoice }) =>
    sendWs({ type: "create_room", title, timeControlId, colorChoice }),
  onJoinRoom: (roomId, asSpectator) =>
    sendWs({ type: "join_room", roomId, asSpectator }),
  onChallengePlayer: (targetPlayerId, timeControlId) =>
    sendWs({ type: "challenge_player", targetPlayerId, timeControlId }),
  onPlayBot: ({ difficulty, timeControlId }) =>
    sendWs({ type: "play_bot", difficulty, timeControlId }),
  getActiveRoomId: () => currentRoomSnapshot?.roomId ?? null,
});
lobby.loadLanInfo();

const board = createBoardController({
  boardEl: document.getElementById("chess-board"),
  promotionDialog: document.getElementById("promotion-dialog"),
  promotionChoicesEl: document.getElementById("promotion-choices"),
  onMove: ({ from, to, promotion }) => {
    sendWs({ type: "move", from, to, promotion });
  },
});

// Match UI elements
const topNameEl = document.getElementById("top-player-name");
const topPresenceEl = document.getElementById("top-presence");
const topCapturedEl = document.getElementById("top-captured");
const topAdvEl = document.getElementById("top-advantage");
const topClockEl = document.getElementById("top-clock");

const bottomNameEl = document.getElementById("bottom-player-name");
const bottomPresenceEl = document.getElementById("bottom-presence");
const bottomCapturedEl = document.getElementById("bottom-captured");
const bottomAdvEl = document.getElementById("bottom-advantage");
const bottomClockEl = document.getElementById("bottom-clock");

const roomCodeEl = document.getElementById("match-room-code");
const tcLabelEl = document.getElementById("match-tc-label");
const spectatorsEl = document.getElementById("match-spectators");
const matchTitleEl = document.getElementById("match-title");
const statusBannerEl = document.getElementById("match-status-banner");
const offerBannerEl = document.getElementById("offer-action-banner");
const movesListEl = document.getElementById("moves-list");
const chatMessagesEl = document.getElementById("chat-messages");
const chatForm = document.getElementById("chat-form");
const chatInput = document.getElementById("chat-input");

const offerDrawBtn = document.getElementById("offer-draw-btn");
const resignBtn = document.getElementById("resign-btn");
const rematchBtn = document.getElementById("rematch-btn");
const gameOverDialog = document.getElementById("gameover-dialog");

function formatClockMs(ms) {
  const clamped = Math.max(0, ms);
  const totalSec = Math.floor(clamped / 1000);
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins === 0 && totalSec < 10) {
    const tenths = Math.floor((clamped % 1000) / 100);
    return `00:0${secs}.${tenths}`;
  }
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

function updateClocksDisplay() {
  if (!currentRoomSnapshot) return;
  const { clocks, status } = currentRoomSnapshot;
  const bottomColor = board.getOrientation();
  const topColor = bottomColor === "w" ? "b" : "w";

  if (!clocks.enabled) {
    topClockEl.textContent = "∞";
    bottomClockEl.textContent = "∞";
    topClockEl.className = "clock-box";
    bottomClockEl.className = "clock-box";
    return;
  }

  const elapsed = status === "active" ? Math.max(0, performance.now() - clockSyncedPerfNow) : 0;
  const liveWhite =
    clocks.tickingColor === "w" ? Math.max(0, clocks.whiteMs - elapsed) : clocks.whiteMs;
  const liveBlack =
    clocks.tickingColor === "b" ? Math.max(0, clocks.blackMs - elapsed) : clocks.blackMs;

  const topMs = topColor === "w" ? liveWhite : liveBlack;
  const bottomMs = bottomColor === "w" ? liveWhite : liveBlack;

  topClockEl.textContent = formatClockMs(topMs);
  bottomClockEl.textContent = formatClockMs(bottomMs);

  const topTicking = status === "active" && clocks.tickingColor === topColor;
  const bottomTicking = status === "active" && clocks.tickingColor === bottomColor;

  topClockEl.className = `clock-box${topTicking ? (topMs < 20_000 ? " low-time" : " active") : ""}`;
  bottomClockEl.className = `clock-box${bottomTicking ? (bottomMs < 20_000 ? " low-time" : " active") : ""}`;
}

setInterval(() => {
  updateClocksDisplay();
  if (
    currentRoomSnapshot &&
    currentRoomSnapshot.status === "active" &&
    (currentRole === "w" || currentRole === "b")
  ) {
    const opp = currentRoomSnapshot.players[currentRole === "w" ? "b" : "w"];
    if (opp && !opp.connected && opp.disconnectedAt) {
      renderStatusAndOffers(currentRoomSnapshot);
    }
  }
}, 100);

function renderPlayerBars(snapshot) {
  const bottomColor = board.getOrientation();
  const topColor = bottomColor === "w" ? "b" : "w";

  const topSeat = snapshot.players[topColor];
  const bottomSeat = snapshot.players[bottomColor];

  const topPrefix = topColor === "w" ? "♔ " : "♚ ";
  const bottomPrefix = bottomColor === "w" ? "♔ " : "♚ ";

  const showSeries = (topSeat?.score ?? 0) > 0 || (bottomSeat?.score ?? 0) > 0;
  const topScoreSuffix = showSeries && topSeat ? ` (${topSeat.score})` : "";
  const bottomScoreSuffix = showSeries && bottomSeat ? ` (${bottomSeat.score})` : "";

  topNameEl.textContent =
    topPrefix + (topSeat ? `${topSeat.name}${topScoreSuffix}` : "Aguardando oponente...");
  bottomNameEl.textContent =
    bottomPrefix + (bottomSeat ? `${bottomSeat.name}${bottomScoreSuffix}` : "Aguardando oponente...");

  topPresenceEl.className = `presence-dot${topSeat?.connected ? " online" : ""}`;
  bottomPresenceEl.className = `presence-dot${bottomSeat?.connected ? " online" : ""}`;

  const topCapList = topColor === "w" ? snapshot.captured.byWhite : snapshot.captured.byBlack;
  const bottomCapList =
    bottomColor === "w" ? snapshot.captured.byWhite : snapshot.captured.byBlack;

  topCapturedEl.textContent = formatCapturedPieces(topCapList);
  bottomCapturedEl.textContent = formatCapturedPieces(bottomCapList);

  const adv = snapshot.captured.whiteAdvantage;
  const topAdv = topColor === "w" ? adv : -adv;
  const bottomAdv = bottomColor === "w" ? adv : -adv;

  topAdvEl.hidden = topAdv <= 0;
  if (topAdv > 0) topAdvEl.textContent = `+${topAdv}`;

  bottomAdvEl.hidden = bottomAdv <= 0;
  if (bottomAdv > 0) bottomAdvEl.textContent = `+${bottomAdv}`;

  updateClocksDisplay();
}

function syncBoardView() {
  if (!currentRoomSnapshot) return;
  const snap = currentRoomSnapshot;
  const totalPlies = snap.moves.length;
  const isLive = viewingPly === null || viewingPly >= totalPlies;

  let fenToShow = snap.fen;
  let lastMoveToShow = snap.lastMove;
  if (!isLive) {
    if (viewingPly <= 0) {
      fenToShow = INITIAL_FEN;
      lastMoveToShow = null;
    } else {
      const entry = snap.moves[viewingPly - 1];
      fenToShow = entry.fenAfter;
      lastMoveToShow = { from: entry.from, to: entry.to, san: entry.san, flags: entry.flags };
    }
  }

  board.updateState({
    fen: fenToShow,
    turn: snap.turn,
    role: currentRole,
    isLiveView: isLive,
    status: snap.status,
    inCheck: snap.inCheck,
    kingSquares: snap.kingSquares,
    lastMove: lastMoveToShow,
    legalMoves: snap.legalMoves,
  });

  // Highlight active ply in moves list
  const activePly = isLive ? totalPlies : viewingPly;
  for (const btn of movesListEl.querySelectorAll("[data-ply]")) {
    btn.classList.toggle("active", Number(btn.dataset.ply) === activePly);
  }
}

function renderMovesHistory(moves) {
  movesListEl.replaceChildren();
  if (moves.length === 0) {
    const empty = document.createElement("span");
    empty.className = "muted";
    empty.textContent = "Nenhum lance jogado ainda.";
    movesListEl.append(empty);
    return;
  }

  for (let i = 0; i < moves.length; i += 2) {
    const row = document.createElement("div");
    row.className = "move-row";

    const num = document.createElement("span");
    num.className = "move-num";
    num.textContent = `${Math.floor(i / 2) + 1}.`;
    row.append(num);

    const wMove = moves[i];
    const wBtn = document.createElement("button");
    wBtn.type = "button";
    wBtn.className = "move-ply-btn";
    wBtn.dataset.ply = String(wMove.ply);
    wBtn.textContent = wMove.san;
    wBtn.addEventListener("click", () => {
      viewingPly = wMove.ply === moves.length ? null : wMove.ply;
      syncBoardView();
    });
    row.append(wBtn);

    const bMove = moves[i + 1];
    if (bMove) {
      const bBtn = document.createElement("button");
      bBtn.type = "button";
      bBtn.className = "move-ply-btn";
      bBtn.dataset.ply = String(bMove.ply);
      bBtn.textContent = bMove.san;
      bBtn.addEventListener("click", () => {
        viewingPly = bMove.ply === moves.length ? null : bMove.ply;
        syncBoardView();
      });
      row.append(bBtn);
    }

    movesListEl.append(row);
  }
  movesListEl.scrollTop = movesListEl.scrollHeight;
}

function renderChat(chatList) {
  chatMessagesEl.replaceChildren();
  for (const msg of chatList) {
    const line = document.createElement("div");
    line.className = `chat-line${msg.role === "system" ? " system" : ""}`;
    if (msg.role === "system") {
      line.textContent = msg.text;
    } else {
      const author = document.createElement("strong");
      const badge = msg.role === "w" ? "♔ " : msg.role === "b" ? "♚ " : "👁 ";
      author.textContent = `${badge}${msg.sender}: `;
      line.append(author, document.createTextNode(msg.text));
    }
    chatMessagesEl.append(line);
  }
  chatMessagesEl.scrollTop = chatMessagesEl.scrollHeight;
}

function renderStatusAndOffers(snap) {
  let bannerText = "";
  if (snap.status === "waiting") {
    bannerText = `Aguardando oponente entrar na sala #${snap.roomId}... Compartilhe o link ou código!`;
  } else if (snap.status === "active") {
    const turnLabel = snap.turn === "w" ? "Brancas" : "Pretas";
    const checkSuffix = snap.inCheck ? " — XEQUE!" : "";
    if (currentRole === snap.turn) {
      bannerText = `Sua vez (${turnLabel})${checkSuffix}`;
    } else if (currentRole === "w" || currentRole === "b") {
      bannerText = `Vez do oponente (${turnLabel})${checkSuffix}`;
    } else {
      bannerText = `Modo Espectador · Vez das ${turnLabel}${checkSuffix}`;
    }
  } else {
    const reason = END_REASON_PT[snap.result.reason] || "Partida encerrada";
    const winLabel =
      snap.result.winner === "w"
        ? `Vitória de ${snap.players.w?.name || "Brancas"}`
        : snap.result.winner === "b"
          ? `Vitória de ${snap.players.b?.name || "Pretas"}`
          : "Empate";
    bannerText = `${reason} · ${winLabel}`;
  }
  statusBannerEl.textContent = bannerText;

  // Draw or Rematch Offer Banner
  offerBannerEl.hidden = true;
  offerBannerEl.replaceChildren();

  const isPlayer = currentRole === "w" || currentRole === "b";
  const oppColor = currentRole === "w" ? "b" : "w";
  const oppSeat = isPlayer ? snap.players[oppColor] : null;

  if (isPlayer && snap.status === "active" && oppSeat && !oppSeat.connected && oppSeat.disconnectedAt) {
    offerBannerEl.hidden = false;
    const elapsedSec = Math.floor((Date.now() - oppSeat.disconnectedAt) / 1000);
    if (elapsedSec >= 30) {
      const span = document.createElement("span");
      span.textContent = `${oppSeat.name} desconectou há ${elapsedSec}s:`;
      const claimBtn = document.createElement("button");
      claimBtn.type = "button";
      claimBtn.className = "btn-primary";
      claimBtn.textContent = "Reivindicar Vitória";
      claimBtn.addEventListener("click", () => sendWs({ type: "claim_abandonment" }));
      offerBannerEl.append(span, claimBtn);
    } else {
      offerBannerEl.textContent = `${oppSeat.name} desconectou. Aguardando reconexão (${Math.max(1, 30 - elapsedSec)}s para vitória por abandono)...`;
    }
  } else if (isPlayer && snap.status === "active" && snap.drawOfferedBy) {
    offerBannerEl.hidden = false;
    if (snap.drawOfferedBy !== currentRole) {
      const span = document.createElement("span");
      span.textContent = "Seu oponente propôs empate:";
      const actions = document.createElement("div");
      actions.style.display = "flex";
      actions.style.gap = "0.4rem";

      const acc = document.createElement("button");
      acc.type = "button";
      acc.className = "btn-primary";
      acc.textContent = "Aceitar";
      acc.addEventListener("click", () => sendWs({ type: "accept_draw" }));

      const dec = document.createElement("button");
      dec.type = "button";
      dec.textContent = "Recusar";
      dec.addEventListener("click", () => sendWs({ type: "decline_draw" }));

      actions.append(acc, dec);
      offerBannerEl.append(span, actions);
    } else {
      offerBannerEl.textContent = "Proposta de empate enviada. Aguardando resposta...";
    }
  } else if (isPlayer && snap.status === "finished" && snap.rematchOfferedBy) {
    offerBannerEl.hidden = false;
    if (snap.rematchOfferedBy !== currentRole) {
      const span = document.createElement("span");
      span.textContent = "Oponente chamou para revanche (cores invertidas):";
      const acc = document.createElement("button");
      acc.type = "button";
      acc.className = "btn-primary";
      acc.textContent = "Aceitar Revanche";
      acc.addEventListener("click", () => sendWs({ type: "offer_rematch" }));
      offerBannerEl.append(span, acc);
    } else {
      offerBannerEl.textContent = "Convite de revanche enviado...";
    }
  }

  // Control buttons state
  const activePlayer = isPlayer && snap.status === "active";
  offerDrawBtn.hidden = !isPlayer || snap.status === "finished";
  offerDrawBtn.disabled = !activePlayer || snap.drawOfferedBy === currentRole;
  resignBtn.hidden = !isPlayer || snap.status === "finished";
  resignBtn.disabled = !activePlayer;

  rematchBtn.hidden = !isPlayer || snap.status !== "finished";
  rematchBtn.disabled = snap.rematchOfferedBy === currentRole;
}

function renderRoomState(role, snapshot, soundHint) {
  const prevRoomId = currentRoomSnapshot?.roomId;
  const prevStatus = currentRoomSnapshot?.status;

  currentRoomSnapshot = snapshot;
  currentRole = role;
  clockSyncedPerfNow = performance.now();

  lobbyView.hidden = true;
  matchView.hidden = false;

  // Update URL query string so refreshing reconnects directly into this room
  const url = new URL(window.location.href);
  if (url.searchParams.get("room") !== snapshot.roomId) {
    url.searchParams.set("room", snapshot.roomId);
    window.history.replaceState({}, "", url);
  }

  // Auto-orient board when seated or when rematch swaps colors
  if ((role === "w" || role === "b") && (prevRoomId !== snapshot.roomId || lastAssignedRoleForOrientation !== role)) {
    lastAssignedRoleForOrientation = role;
    board.setOrientation(role);
  } else if (prevRoomId !== snapshot.roomId) {
    lastAssignedRoleForOrientation = null;
    board.setOrientation("w");
  }

  // Reset history scrubber to live on new move or rematch
  viewingPly = null;

  roomCodeEl.textContent = `#${snapshot.roomId}`;
  tcLabelEl.textContent = snapshot.timeControl.label;
  matchTitleEl.textContent = snapshot.title;
  spectatorsEl.hidden = snapshot.spectatorCount === 0;
  if (snapshot.spectatorCount > 0) {
    spectatorsEl.textContent = `· 👁 ${snapshot.spectatorCount}`;
  }

  renderMovesHistory(snapshot.moves);
  renderPlayerBars(snapshot);
  renderStatusAndOffers(snapshot);
  renderChat(snapshot.chat);
  syncBoardView();

  if (soundHint) {
    sound.play(soundHint);
  }

  if (snapshot.status === "active" && prevStatus === "waiting") {
    lastGameOverShownForMoveCount = -1;
    if (gameOverDialog.open) gameOverDialog.close();
    announce("Partida iniciada!");
  }

  if (
    snapshot.status === "finished" &&
    prevStatus === "active" &&
    lastGameOverShownForMoveCount !== snapshot.moves.length
  ) {
    lastGameOverShownForMoveCount = snapshot.moves.length;
    const reason = END_REASON_PT[snapshot.result.reason] || "Fim de jogo";
    const winText =
      snapshot.result.winner === "w"
        ? `Vitória das Brancas (${snapshot.players.w?.name || "Brancas"})`
        : snapshot.result.winner === "b"
          ? `Vitória das Pretas (${snapshot.players.b?.name || "Pretas"})`
          : "Partida empatada";
    document.getElementById("gameover-title").textContent = reason;
    document.getElementById("gameover-subtitle").textContent = winText;
    document.getElementById("modal-rematch-btn").hidden = role !== "w" && role !== "b";
    gameOverDialog.showModal();
    announce(`${reason}. ${winText}`);
  }
}

// Match Sidebar Controls
document.getElementById("leave-room-btn").addEventListener("click", () => {
  sendWs({ type: "leave_room" });
  currentRoomSnapshot = null;
  lastAssignedRoleForOrientation = null;
  matchView.hidden = true;
  lobbyView.hidden = false;
  const url = new URL(window.location.href);
  url.searchParams.delete("room");
  window.history.replaceState({}, "", url);
});

document.getElementById("flip-board-btn").addEventListener("click", () => {
  board.flipOrientation();
  if (currentRoomSnapshot) {
    renderPlayerBars(currentRoomSnapshot);
  }
});

document.getElementById("board-theme-select").addEventListener("change", (e) => {
  board.setTheme(e.target.value);
});

document.getElementById("copy-room-link-btn").addEventListener("click", async (e) => {
  if (!currentRoomSnapshot) return;
  const btn = e.currentTarget;
  const base = lobby.getPrimaryLanUrl();
  const inviteUrl = `${base}/?room=${currentRoomSnapshot.roomId}`;
  const ok = await copyTextToClipboard(inviteUrl);
  flashButtonLabel(btn, ok ? "Copiado!" : "Erro ao copiar");
});

async function copyCurrentPgn(btn) {
  if (!currentRoomSnapshot) return;
  const ok = await copyTextToClipboard(currentRoomSnapshot.pgn);
  flashButtonLabel(btn, ok ? "PGN Copiado!" : "Use ⬇ .PGN");
}

function downloadCurrentPgn() {
  if (!currentRoomSnapshot) return;
  downloadTextFile(`lan-chess-${currentRoomSnapshot.roomId}.pgn`, currentRoomSnapshot.pgn);
}

document.getElementById("room-qr-btn").addEventListener("click", () => {
  if (currentRoomSnapshot) {
    lobby.showQrModal(currentRoomSnapshot.roomId);
  }
});
document.getElementById("copy-pgn-btn").addEventListener("click", (e) => copyCurrentPgn(e.currentTarget));
document.getElementById("modal-copy-pgn-btn").addEventListener("click", (e) => copyCurrentPgn(e.currentTarget));
document.getElementById("download-pgn-btn").addEventListener("click", downloadCurrentPgn);
document.getElementById("modal-download-pgn-btn").addEventListener("click", downloadCurrentPgn);

offerDrawBtn.addEventListener("click", () => sendWs({ type: "offer_draw" }));

resignBtn.addEventListener("click", () => {
  const now = Date.now();
  if (now < resignArmedUntil) {
    resignArmedUntil = 0;
    resignBtn.textContent = "🏳 Desistir";
    sendWs({ type: "resign" });
    return;
  }
  resignArmedUntil = now + 3500;
  resignBtn.textContent = "Confirmar?";
  setTimeout(() => {
    if (Date.now() >= resignArmedUntil) {
      resignBtn.textContent = "🏳 Desistir";
    }
  }, 3600);
});

rematchBtn.addEventListener("click", () => sendWs({ type: "offer_rematch" }));
document.getElementById("modal-rematch-btn").addEventListener("click", () => {
  sendWs({ type: "offer_rematch" });
  gameOverDialog.close();
});

// Scrubber Controls + Arrow Keys
document.getElementById("scrub-first-btn").addEventListener("click", () => {
  if (!currentRoomSnapshot) return;
  viewingPly = 0;
  syncBoardView();
});
document.getElementById("scrub-prev-btn").addEventListener("click", () => {
  if (!currentRoomSnapshot) return;
  const cur = viewingPly === null ? currentRoomSnapshot.moves.length : viewingPly;
  viewingPly = Math.max(0, cur - 1);
  syncBoardView();
});
document.getElementById("scrub-next-btn").addEventListener("click", () => {
  if (!currentRoomSnapshot) return;
  const total = currentRoomSnapshot.moves.length;
  if (viewingPly === null) return;
  viewingPly = viewingPly + 1 >= total ? null : viewingPly + 1;
  syncBoardView();
});
document.getElementById("scrub-last-btn").addEventListener("click", () => {
  if (!currentRoomSnapshot) return;
  viewingPly = null;
  syncBoardView();
});

window.addEventListener("keydown", (e) => {
  if (matchView.hidden || !currentRoomSnapshot) return;
  if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
  if (e.key === "ArrowLeft") {
    const cur = viewingPly === null ? currentRoomSnapshot.moves.length : viewingPly;
    viewingPly = Math.max(0, cur - 1);
    syncBoardView();
  } else if (e.key === "ArrowRight" && viewingPly !== null) {
    const total = currentRoomSnapshot.moves.length;
    viewingPly = viewingPly + 1 >= total ? null : viewingPly + 1;
    syncBoardView();
  }
});

// Chat & Nickname handlers
chatForm.addEventListener("submit", (e) => {
  e.preventDefault();
  const txt = chatInput.value.trim();
  if (!txt) return;
  sendWs({ type: "chat", text: txt });
  chatInput.value = "";
});

function submitNickname() {
  const clean = nameInput.value.trim();
  if (!clean) return;
  playerName = clean;
  setStored("lan-chess-name", playerName);
  sendWs({ type: "set_name", name: playerName });
}

saveNameBtn.addEventListener("click", submitNickname);
nameInput.addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    submitNickname();
  }
});

// WebSocket Lifecycle
function connectWebSocket() {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }

  const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
  ws = new WebSocket(`${proto}//${window.location.host}/ws`);

  ws.addEventListener("open", () => {
    wsStatusPill.textContent = "Conectado na Rede";
    wsStatusPill.classList.add("online");

    const urlRoom = new URL(window.location.href).searchParams.get("room");
    const targetRoom = currentRoomSnapshot?.roomId || urlRoom || undefined;

    sendWs({
      type: "hello",
      token: playerToken || undefined,
      name: playerName || undefined,
      roomId: targetRoom,
    });
  });

  ws.addEventListener("message", (event) => {
    let data;
    try {
      data = JSON.parse(event.data);
    } catch {
      return;
    }

    if (data.type === "welcome") {
      playerToken = data.token;
      playerName = data.name;
      lobby.setSelfPlayerId(data.playerId);
      setStored("lan-chess-token", playerToken);
      setStored("lan-chess-name", playerName);
      nameInput.value = playerName;
      if (Array.isArray(data.timeControls)) {
        lobby.renderTimeControls(data.timeControls);
      }
      return;
    }

    if (data.type === "challenge_sent") {
      challengeBannerEl.hidden = false;
      challengeBannerEl.replaceChildren();
      const txt = document.createElement("span");
      txt.textContent = `Desafio enviado para ${data.toName} (${data.timeControlLabel}). Aguardando resposta...`;
      challengeBannerEl.append(txt);
      return;
    }

    if (data.type === "challenge_received") {
      sound.play("notify");
      challengeBannerEl.hidden = false;
      challengeBannerEl.replaceChildren();
      const txt = document.createElement("strong");
      txt.textContent = `⚔ ${data.fromName} desafiou você para uma partida (${data.timeControlLabel})!`;

      const actions = document.createElement("div");
      actions.style.display = "flex";
      actions.style.gap = "0.4rem";

      const acc = document.createElement("button");
      acc.type = "button";
      acc.className = "btn-primary";
      acc.textContent = "Aceitar";
      acc.addEventListener("click", () => {
        challengeBannerEl.hidden = true;
        sendWs({ type: "respond_challenge", challengeId: data.challengeId, accept: true });
      });

      const dec = document.createElement("button");
      dec.type = "button";
      dec.textContent = "Recusar";
      dec.addEventListener("click", () => {
        challengeBannerEl.hidden = true;
        sendWs({ type: "respond_challenge", challengeId: data.challengeId, accept: false });
      });

      actions.append(acc, dec);
      challengeBannerEl.append(txt, actions);
      announce(`${data.fromName} desafiou você para jogar.`);
      return;
    }

    if (data.type === "challenge_declined") {
      challengeBannerEl.hidden = false;
      challengeBannerEl.replaceChildren();
      challengeBannerEl.textContent = `${data.byName} recusou o desafio.`;
      setTimeout(() => {
        challengeBannerEl.hidden = true;
      }, 3500);
      return;
    }

    if (data.type === "name_updated") {
      playerName = data.name;
      setStored("lan-chess-name", playerName);
      nameInput.value = playerName;
      return;
    }

    if (data.type === "lobby_state") {
      lobby.renderLobbyState(data);
      return;
    }

    if (data.type === "room_state") {
      challengeBannerEl.hidden = true;
      renderRoomState(data.role, data.snapshot, data.soundHint);
      return;
    }

    if (data.type === "left_room") {
      currentRoomSnapshot = null;
      matchView.hidden = true;
      lobbyView.hidden = false;
      return;
    }

    if (data.type === "error" && data.message) {
      announce(data.message);
      statusBannerEl.textContent = data.message;
    }
  });

  ws.addEventListener("close", () => {
    wsStatusPill.textContent = "Reconectando...";
    wsStatusPill.classList.remove("online");
    reconnectTimer = setTimeout(connectWebSocket, 1500);
  });
}

connectWebSocket();
