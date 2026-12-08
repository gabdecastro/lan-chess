import { createPieceSvg, getPieceAccessibleLabel } from "./pieces.js";

const STD_FILES = ["a", "b", "c", "d", "e", "f", "g", "h"];

export function parseFenPieces(fen) {
  const boardPart = String(fen || "").split(" ")[0] || "";
  const rows = boardPart.split("/");
  const pieces = new Map();

  for (let r = 0; r < Math.min(8, rows.length); r++) {
    const rank = 8 - r;
    let fileIdx = 0;
    for (const ch of rows[r]) {
      if (ch >= "1" && ch <= "8") {
        fileIdx += Number(ch);
      } else {
        const sq = `${STD_FILES[fileIdx]}${rank}`;
        const color = ch === ch.toUpperCase() ? "w" : "b";
        pieces.set(sq, { color, type: ch.toLowerCase() });
        fileIdx += 1;
      }
    }
  }
  return pieces;
}

export function createBoardController({ boardEl, promotionDialog, promotionChoicesEl, onMove }) {
  let orientation = "w";
  let selectedSquare = null;
  let currentState = {
    fen: "rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1",
    turn: "w",
    role: "spectator",
    isLiveView: true,
    status: "waiting",
    inCheck: false,
    kingSquares: { w: "e1", b: "e8" },
    lastMove: null,
    legalMoves: {},
  };

  let dragState = null;
  let pendingPromotion = null;

  function canInteractWithPiece(piece) {
    if (!piece) return false;
    if (!currentState.isLiveView || currentState.status !== "active") return false;
    if (currentState.role !== "w" && currentState.role !== "b") return false;
    return piece.color === currentState.role && currentState.turn === currentState.role;
  }

  function findLegalTarget(fromSq, toSq) {
    const targets = currentState.legalMoves[fromSq] || [];
    return targets.find((t) => t.to === toSq) || null;
  }

  function triggerMoveOrPromote(fromSq, target) {
    selectedSquare = null;
    if (target.isPromotion) {
      openPromotionPicker(fromSq, target.to, currentState.role);
      render();
      return;
    }
    onMove({ from: fromSq, to: target.to });
    render();
  }

  function openPromotionPicker(from, to, color) {
    pendingPromotion = { from, to };
    promotionChoicesEl.replaceChildren();

    const options = [
      { type: "q", label: "Dama" },
      { type: "r", label: "Torre" },
      { type: "b", label: "Bispo" },
      { type: "n", label: "Cavalo" },
    ];

    for (const opt of options) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "promo-piece-btn";
      btn.title = opt.label;
      btn.setAttribute("aria-label", `Promover para ${opt.label}`);
      btn.append(createPieceSvg(color === "b" ? "b" : "w", opt.type));
      btn.addEventListener("click", () => {
        const pending = pendingPromotion;
        pendingPromotion = null;
        promotionDialog.close("chosen");
        if (pending) {
          onMove({ from: pending.from, to: pending.to, promotion: opt.type });
        }
      });
      promotionChoicesEl.append(btn);
    }

    promotionDialog.showModal();
  }

  promotionDialog.addEventListener("close", () => {
    promotionDialog.returnValue = "";
    pendingPromotion = null;
  });

  function cleanupDrag() {
    if (!dragState) return;
    if (dragState.ghostEl) {
      dragState.ghostEl.remove();
    }
    for (const el of boardEl.querySelectorAll(".drag-hover, .dragging-origin")) {
      el.classList.remove("drag-hover", "dragging-origin");
    }
    dragState = null;
  }

  function squareFromPoint(clientX, clientY) {
    const el = document.elementFromPoint(clientX, clientY);
    const sqEl = el?.closest?.("[data-square]");
    return sqEl ? sqEl.dataset.square : null;
  }

  window.addEventListener("pointermove", (e) => {
    if (!dragState || e.pointerId !== dragState.pointerId) return;
    const dx = e.clientX - dragState.startX;
    const dy = e.clientY - dragState.startY;

    if (!dragState.isDragging && Math.hypot(dx, dy) > 5) {
      dragState.isDragging = true;
      dragState.originEl.classList.add("dragging-origin");
      const ghost = document.createElement("div");
      ghost.className = "drag-ghost";
      ghost.append(createPieceSvg(dragState.piece.color, dragState.piece.type));
      document.body.append(ghost);
      dragState.ghostEl = ghost;
    }

    if (dragState.isDragging && dragState.ghostEl) {
      dragState.ghostEl.style.left = `${e.clientX}px`;
      dragState.ghostEl.style.top = `${e.clientY}px`;

      for (const prev of boardEl.querySelectorAll(".drag-hover")) {
        prev.classList.remove("drag-hover");
      }
      const hoveredSq = squareFromPoint(e.clientX, e.clientY);
      if (hoveredSq && findLegalTarget(dragState.fromSq, hoveredSq)) {
        const targetEl = boardEl.querySelector(`[data-square="${hoveredSq}"]`);
        targetEl?.classList.add("drag-hover");
      }
    }
  });

  window.addEventListener("pointerup", (e) => {
    if (!dragState || e.pointerId !== dragState.pointerId) return;
    const { fromSq, isDragging, wasAlreadySelected } = dragState;
    const dropSq = squareFromPoint(e.clientX, e.clientY);
    cleanupDrag();

    if (isDragging) {
      if (dropSq && dropSq !== fromSq) {
        const legal = findLegalTarget(fromSq, dropSq);
        if (legal) {
          triggerMoveOrPromote(fromSq, legal);
          return;
        }
      }
      render();
      return;
    }

    // Simple click/tap toggle on own piece
    if (wasAlreadySelected && dropSq === fromSq) {
      selectedSquare = null;
      render();
    }
  });

  window.addEventListener("pointercancel", () => {
    cleanupDrag();
    render();
  });

  function handleSquarePointerDown(e, sq, piece, sqEl) {
    if (e.button !== 0 && e.pointerType === "mouse") return;

    // 1. Clicking a legal target for an already-selected piece executes the move immediately
    if (selectedSquare) {
      const target = findLegalTarget(selectedSquare, sq);
      if (target) {
        e.preventDefault();
        triggerMoveOrPromote(selectedSquare, target);
        return;
      }
    }

    // 2. Starting interaction on own movable piece
    if (canInteractWithPiece(piece)) {
      e.preventDefault();
      const wasAlreadySelected = selectedSquare === sq;
      selectedSquare = sq;
      render();
      const refreshedEl = boardEl.querySelector(`[data-square="${sq}"]`) || sqEl;
      dragState = {
        pointerId: e.pointerId,
        fromSq: sq,
        piece,
        originEl: refreshedEl,
        startX: e.clientX,
        startY: e.clientY,
        isDragging: false,
        wasAlreadySelected,
        ghostEl: null,
      };
      return;
    }

    // 3. Clicking empty/opponent non-target clears selection
    if (selectedSquare) {
      selectedSquare = null;
      render();
    }
  }

  function render() {
    const pieces = parseFenPieces(currentState.fen);
    const ranks = orientation === "w" ? [8, 7, 6, 5, 4, 3, 2, 1] : [1, 2, 3, 4, 5, 6, 7, 8];
    const files =
      orientation === "w"
        ? ["a", "b", "c", "d", "e", "f", "g", "h"]
        : ["h", "g", "f", "e", "d", "c", "b", "a"];

    const legalFromSelected =
      selectedSquare && currentState.isLiveView
        ? new Map((currentState.legalMoves[selectedSquare] || []).map((t) => [t.to, t]))
        : new Map();

    const checkedKingSq =
      currentState.inCheck && currentState.isLiveView
        ? currentState.kingSquares?.[currentState.turn]
        : null;

    boardEl.replaceChildren();

    for (let rIdx = 0; rIdx < 8; rIdx++) {
      const rank = ranks[rIdx];
      for (let fIdx = 0; fIdx < 8; fIdx++) {
        const file = files[fIdx];
        const sq = `${file}${rank}`;
        const stdFileIdx = STD_FILES.indexOf(file);
        const isLight = (stdFileIdx + rank) % 2 === 0;

        const sqBtn = document.createElement("button");
        sqBtn.type = "button";
        sqBtn.dataset.square = sq;
        sqBtn.className = `square ${isLight ? "light" : "dark"}`;

        if (
          currentState.lastMove &&
          (currentState.lastMove.from === sq || currentState.lastMove.to === sq)
        ) {
          sqBtn.classList.add("last-move");
        }
        if (selectedSquare === sq) {
          sqBtn.classList.add("selected");
        }
        if (checkedKingSq === sq) {
          sqBtn.classList.add("in-check");
        }

        // Edge rank/file coordinates
        if (fIdx === 0) {
          const rankSpan = document.createElement("span");
          rankSpan.className = "coord-rank";
          rankSpan.textContent = String(rank);
          sqBtn.append(rankSpan);
        }
        if (rIdx === 7) {
          const fileSpan = document.createElement("span");
          fileSpan.className = "coord-file";
          fileSpan.textContent = file;
          sqBtn.append(fileSpan);
        }

        const piece = pieces.get(sq) || null;
        if (piece) {
          sqBtn.append(createPieceSvg(piece.color, piece.type));
          sqBtn.setAttribute("aria-label", `${sq}: ${getPieceAccessibleLabel(piece.color, piece.type)}`);
        } else {
          sqBtn.setAttribute("aria-label", sq);
        }

        const legalTarget = legalFromSelected.get(sq);
        if (legalTarget) {
          const indicator = document.createElement("span");
          indicator.className = piece || legalTarget.isCapture ? "legal-ring" : "legal-dot";
          sqBtn.append(indicator);
        }

        sqBtn.addEventListener("pointerdown", (e) =>
          handleSquarePointerDown(e, sq, piece, sqBtn),
        );
        // Keyboard Enter/Space accessibility support
        sqBtn.addEventListener("keydown", (e) => {
          if (e.key !== "Enter" && e.key !== " ") return;
          e.preventDefault();
          if (selectedSquare) {
            const target = findLegalTarget(selectedSquare, sq);
            if (target) {
              triggerMoveOrPromote(selectedSquare, target);
              return;
            }
          }
          if (canInteractWithPiece(piece)) {
            selectedSquare = selectedSquare === sq ? null : sq;
            render();
          }
        });

        boardEl.append(sqBtn);
      }
    }
  }

  function updateState(nextState) {
    currentState = { ...currentState, ...nextState };
    if (
      selectedSquare &&
      (!currentState.isLiveView || !currentState.legalMoves[selectedSquare])
    ) {
      selectedSquare = null;
    }
    render();
  }

  function setOrientation(color) {
    if (color === "w" || color === "b") {
      orientation = color;
      render();
    }
  }

  function flipOrientation() {
    orientation = orientation === "w" ? "b" : "w";
    render();
    return orientation;
  }

  function getOrientation() {
    return orientation;
  }

  function setTheme(themeClass) {
    boardEl.classList.remove("theme-emerald", "theme-wood", "theme-slate");
    boardEl.classList.add(themeClass);
  }

  render();

  return {
    updateState,
    setOrientation,
    flipOrientation,
    getOrientation,
    setTheme,
  };
}
