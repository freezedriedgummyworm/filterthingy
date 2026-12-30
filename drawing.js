import { FaceLandmarker } from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs";
import { CANONICAL_FACE_UV } from "./canonical-face-uv.js";

const templateCanvas = document.getElementById("face-template");
const templateCtx = templateCanvas.getContext("2d");
const drawCanvas = document.getElementById("drawing-area");
const drawCtx = drawCanvas.getContext("2d");

const brushButtons = Array.from(document.querySelectorAll("[data-brush]"));
const eraserBtn = document.getElementById("eraser-btn");
const swatchButtons = Array.from(document.querySelectorAll(".swatch[data-color]"));
const customSwatchLabel = document.querySelector(".swatch--custom");
const customColorInput = document.getElementById("custom-color-input");
const swatchLabelEl = document.getElementById("swatch-label");
const brushSizeInput = document.getElementById("brush-size");
const brushSizeValue = document.getElementById("brush-size-value");
const undoBtn = document.getElementById("undo-btn");
const clearBtn = document.getElementById("clear-btn");
const fillAllBtn = document.getElementById("fill-all-btn");

const STAMP_BRUSHES = new Set([
  "star",
  "heart",
  "sparkle",
  "flower",
  "butterfly",
  "bow",
  "cherry",
  "lightning",
  "dotted",
  "airbrush",
  "glitter",
  "crayon",
  "bubbles",
  "calligraphy",
]);

const ROTATED_STAMPS = new Set([
  "star",
  "heart",
  "sparkle",
  "flower",
  "butterfly",
  "bow",
  "cherry",
  "lightning",
]);

const strokes = [];
const clearUndoSnapshots = [];

let activeTool = "brush"; // "brush" | "eraser"
let activeBrush = "pen";
let activeColor = "#FF4FA3";
let brushSize = Number(brushSizeInput.value);

let currentStroke = null;
let activePointerId = null;
let lastX = 0;
let lastY = 0;
let carryDist = 0;
let rainbowDist = 0;
let longPressTimer = null;

// Nose bridge and nostril contour indices from MediaPipe's canonical 468-point face mesh
const NOSE_PATHS = [
  [168, 6, 197, 195, 5, 4, 1, 19, 94, 2],
  [98, 97, 2, 326, 327],
];

function drawConnectionList(ctx, connections, toX, toY) {
  if (!connections) return;
  ctx.beginPath();
  for (let i = 0; i < connections.length; i++) {
    const { start, end } = connections[i];
    const uvA = CANONICAL_FACE_UV[start];
    const uvB = CANONICAL_FACE_UV[end];
    if (!uvA || !uvB) continue;
    ctx.moveTo(toX(uvA[0]), toY(uvA[1]));
    ctx.lineTo(toX(uvB[0]), toY(uvB[1]));
  }
  ctx.stroke();
}

function renderFaceTemplate(dispW, dispH) {
  const dpr = window.devicePixelRatio || 1;
  templateCanvas.width = Math.round(dispW * dpr);
  templateCanvas.height = Math.round(dispH * dpr);
  templateCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  templateCtx.clearRect(0, 0, dispW, dispH);

  const size = Math.min(dispW, dispH) * 0.9;
  const offsetX = (dispW - size) / 2;
  const offsetY = (dispH - size) / 2;

  const toX = (u) => offsetX + u * size;
  const toY = (v) => offsetY + (1 - v) * size;

  templateCtx.strokeStyle = "rgba(255, 46, 136, 0.08)";
  templateCtx.lineWidth = 0.75;
  drawConnectionList(templateCtx, FaceLandmarker.FACE_LANDMARKS_TESSELATION, toX, toY);

  templateCtx.strokeStyle = "rgba(255, 46, 136, 0.36)";
  templateCtx.lineWidth = 1.5;
  templateCtx.lineCap = "round";
  templateCtx.lineJoin = "round";

  drawConnectionList(templateCtx, FaceLandmarker.FACE_LANDMARKS_FACE_OVAL, toX, toY);
  drawConnectionList(templateCtx, FaceLandmarker.FACE_LANDMARKS_LEFT_EYE, toX, toY);
  drawConnectionList(templateCtx, FaceLandmarker.FACE_LANDMARKS_RIGHT_EYE, toX, toY);
  drawConnectionList(templateCtx, FaceLandmarker.FACE_LANDMARKS_LEFT_EYEBROW, toX, toY);
  drawConnectionList(templateCtx, FaceLandmarker.FACE_LANDMARKS_RIGHT_EYEBROW, toX, toY);
  drawConnectionList(templateCtx, FaceLandmarker.FACE_LANDMARKS_LIPS, toX, toY);

  for (const path of NOSE_PATHS) {
    templateCtx.beginPath();
    for (let i = 0; i < path.length; i++) {
      const uv = CANONICAL_FACE_UV[path[i]];
      if (!uv) continue;
      const x = toX(uv[0]);
      const y = toY(uv[1]);
      if (i === 0) templateCtx.moveTo(x, y);
      else templateCtx.lineTo(x, y);
    }
    templateCtx.stroke();
  }
}

