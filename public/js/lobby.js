import { copyTextToClipboard, flashButtonLabel } from "./clipboard.js";

const CATEGORY_LABELS = {
  bullet: "Bullet",
  blitz: "Blitz",
  rapid: "Rápida",
  casual: "Casual",
};

export function createLobbyController({
  onQuickPlay,
  onCreateRoom,
  onJoinRoom,
  onChallengePlayer,
  onPlayBot,
  getActiveRoomId,
}) {
  const lanUrlEl = document.getElementById("lan-primary-url");
  const copyLanBtn = document.getElementById("copy-lan-url-btn");
  const openQrBtn = document.getElementById("open-qr-btn");
  const bannerQrBtn = document.getElementById("banner-qr-btn");
  const qrDialog = document.getElementById("qr-dialog");
  const qrSvgContainer = document.getElementById("qr-svg-container");
  const qrUrlLabel = document.getElementById("qr-url-label");

  const quickGrid = document.getElementById("quick-play-grid");
  const tcSelect = document.getElementById("room-tc-select");
  const createForm = document.getElementById("create-room-form");
  const roomTitleInput = document.getElementById("room-title-input");
  const joinCodeForm = document.getElementById("join-code-form");
  const joinCodeInput = document.getElementById("join-code-input");

  const roomsListEl = document.getElementById("rooms-list");
  const onlineListEl = document.getElementById("online-players-list");
  const onlineCountBadge = document.getElementById("online-count-badge");

  let primaryLanUrl = window.location.origin;
  let selfPlayerId = null;

  function setSelfPlayerId(id) {
    selfPlayerId = id;
  }

  function renderTimeControls(timeControls) {
    quickGrid.replaceChildren();
    tcSelect.replaceChildren();

    for (const tc of timeControls) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "tc-btn";
      const strong = document.createElement("strong");
      strong.textContent = tc.label;
      const cat = document.createElement("span");
      cat.textContent = CATEGORY_LABELS[tc.category] ?? tc.category;
      btn.append(strong, cat);
      btn.addEventListener("click", () => onQuickPlay(tc.id));
      quickGrid.append(btn);

      const opt = document.createElement("option");
      opt.value = tc.id;
      opt.textContent = `${tc.label} (${CATEGORY_LABELS[tc.category] ?? tc.category})`;
      if (tc.id === "blitz_5_0") opt.selected = true;
      tcSelect.append(opt);
    }
  }

  function renderQrSvg(svgMarkup) {
    if (typeof svgMarkup !== "string" || !svgMarkup.includes("<svg")) return;
    const doc = new DOMParser().parseFromString(svgMarkup, "image/svg+xml");
    const svgNode = doc.querySelector("svg");
    if (svgNode) {
      qrSvgContainer.replaceChildren(document.importNode(svgNode, true));
    }
  }

  async function loadLanInfo() {
    try {
      const res = await fetch("/api/lan-info");
      if (!res.ok) return;
      const data = await res.json();
      primaryLanUrl = data.primaryUrl || window.location.origin;
      lanUrlEl.textContent = primaryLanUrl;
      qrUrlLabel.textContent = data.inviteUrl || primaryLanUrl;
      renderQrSvg(data.qrSvg);

      if (Array.isArray(data.timeControls)) {
        renderTimeControls(data.timeControls);
      }
    } catch {
      lanUrlEl.textContent = window.location.origin;
    }
  }

  copyLanBtn.addEventListener("click", async () => {
    const ok = await copyTextToClipboard(primaryLanUrl);
    flashButtonLabel(copyLanBtn, ok ? "Copiado!" : "Selecione o URL");
  });

  async function showQrModal(explicitRoomId) {
    const targetRoom = explicitRoomId ?? (getActiveRoomId ? getActiveRoomId() : null);
    const titleEl = document.getElementById("qr-dialog-title");
    try {
      const query = targetRoom ? `?room=${encodeURIComponent(targetRoom)}` : "";
      const res = await fetch(`/api/lan-info${query}`);
      if (res.ok) {
        const data = await res.json();
        qrUrlLabel.textContent = data.inviteUrl || primaryLanUrl;
        renderQrSvg(data.qrSvg);
      }
    } catch {}
    titleEl.textContent = targetRoom
      ? `Entrar direto na Sala #${targetRoom}`
      : "Entrar pelo Celular / Wi-Fi";
    qrDialog.showModal();
  }

  openQrBtn.addEventListener("click", () => showQrModal());
  bannerQrBtn.addEventListener("click", () => showQrModal(null));

  createForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const formData = new FormData(createForm);
    const colorChoice = String(formData.get("colorChoice") || "random");
    onCreateRoom({
      title: roomTitleInput.value.trim(),
      timeControlId: tcSelect.value,
      colorChoice,
    });
    roomTitleInput.value = "";
  });

  joinCodeForm.addEventListener("submit", (e) => {
    e.preventDefault();
    const code = joinCodeInput.value.trim().replace(/^#/, "").toUpperCase();
    if (!code) return;
    onJoinRoom(code, false);
    joinCodeInput.value = "";
  });

  const playBotBtn = document.getElementById("play-bot-btn");
  const botDiffSelect = document.getElementById("bot-difficulty-select");
  if (playBotBtn && botDiffSelect && onPlayBot) {
    playBotBtn.addEventListener("click", () => {
      onPlayBot({
        difficulty: botDiffSelect.value || "medium",
        timeControlId: tcSelect.value || "rapid_10_0",
      });
    });
  }

  function renderLobbyState({ rooms = [], onlinePlayers = [] }) {
    // Rooms List
    roomsListEl.replaceChildren();
    if (rooms.length === 0) {
      const empty = document.createElement("p");
      empty.className = "muted";
      empty.textContent =
        "Nenhuma mesa aberta ainda. Clique em um ritmo acima ou crie uma sala personalizada!";
      roomsListEl.append(empty);
    } else {
      for (const room of rooms) {
        const row = document.createElement("div");
        row.className = "room-item";

        const meta = document.createElement("div");
        meta.className = "room-meta";

        const topLine = document.createElement("div");
        topLine.style.display = "flex";
        topLine.style.alignItems = "center";
        topLine.style.gap = "0.45rem";

        const codeBadge = document.createElement("span");
        codeBadge.className = "badge badge-code";
        codeBadge.textContent = `#${room.roomId}`;

        const titleStrong = document.createElement("strong");
        titleStrong.textContent = room.title;

        const tcPill = document.createElement("span");
        tcPill.className = "badge";
        tcPill.textContent = room.timeControl.label;

        topLine.append(codeBadge, titleStrong, tcPill);

        const subLine = document.createElement("span");
        subLine.className = "muted";
        const w = room.whiteName ?? "Vaga aberta";
        const b = room.blackName ?? "Vaga aberta";
        const statusLabel =
          room.status === "waiting"
            ? "Aguardando oponente"
            : room.status === "active"
              ? `Em andamento (${room.moveCount} lances)`
              : "Finalizada";
        subLine.textContent = `♔ ${w}  vs  ♚ ${b} · ${statusLabel}`;

        meta.append(topLine, subLine);

        const actionBtn = document.createElement("button");
        actionBtn.type = "button";
        if (room.status === "waiting") {
          actionBtn.className = "btn-primary";
          actionBtn.textContent = "Jogar";
          actionBtn.addEventListener("click", () => onJoinRoom(room.roomId, false));
        } else {
          actionBtn.textContent =
            room.spectatorCount > 0 ? `Assistir (${room.spectatorCount})` : "Assistir";
          actionBtn.addEventListener("click", () => onJoinRoom(room.roomId, true));
        }

        row.append(meta, actionBtn);
        roomsListEl.append(row);
      }
    }

    // Online Players List
    onlineCountBadge.textContent = String(onlinePlayers.length);
    onlineListEl.replaceChildren();
    for (const p of onlinePlayers) {
      const li = document.createElement("li");
      const nameSpan = document.createElement("strong");
      nameSpan.textContent = p.id === selfPlayerId ? `${p.name} (você)` : p.name;

      const rightWrap = document.createElement("div");
      rightWrap.style.display = "flex";
      rightWrap.style.alignItems = "center";
      rightWrap.style.gap = "0.4rem";

      const statusSpan = document.createElement("span");
      statusSpan.className = "muted";
      statusSpan.textContent =
        p.status === "playing" && p.roomId
          ? `Jogando #${p.roomId}`
          : p.status === "spectating" && p.roomId
            ? `Assistindo #${p.roomId}`
            : "No lobby";
      rightWrap.append(statusSpan);

      if (p.id !== selfPlayerId && p.status === "lobby" && onChallengePlayer) {
        const chalBtn = document.createElement("button");
        chalBtn.type = "button";
        chalBtn.className = "btn-accent-outline";
        chalBtn.style.padding = "0.2rem 0.5rem";
        chalBtn.style.fontSize = "0.75rem";
        chalBtn.textContent = "⚔ Desafiar";
        chalBtn.addEventListener("click", () =>
          onChallengePlayer(p.id, tcSelect.value || "blitz_5_0"),
        );
        rightWrap.append(chalBtn);
      }

      li.append(nameSpan, rightWrap);
      onlineListEl.append(li);
    }
  }

  function getPrimaryLanUrl() {
    return primaryLanUrl;
  }

  return {
    loadLanInfo,
    renderTimeControls,
    renderLobbyState,
    getPrimaryLanUrl,
    showQrModal,
    setSelfPlayerId,
  };
}
