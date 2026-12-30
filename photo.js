const photoBtn = document.getElementById("photo-btn");
const polaroidBtn = document.getElementById("polaroid-btn");
const threePosesBtn = document.getElementById("three-poses-btn");
const webcamEl = document.getElementById("webcam");
const overlayEl = document.getElementById("landmark-overlay");
const errorMessageEl = document.getElementById("error-message");

const countdownOverlay = document.getElementById("countdown-overlay");
const countdownLabel = document.getElementById("countdown-label");
const countdownNumber = document.getElementById("countdown-number");
const flashOverlay = document.getElementById("flash-overlay");

const photoModal = document.getElementById("photo-modal");
const photoPreviewImg = document.getElementById("photo-preview-img");
const downloadPhotoBtn = document.getElementById("download-photo-btn");
const sharePhotoBtn = document.getElementById("share-photo-btn");
const retakePhotoBtn = document.getElementById("retake-photo-btn");

let isCapturing = false;
let lastMode = "polaroid";
let currentBlob = null;
let currentPreviewUrl = null;

function wait(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function showCameraNeededError() {
  errorMessageEl.textContent = "Start the camera before taking a photo.";
  errorMessageEl.hidden = false;
}

function isCameraReady() {
  return Boolean(webcamEl.srcObject && webcamEl.readyState >= 2 && webcamEl.videoWidth > 0);
}

function setCaptureButtonsDisabled(disabled) {
  photoBtn.disabled = disabled;
  polaroidBtn.disabled = disabled;
  threePosesBtn.disabled = disabled;
}

async function runCountdown(poseLabel) {
  if (poseLabel) {
    countdownLabel.textContent = poseLabel;
    countdownLabel.hidden = false;
  } else {
    countdownLabel.hidden = true;
  }

  countdownOverlay.hidden = false;
  for (let sec = 3; sec >= 1; sec--) {
    countdownNumber.textContent = String(sec);
    await wait(1000);
  }
  countdownOverlay.hidden = true;
}

async function triggerFlash() {
  flashOverlay.hidden = false;
  await wait(120);
  flashOverlay.hidden = true;
}

/**
 * Captures the mirrored webcam + aligned Three.js filter overlay,
 * center-cropped to targetW x targetH so faces are never stretched.
 */
function captureCroppedComposite(targetW, targetH) {
  const vidW = webcamEl.videoWidth;
  const vidH = webcamEl.videoHeight;
  const dispW = webcamEl.clientWidth || vidW;
  const dispH = webcamEl.clientHeight || vidH;

  // Match the exact visible object-fit: cover region of #webcam
  const coverScale = Math.max(dispW / vidW, dispH / vidH);
  const visW = dispW / coverScale;
  const visH = dispH / coverScale;
  const visX = (vidW - visW) / 2;
  const visY = (vidH - visH) / 2;

  const compW = Math.max(dispW, Math.round(visW));
  const compH = Math.max(dispH, Math.round(visH));
  const compCanvas = document.createElement("canvas");
  compCanvas.width = compW;
  compCanvas.height = compH;
  const compCtx = compCanvas.getContext("2d");

  // Draw mirrored video
  compCtx.save();
  compCtx.translate(compW, 0);
  compCtx.scale(-1, 1);
  compCtx.drawImage(webcamEl, visX, visY, visW, visH, 0, 0, compW, compH);
  compCtx.restore();

  // Composite aligned Three.js face filter overlay
  if (overlayEl.width > 0 && overlayEl.height > 0) {
    compCtx.drawImage(overlayEl, 0, 0, overlayEl.width, overlayEl.height, 0, 0, compW, compH);
  }

  // Center-crop composite to target aspect ratio without stretching
  const out = document.createElement("canvas");
  out.width = targetW;
  out.height = targetH;
  const outCtx = out.getContext("2d");

  const cropScale = Math.max(targetW / compW, targetH / compH);
  const sw = targetW / cropScale;
  const sh = targetH / cropScale;
  const sx = (compW - sw) / 2;
  const sy = (compH - sh) / 2;

  outCtx.drawImage(compCanvas, sx, sy, sw, sh, 0, 0, targetW, targetH);
  return out;
}

function drawFourPointStar(ctx, x, y, radius, color) {
  const inner = radius * 0.28;
  ctx.save();
  ctx.translate(x, y);
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.moveTo(0, -radius);
  ctx.lineTo(inner, -inner);
  ctx.lineTo(radius, 0);
  ctx.lineTo(inner, inner);
  ctx.lineTo(0, radius);
  ctx.lineTo(-inner, inner);
  ctx.lineTo(-radius, 0);
  ctx.lineTo(-inner, -inner);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawBottomRightWatermark(ctx, width, height, { color = "#FFFFFF", outline = true } = {}) {
  const fontSize = Math.max(12, Math.round(width * 0.02));
  ctx.save();
  ctx.font = `400 ${fontSize}px "Young Serif", Georgia, serif`;
  ctx.textAlign = "right";
  ctx.textBaseline = "bottom";
  const x = width - Math.round(width * 0.025);
  const y = height - Math.round(width * 0.022);
  if (outline) {
    ctx.lineJoin = "round";
    ctx.lineWidth = Math.max(2, Math.round(fontSize * 0.14));
    ctx.strokeStyle = "rgba(0, 0, 0, 0.45)";
    ctx.strokeText("filterthingy", x, y);
  }
  ctx.fillStyle = color;
  ctx.fillText("filterthingy", x, y);
  ctx.restore();
}

async function buildPolaroidPng(photoCanvas) {
  await document.fonts.ready;

  const width = 1200;
  const height = 1480;
  const pad = 80;
  const photoSize = width - pad * 2; // 1040 x 1040

  const out = document.createElement("canvas");
  out.width = width;
  out.height = height;
  const ctx = out.getContext("2d");

  // Very pale pink polaroid frame
  ctx.fillStyle = "#FFF0F6";
  ctx.fillRect(0, 0, width, height);

  ctx.drawImage(photoCanvas, pad, pad, photoSize, photoSize);

  // Subtle bubblegum border around photo window
  ctx.strokeStyle = "#FFC1DC";
  ctx.lineWidth = 3;
  ctx.strokeRect(pad, pad, photoSize, photoSize);

  // Small "filterthingy" (~2% of width) in Young Serif hot pink at bottom right + two tiny pink stars
  const fontSize = Math.round(width * 0.02);
  const x = width - 48;
  const y = height - 40;
  ctx.font = `400 ${fontSize}px "Young Serif", Georgia, serif`;
  ctx.textAlign = "right";
  ctx.textBaseline = "bottom";
  ctx.fillStyle = "#FF2E88";
  const label = "filterthingy";
  const textWidth = ctx.measureText(label).width;
  ctx.fillText(label, x, y);

  drawFourPointStar(ctx, x - textWidth - 16, y - fontSize * 0.48, 7, "#FF2E88");
  drawFourPointStar(ctx, x + 16, y - fontSize * 0.48, 7, "#FF2E88");

  return out;
}

async function buildThreePosesPng(photoCanvases) {
  await document.fonts.ready;

  const width = 1200;
  const height = 2280;
  const out = document.createElement("canvas");
  out.width = width;
  out.height = height;
  const ctx = out.getContext("2d");

  // Tall hot pink background
  ctx.fillStyle = "#FF2E88";
  ctx.fillRect(0, 0, width, height);

  // Scattered white, pale pink, and bubblegum stars
  const starColors = ["#FFFFFF", "#FFF0F6", "#FFC1DC"];
  for (let i = 0; i < 120; i++) {
    const sx = Math.random() * width;
    const sy = Math.random() * height;
    const sr = 6 + Math.random() * 10;
    const color = starColors[i % starColors.length];
    ctx.save();
    ctx.globalAlpha = 0.55 + Math.random() * 0.4;
    drawFourPointStar(ctx, sx, sy, sr, color);
    ctx.restore();
  }

  // 3 small pale-pink polaroids, slightly tilted and well-spaced so faces never overlap
  const cardW = 700;
  const cardH = 660;
  const cardPad = 36;
  const photoW = cardW - cardPad * 2; // 628
  const photoH = 520;

  const placements = [
    { cx: 560, cy: 400, angle: -0.065 },
    { cx: 645, cy: 1120, angle: 0.055 },
    { cx: 565, cy: 1840, angle: -0.045 },
  ];

  for (let i = 0; i < 3; i++) {
    const { cx, cy, angle } = placements[i];
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);

    ctx.fillStyle = "#FFF0F6";
    ctx.fillRect(-cardW / 2, -cardH / 2, cardW, cardH);

    ctx.strokeStyle = "#FFC1DC";
    ctx.lineWidth = 4;
    ctx.strokeRect(-cardW / 2, -cardH / 2, cardW, cardH);

    ctx.drawImage(
      photoCanvases[i],
      -cardW / 2 + cardPad,
      -cardH / 2 + cardPad,
      photoW,
      photoH
    );

    ctx.restore();
  }

  drawBottomRightWatermark(ctx, width, height, { color: "#FFFFFF", outline: false });
  return out;
}

function canvasToPngBlob(canvas) {
  return new Promise((resolve) => {
    canvas.toBlob((blob) => resolve(blob), "image/png");
  });
}

function openPreviewModal(blob) {
  if (currentPreviewUrl) {
    URL.revokeObjectURL(currentPreviewUrl);
  }
  currentBlob = blob;
  currentPreviewUrl = URL.createObjectURL(blob);
  photoPreviewImg.src = currentPreviewUrl;

  const file = new File([blob], `filterthingy-${lastMode}.png`, { type: "image/png" });
  const canShareFiles =
    typeof navigator.share === "function" &&
    typeof navigator.canShare === "function" &&
    navigator.canShare({ files: [file] });

  sharePhotoBtn.hidden = !canShareFiles;
  photoModal.hidden = false;
}

function closePreviewModal() {
  photoModal.hidden = true;
}

async function captureFullResPhoto() {
  await document.fonts.ready;

  const vidW = webcamEl.videoWidth;
  const vidH = webcamEl.videoHeight;
  const dispW = webcamEl.clientWidth || vidW;
  const dispH = webcamEl.clientHeight || vidH;

  const out = document.createElement("canvas");
  out.width = vidW;
  out.height = vidH;
  const ctx = out.getContext("2d");

  // Draw mirrored full-resolution video
  ctx.save();
  ctx.translate(vidW, 0);
  ctx.scale(-1, 1);
  ctx.drawImage(webcamEl, 0, 0, vidW, vidH);
  ctx.restore();

  // Map the object-fit: cover overlay back onto the full camera frame
  if (overlayEl.width > 0 && overlayEl.height > 0) {
    const coverScale = Math.max(dispW / vidW, dispH / vidH);
    const visW = dispW / coverScale;
    const visH = dispH / coverScale;
    const visX = (vidW - visW) / 2;
    const visY = (vidH - visH) / 2;
    ctx.drawImage(overlayEl, 0, 0, overlayEl.width, overlayEl.height, visX, visY, visW, visH);
  }

  drawBottomRightWatermark(ctx, vidW, vidH);
  return out;
}

async function runPhotoMode() {
  if (isCapturing) return;
  if (!isCameraReady()) {
    showCameraNeededError();
    return;
  }

  errorMessageEl.hidden = true;
  lastMode = "photo";
  isCapturing = true;
  setCaptureButtonsDisabled(true);

  try {
    await runCountdown("");
    await triggerFlash();
    const finalCanvas = await captureFullResPhoto();
    const blob = await canvasToPngBlob(finalCanvas);
    openPreviewModal(blob);
  } finally {
    isCapturing = false;
    setCaptureButtonsDisabled(false);
  }
}

async function runPolaroidMode() {
  if (isCapturing) return;
  if (!isCameraReady()) {
    showCameraNeededError();
    return;
  }

  errorMessageEl.hidden = true;
  lastMode = "polaroid";
  isCapturing = true;
  setCaptureButtonsDisabled(true);

  try {
    await runCountdown("");
    await triggerFlash();
    const shot = captureCroppedComposite(1040, 1040);
    const finalCanvas = await buildPolaroidPng(shot);
    const blob = await canvasToPngBlob(finalCanvas);
    openPreviewModal(blob);
  } finally {
    isCapturing = false;
    setCaptureButtonsDisabled(false);
  }
}

async function runThreePosesMode() {
  if (isCapturing) return;
  if (!isCameraReady()) {
    showCameraNeededError();
    return;
  }

  errorMessageEl.hidden = true;
  lastMode = "three-poses";
  isCapturing = true;
  setCaptureButtonsDisabled(true);

  try {
    const shots = [];
    for (let i = 1; i <= 3; i++) {
      await runCountdown(`Pose ${i} of 3`);
      await triggerFlash();
      shots.push(captureCroppedComposite(628, 520));
    }
    const finalCanvas = await buildThreePosesPng(shots);
    const blob = await canvasToPngBlob(finalCanvas);
    openPreviewModal(blob);
  } finally {
    isCapturing = false;
    setCaptureButtonsDisabled(false);
  }
}

photoBtn.addEventListener("click", runPhotoMode);
polaroidBtn.addEventListener("click", runPolaroidMode);
threePosesBtn.addEventListener("click", runThreePosesMode);

downloadPhotoBtn.addEventListener("click", () => {
  if (!currentPreviewUrl) return;
  const a = document.createElement("a");
  a.href = currentPreviewUrl;
  a.download = `filterthingy-${lastMode}-${Date.now()}.png`;
  a.click();
});

sharePhotoBtn.addEventListener("click", async () => {
  if (!currentBlob) return;
  const file = new File([currentBlob], `filterthingy-${lastMode}.png`, { type: "image/png" });
  try {
    await navigator.share({
      title: "filterthingy",
      files: [file],
    });
  } catch (err) {
    // Ignore user-cancelled share sheet
  }
});

retakePhotoBtn.addEventListener("click", () => {
  closePreviewModal();
  if (lastMode === "three-poses") {
    runThreePosesMode();
  } else if (lastMode === "polaroid") {
    runPolaroidMode();
  } else {
    runPhotoMode();
  }
});

photoModal.addEventListener("click", (e) => {
  if (e.target === photoModal) {
    closePreviewModal();
  }
});

window.addEventListener("keydown", (e) => {
  if (e.key === "Escape" && !photoModal.hidden) {
    closePreviewModal();
  }
});