function hexToRgba(hex, alpha) {
  const clean = hex.replace("#", "");
  if (clean.length !== 6) return `rgba(0,0,0,${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r},${g},${b},${alpha})`;
}

function drawStampShape(ctx, brush, x, y, size, stamp, color) {
  ctx.save();
  ctx.translate(x, y);
  if (stamp.rot) ctx.rotate(stamp.rot);
  ctx.fillStyle = color;
  ctx.strokeStyle = color;

  const r = Math.max(2, size * 0.65);

  if (brush === "dotted") {
    ctx.beginPath();
    ctx.arc(0, 0, Math.max(1.5, size * 0.45), 0, Math.PI * 2);
    ctx.fill();
  } else if (brush === "airbrush") {
    const rad = Math.max(4, size * 1.15);
    const grad = ctx.createRadialGradient(0, 0, 0, 0, 0, rad);
    grad.addColorStop(0, hexToRgba(color, 0.28));
    grad.addColorStop(0.5, hexToRgba(color, 0.12));
    grad.addColorStop(1, hexToRgba(color, 0));
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(0, 0, rad, 0, Math.PI * 2);
    ctx.fill();
  } else if (brush === "calligraphy") {
    ctx.rotate(-Math.PI / 4);
    ctx.fillRect(-size * 0.65, -Math.max(1.2, size * 0.14), size * 1.3, Math.max(2.4, size * 0.28));
  } else if (brush === "glitter") {
    const specks = stamp.extras || [];
    for (let i = 0; i < specks.length; i++) {
      const sp = specks[i];
      ctx.save();
      ctx.translate(sp.dx * size, sp.dy * size);
      ctx.globalAlpha = sp.a;
      ctx.fillStyle = sp.white ? "#FFFFFF" : color;
      const sr = Math.max(1, sp.s * size * 0.22);
      ctx.beginPath();
      ctx.moveTo(0, -sr * 1.6);
      ctx.lineTo(sr * 0.45, -sr * 0.45);
      ctx.lineTo(sr * 1.6, 0);
      ctx.lineTo(sr * 0.45, sr * 0.45);
      ctx.lineTo(0, sr * 1.6);
      ctx.lineTo(-sr * 0.45, sr * 0.45);
      ctx.lineTo(-sr * 1.6, 0);
      ctx.lineTo(-sr * 0.45, -sr * 0.45);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
  } else if (brush === "crayon") {
    const grains = stamp.extras || [];
    for (let i = 0; i < grains.length; i++) {
      const g = grains[i];
      ctx.globalAlpha = g.a;
      ctx.beginPath();
      ctx.arc(g.dx * size, g.dy * size, Math.max(0.8, size * 0.12), 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (brush === "bubbles") {
    const br = Math.max(2.5, r * (stamp.scale || 1));
    ctx.lineWidth = Math.max(1.2, size * 0.13);
    ctx.globalAlpha = 0.85;
    ctx.beginPath();
    ctx.arc(0, 0, br, 0, Math.PI * 2);
    ctx.stroke();

    ctx.strokeStyle = "#FFFFFF";
    ctx.lineWidth = Math.max(1, size * 0.09);
    ctx.beginPath();
    ctx.arc(0, 0, br * 0.68, -Math.PI * 0.82, -Math.PI * 0.42);
    ctx.stroke();
  } else if (brush === "star") {
    const spikes = 5;
    const inner = r * 0.45;
    ctx.beginPath();
    for (let i = 0; i < spikes * 2; i++) {
      const rad = i % 2 === 0 ? r : inner;
      const angle = (i * Math.PI) / spikes - Math.PI / 2;
      const px = Math.cos(angle) * rad;
      const py = Math.sin(angle) * rad;
      if (i === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
    ctx.fill();
  } else if (brush === "sparkle") {
    const inner = r * 0.25;
    ctx.beginPath();
    ctx.moveTo(0, -r);
    ctx.lineTo(inner, -inner);
    ctx.lineTo(r, 0);
    ctx.lineTo(inner, inner);
    ctx.lineTo(0, r);
    ctx.lineTo(-inner, inner);
    ctx.lineTo(-r, 0);
    ctx.lineTo(-inner, -inner);
    ctx.closePath();
    ctx.fill();
  } else if (brush === "heart") {
    const s = r * 0.9;
    ctx.beginPath();
    ctx.moveTo(0, s * 0.85);
    ctx.bezierCurveTo(-s * 1.2, s * 0.1, -s * 0.95, -s * 0.85, 0, -s * 0.3);
    ctx.bezierCurveTo(s * 0.95, -s * 0.85, s * 1.2, s * 0.1, 0, s * 0.85);
    ctx.closePath();
    ctx.fill();
  } else if (brush === "flower") {
    const petalDist = r * 0.52;
    const petalR = r * 0.36;
    for (let i = 0; i < 5; i++) {
      const angle = (i * Math.PI * 2) / 5 - Math.PI / 2;
      ctx.beginPath();
      ctx.arc(Math.cos(angle) * petalDist, Math.sin(angle) * petalDist, petalR, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = "#FFF0F6";
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.26, 0, Math.PI * 2);
    ctx.fill();
  } else if (brush === "butterfly") {
    ctx.beginPath();
    ctx.ellipse(-r * 0.45, -r * 0.25, r * 0.45, r * 0.35, -0.4, 0, Math.PI * 2);
    ctx.ellipse(r * 0.45, -r * 0.25, r * 0.45, r * 0.35, 0.4, 0, Math.PI * 2);
    ctx.ellipse(-r * 0.35, r * 0.3, r * 0.32, r * 0.25, 0.4, 0, Math.PI * 2);
    ctx.ellipse(r * 0.35, r * 0.3, r * 0.32, r * 0.25, -0.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.lineWidth = Math.max(1.2, r * 0.18);
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(0, -r * 0.45);
    ctx.lineTo(0, r * 0.55);
    ctx.stroke();
  } else if (brush === "bow") {
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(-r * 0.9, -r * 0.5);
    ctx.lineTo(-r * 0.9, r * 0.45);
    ctx.closePath();
    ctx.moveTo(0, 0);
    ctx.lineTo(r * 0.9, -r * 0.5);
    ctx.lineTo(r * 0.9, r * 0.45);
    ctx.closePath();
    ctx.fill();
    ctx.lineWidth = Math.max(1.2, r * 0.18);
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(-r * 0.15, r * 0.1);
    ctx.lineTo(-r * 0.5, r * 0.85);
    ctx.moveTo(r * 0.15, r * 0.1);
    ctx.lineTo(r * 0.5, r * 0.85);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.22, 0, Math.PI * 2);
    ctx.fill();
  } else if (brush === "cherry") {
    // Green stem
    ctx.strokeStyle = "#22C55E";
    ctx.lineWidth = Math.max(1.4, r * 0.16);
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(-r * 0.45, r * 0.25);
    ctx.quadraticCurveTo(-r * 0.2, -r * 0.55, r * 0.1, -r * 0.85);
    ctx.quadraticCurveTo(r * 0.3, -r * 0.45, r * 0.45, r * 0.25);
    ctx.stroke();
    // Cherries in selected color
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(-r * 0.45, r * 0.4, r * 0.36, 0, Math.PI * 2);
    ctx.arc(r * 0.45, r * 0.4, r * 0.36, 0, Math.PI * 2);
    ctx.fill();
  } else if (brush === "lightning") {
    ctx.beginPath();
    ctx.moveTo(r * 0.15, -r);
    ctx.lineTo(-r * 0.55, r * 0.1);
    ctx.lineTo(0, r * 0.1);
    ctx.lineTo(-r * 0.2, r);
    ctx.lineTo(r * 0.6, -r * 0.1);
    ctx.lineTo(r * 0.05, -r * 0.1);
    ctx.closePath();
    ctx.fill();
  }

  ctx.restore();
}

function drawLineSegment(ctx, x1, y1, x2, y2, size, color, isEraser) {
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.lineWidth = size;

  if (isEraser) {
    ctx.globalCompositeOperation = "destination-out";
    ctx.strokeStyle = "#000000";
  } else {
    ctx.globalCompositeOperation = "source-over";
    ctx.strokeStyle = color;
  }

  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  ctx.restore();
}

function drawNeonSegment(ctx, x1, y1, x2, y2, size, color) {
  ctx.save();
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.shadowColor = color;
  ctx.shadowBlur = Math.max(4, size * 0.9);
  ctx.strokeStyle = color;
  ctx.lineWidth = size * 1.15;
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();

  ctx.shadowBlur = 0;
  ctx.strokeStyle = "#FFFFFF";
  ctx.lineWidth = Math.max(1.5, size * 0.42);
  ctx.beginPath();
  ctx.moveTo(x1, y1);
  ctx.lineTo(x2, y2);
  ctx.stroke();
  ctx.restore();
}

function renderStroke(stroke, dispW, dispH) {
  if (stroke.tool === "fill") {
    drawCtx.save();
    drawCtx.globalCompositeOperation = "source-over";
    drawCtx.fillStyle = stroke.color;
    drawCtx.fillRect(0, 0, dispW, dispH);
    drawCtx.restore();
    return;
  }

  const pts = stroke.points;
  if (stroke.tool === "eraser" || stroke.brush === "pen" || stroke.brush === "marker") {
    if (pts.length === 0) return;
    const isMarker = stroke.tool === "brush" && stroke.brush === "marker";
    drawCtx.save();
    drawCtx.lineCap = isMarker ? "square" : "round";
    drawCtx.lineJoin = "round";
    drawCtx.lineWidth = isMarker ? stroke.size * 1.35 : stroke.size;
    if (isMarker) drawCtx.globalAlpha = 0.78;
    if (stroke.tool === "eraser") {
      drawCtx.globalCompositeOperation = "destination-out";
      drawCtx.strokeStyle = "#000000";
    } else {
      drawCtx.globalCompositeOperation = "source-over";
      drawCtx.strokeStyle = stroke.color;
    }
    drawCtx.beginPath();
    if (pts.length === 1) {
      const x = pts[0][0] * dispW;
      const y = pts[0][1] * dispH;
      drawCtx.moveTo(x, y);
      drawCtx.lineTo(x + 0.01, y + 0.01);
    } else {
      drawCtx.moveTo(pts[0][0] * dispW, pts[0][1] * dispH);
      for (let i = 1; i < pts.length; i++) {
        drawCtx.lineTo(pts[i][0] * dispW, pts[i][1] * dispH);
      }
    }
    drawCtx.stroke();
    drawCtx.restore();
  } else if (stroke.brush === "neon") {
    if (pts.length === 0) return;
    drawCtx.save();
    drawCtx.lineCap = "round";
    drawCtx.lineJoin = "round";
    drawCtx.beginPath();
    if (pts.length === 1) {
      const x = pts[0][0] * dispW;
      const y = pts[0][1] * dispH;
      drawCtx.moveTo(x, y);
      drawCtx.lineTo(x + 0.01, y + 0.01);
    } else {
      drawCtx.moveTo(pts[0][0] * dispW, pts[0][1] * dispH);
      for (let i = 1; i < pts.length; i++) {
        drawCtx.lineTo(pts[i][0] * dispW, pts[i][1] * dispH);
      }
    }
    drawCtx.shadowColor = stroke.color;
    drawCtx.shadowBlur = Math.max(4, stroke.size * 0.9);
    drawCtx.strokeStyle = stroke.color;
    drawCtx.lineWidth = stroke.size * 1.15;
    drawCtx.stroke();

    drawCtx.shadowBlur = 0;
    drawCtx.strokeStyle = "#FFFFFF";
    drawCtx.lineWidth = Math.max(1.5, stroke.size * 0.42);
    drawCtx.stroke();
    drawCtx.restore();
  } else if (stroke.brush === "rainbow") {
    if (pts.length === 0) return;
    let dist = 0;
    if (pts.length === 1) {
      const x = pts[0][0] * dispW;
      const y = pts[0][1] * dispH;
      drawLineSegment(drawCtx, x, y, x + 0.01, y + 0.01, stroke.size, "hsl(0, 95%, 55%)", false);
      return;
    }
    for (let i = 1; i < pts.length; i++) {
      const x1 = pts[i - 1][0] * dispW;
      const y1 = pts[i - 1][1] * dispH;
      const x2 = pts[i][0] * dispW;
      const y2 = pts[i][1] * dispH;
      dist += Math.hypot(x2 - x1, y2 - y1);
      const hue = (dist * 1.8) % 360;
      drawLineSegment(drawCtx, x1, y1, x2, y2, stroke.size, `hsl(${hue}, 95%, 55%)`, false);
    }
  } else if (STAMP_BRUSHES.has(stroke.brush)) {
    const stamps = stroke.stamps;
    for (let i = 0; i < stamps.length; i++) {
      const st = stamps[i];
      drawStampShape(
        drawCtx,
        stroke.brush,
        st.nx * dispW,
        st.ny * dispH,
        stroke.size,
        st,
        stroke.color
      );
    }
  }
}

function redrawAllStrokes() {
  const dispW = drawCanvas.clientWidth;
  const dispH = drawCanvas.clientHeight;
  if (!dispW || !dispH) return;

  drawCtx.clearRect(0, 0, dispW, dispH);
  for (let i = 0; i < strokes.length; i++) {
    renderStroke(strokes[i], dispW, dispH);
  }
}

function updateUndoButton() {
  undoBtn.disabled = strokes.length === 0 && clearUndoSnapshots.length === 0;
}

function resizeCanvases() {
  const dispW = drawCanvas.clientWidth;
  const dispH = drawCanvas.clientHeight;
  if (!dispW || !dispH) return;

  renderFaceTemplate(dispW, dispH);

  const dpr = window.devicePixelRatio || 1;
  const targetW = Math.round(dispW * dpr);
  const targetH = Math.round(dispH * dpr);

  if (drawCanvas.width !== targetW || drawCanvas.height !== targetH) {
    drawCanvas.width = targetW;
    drawCanvas.height = targetH;
  }

  drawCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
  redrawAllStrokes();
}

function getLocalPoint(e) {
  const rect = drawCanvas.getBoundingClientRect();
  return {
    x: e.clientX - rect.left,
    y: e.clientY - rect.top,
  };
}

function getStampSpacing(brush, size) {
  if (brush === "calligraphy") return Math.max(1, size * 0.16);
  if (brush === "airbrush") return Math.max(2, size * 0.35);
  if (brush === "crayon") return Math.max(2, size * 0.3);
  if (brush === "glitter") return Math.max(5, size * 0.9);
  if (brush === "bubbles") return Math.max(7, size * 1.35);
  if (brush === "dotted") return Math.max(4, size * 1.55);
  return Math.max(6, size * 1.6);
}

function buildStampData(brush, nx, ny) {
  const rot = ROTATED_STAMPS.has(brush) ? (Math.random() - 0.5) * 0.7 : 0;
  const stamp = { nx, ny, rot };

  if (brush === "glitter") {
    const extras = [];
    for (let i = 0; i < 6; i++) {
      const ang = Math.random() * Math.PI * 2;
      const dist = Math.random() * 0.85;
      extras.push({
        dx: Math.cos(ang) * dist,
        dy: Math.sin(ang) * dist,
        s: 0.4 + Math.random() * 0.7,
        a: 0.5 + Math.random() * 0.5,
        white: Math.random() < 0.35,
      });
    }
    stamp.extras = extras;
  } else if (brush === "crayon") {
    const extras = [];
    for (let i = 0; i < 12; i++) {
      const ang = Math.random() * Math.PI * 2;
      const dist = Math.random() * 0.52;
      extras.push({
        dx: Math.cos(ang) * dist,
        dy: Math.sin(ang) * dist,
        a: 0.3 + Math.random() * 0.55,
      });
    }
    stamp.extras = extras;
  } else if (brush === "bubbles") {
    stamp.scale = 0.6 + Math.random() * 0.65;
  }

  return stamp;
}

function selectBrush(brushName) {
  activeTool = "brush";
  activeBrush = brushName;
  eraserBtn.classList.remove("is-active");
  for (const btn of brushButtons) {
    btn.classList.toggle("is-active", btn.dataset.brush === brushName);
  }
}

function selectEraser() {
  activeTool = "eraser";
  eraserBtn.classList.add("is-active");
  for (const btn of brushButtons) {
    btn.classList.remove("is-active");
  }
}

function selectColor(color, selectedEl) {
  activeColor = color;
  for (const sw of swatchButtons) {
    sw.classList.toggle("is-selected", sw === selectedEl);
  }
  customSwatchLabel.classList.toggle("is-selected", selectedEl === customSwatchLabel);
  if (activeTool === "eraser") {
    selectBrush(activeBrush);
  }
}

function showSwatchName(name) {
  if (!name) return;
  swatchLabelEl.textContent = name;
  swatchLabelEl.hidden = false;
}

function hideSwatchName() {
  swatchLabelEl.hidden = true;
}

for (const btn of brushButtons) {
  btn.addEventListener("click", () => selectBrush(btn.dataset.brush));
}

eraserBtn.addEventListener("click", selectEraser);

const allSwatches = [...swatchButtons, customSwatchLabel];
for (const sw of allSwatches) {
  sw.addEventListener("mouseenter", () => showSwatchName(sw.dataset.name));
  sw.addEventListener("mouseleave", hideSwatchName);
  sw.addEventListener("pointerdown", () => {
    clearTimeout(longPressTimer);
    longPressTimer = setTimeout(() => showSwatchName(sw.dataset.name), 380);
  });
  sw.addEventListener("pointerup", () => clearTimeout(longPressTimer));
  sw.addEventListener("pointercancel", () => clearTimeout(longPressTimer));
}

for (const sw of swatchButtons) {
  sw.addEventListener("click", () => selectColor(sw.dataset.color, sw));
}

customColorInput.addEventListener("input", (e) => {
  const color = e.target.value;
  customSwatchLabel.style.backgroundColor = color;
  selectColor(color, customSwatchLabel);
});

brushSizeInput.addEventListener("input", (e) => {
  brushSize = Number(e.target.value);
  brushSizeValue.textContent = `${brushSize}px`;
});

undoBtn.addEventListener("click", () => {
  if (strokes.length > 0) {
    strokes.pop();
  } else if (clearUndoSnapshots.length > 0) {
    const prev = clearUndoSnapshots.pop();
    strokes.push(...prev);
  }
  redrawAllStrokes();
  updateUndoButton();
});

clearBtn.addEventListener("click", () => {
  if (strokes.length === 0) return;
  clearUndoSnapshots.push(strokes.splice(0, strokes.length));
  redrawAllStrokes();
  updateUndoButton();
});

fillAllBtn.addEventListener("click", () => {
  strokes.push({
    tool: "fill",
    color: activeColor,
  });
  redrawAllStrokes();
  updateUndoButton();
});

drawCanvas.addEventListener("pointerdown", (e) => {
  if (e.button !== undefined && e.button !== 0) return;
  e.preventDefault();

  const dispW = drawCanvas.clientWidth;
  const dispH = drawCanvas.clientHeight;
  if (!dispW || !dispH) return;

  activePointerId = e.pointerId;
  drawCanvas.setPointerCapture(e.pointerId);

  const pt = getLocalPoint(e);
  lastX = pt.x;
  lastY = pt.y;
  carryDist = 0;
  rainbowDist = 0;

  currentStroke = {
    tool: activeTool,
    brush: activeBrush,
    color: activeColor,
    size: brushSize,
    points: [[pt.x / dispW, pt.y / dispH]],
    stamps: [],
  };

  if (activeTool === "brush" && STAMP_BRUSHES.has(activeBrush)) {
    const st = buildStampData(activeBrush, pt.x / dispW, pt.y / dispH);
    currentStroke.stamps.push(st);
    drawStampShape(drawCtx, activeBrush, pt.x, pt.y, brushSize, st, activeColor);
  } else if (activeTool === "brush" && activeBrush === "rainbow") {
    drawLineSegment(drawCtx, pt.x, pt.y, pt.x + 0.01, pt.y + 0.01, brushSize, "hsl(0, 95%, 55%)", false);
  } else if (activeTool === "brush" && activeBrush === "neon") {
    drawNeonSegment(drawCtx, pt.x, pt.y, pt.x + 0.01, pt.y + 0.01, brushSize, activeColor);
  } else if (activeTool === "brush" && activeBrush === "marker") {
    drawLineSegment(drawCtx, pt.x, pt.y, pt.x + 0.01, pt.y + 0.01, brushSize * 1.35, activeColor, false);
  } else {
    drawLineSegment(
      drawCtx,
      pt.x,
      pt.y,
      pt.x + 0.01,
      pt.y + 0.01,
      brushSize,
      activeColor,
      activeTool === "eraser"
    );
  }
});

drawCanvas.addEventListener("pointermove", (e) => {
  if (!currentStroke || e.pointerId !== activePointerId) return;
  e.preventDefault();

  const dispW = drawCanvas.clientWidth;
  const dispH = drawCanvas.clientHeight;
  if (!dispW || !dispH) return;

  const pt = getLocalPoint(e);
  const dx = pt.x - lastX;
  const dy = pt.y - lastY;
  const segLen = Math.hypot(dx, dy);
  if (segLen < 0.25) return;

  currentStroke.points.push([pt.x / dispW, pt.y / dispH]);

  if (currentStroke.tool === "brush" && STAMP_BRUSHES.has(currentStroke.brush)) {
    const spacing = getStampSpacing(currentStroke.brush, currentStroke.size);
    let distCovered = spacing - carryDist;

    while (distCovered <= segLen) {
      const t = distCovered / segLen;
      const sx = lastX + dx * t;
      const sy = lastY + dy * t;
      const st = buildStampData(currentStroke.brush, sx / dispW, sy / dispH);
      currentStroke.stamps.push(st);
      drawStampShape(
        drawCtx,
        currentStroke.brush,
        sx,
        sy,
        currentStroke.size,
        st,
        currentStroke.color
      );
      distCovered += spacing;
    }

    carryDist = segLen - (distCovered - spacing);
  } else if (currentStroke.tool === "brush" && currentStroke.brush === "rainbow") {
    rainbowDist += segLen;
    const hue = (rainbowDist * 1.8) % 360;
    drawLineSegment(
      drawCtx,
      lastX,
      lastY,
      pt.x,
      pt.y,
      currentStroke.size,
      `hsl(${hue}, 95%, 55%)`,
      false
    );
  } else if (currentStroke.tool === "brush" && currentStroke.brush === "neon") {
    drawNeonSegment(drawCtx, lastX, lastY, pt.x, pt.y, currentStroke.size, currentStroke.color);
  } else if (currentStroke.tool === "brush" && currentStroke.brush === "marker") {
    drawLineSegment(
      drawCtx,
      lastX,
      lastY,
      pt.x,
      pt.y,
      currentStroke.size * 1.35,
      currentStroke.color,
      false
    );
  } else {
    drawLineSegment(
      drawCtx,
      lastX,
      lastY,
      pt.x,
      pt.y,
      currentStroke.size,
      currentStroke.color,
      currentStroke.tool === "eraser"
    );
  }

  lastX = pt.x;
  lastY = pt.y;
});

function finishStroke(e) {
  if (!currentStroke || e.pointerId !== activePointerId) return;
  const completed = currentStroke;
  strokes.push(completed);
  currentStroke = null;
  activePointerId = null;
  // Re-render marker/neon strokes cleanly as a single path so no segment-overlap seams remain
  if (completed.tool === "brush" && (completed.brush === "marker" || completed.brush === "neon")) {
    redrawAllStrokes();
  }
  updateUndoButton();
}

drawCanvas.addEventListener("pointerup", finishStroke);
drawCanvas.addEventListener("pointercancel", finishStroke);

const resizeObserver = new ResizeObserver(resizeCanvases);
resizeObserver.observe(drawCanvas);
resizeCanvases();
