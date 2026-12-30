import * as THREE from "https://cdn.jsdelivr.net/npm/three@0.168.0/build/three.module.js";
import {
  FaceLandmarker,
  FilesetResolver,
} from "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/vision_bundle.mjs";
import {
  CANONICAL_FACE_TRIANGLES,
  CANONICAL_FACE_UV,
} from "./canonical-face-uv.js";

const startCameraBtn = document.getElementById("start-camera-btn");
const trackerStatusEl = document.getElementById("tracker-status");
const errorMessageEl = document.getElementById("error-message");
const webcamEl = document.getElementById("webcam");
const overlayEl = document.getElementById("landmark-overlay");
const drawingCanvas = document.getElementById("drawing-area");
const undoBtn = document.getElementById("undo-btn");
const clearBtn = document.getElementById("clear-btn");

const MAX_FACES = 4;
const VERTEX_COUNT = 468;
const FACE_OPACITY = 0.95;

const INNER_MOUTH_INDICES = new Set([
  78, 191, 80, 81, 82, 13, 312, 311, 310, 415,
  308, 324, 318, 402, 317, 14, 87, 178, 88, 95,
]);

// One Euro filter parameters for normalized [0, 1] landmark coordinates
const ONE_EURO_MIN_CUTOFF = 1.0;
const ONE_EURO_BETA = 25.0;
const ONE_EURO_D_CUTOFF = 1.0;

let faceLandmarker = null;
let lastVideoTime = -1;
let lastFrameNow = 0;
let detectLoopRunning = false;
let textureDirty = true;

function showError(message) {
  errorMessageEl.textContent = message;
  errorMessageEl.hidden = false;
}

function clearError() {
  errorMessageEl.textContent = "";
  errorMessageEl.hidden = true;
}

function getCameraErrorMessage(err) {
  if (!err || !err.name) {
    return "Could not access the camera.";
  }

  switch (err.name) {
    case "NotAllowedError":
    case "PermissionDeniedError":
      return "Camera access was denied. Allow camera permission in your browser and try again.";
    case "NotFoundError":
    case "DevicesNotFoundError":
      return "No camera was found on this device.";
    case "NotReadableError":
    case "TrackStartError":
      return "Camera is already in use by another application or could not be started.";
    case "OverconstrainedError":
      return "The available camera does not meet the requested video settings.";
    case "SecurityError":
      return "Camera access requires a secure context (HTTPS or localhost).";
    default:
      return `Could not access the camera: ${err.message || err.name}`;
  }
}

function smoothingAlpha(cutoff, dt) {
  const tau = 1.0 / (2 * Math.PI * cutoff);
  return 1.0 / (1.0 + tau / dt);
}

function createFaceOneEuroState() {
  return {
    active: false,
    x: new Float32Array(VERTEX_COUNT),
    y: new Float32Array(VERTEX_COUNT),
    dx: new Float32Array(VERTEX_COUNT),
    dy: new Float32Array(VERTEX_COUNT),
  };
}

function collectConnectionIndices(connections) {
  const set = new Set();
  if (!connections) return set;
  for (let i = 0; i < connections.length; i++) {
    set.add(connections[i].start);
    set.add(connections[i].end);
  }
  return set;
}

function buildOuterEdgeAlphas() {
  const ovalSet = collectConnectionIndices(FaceLandmarker.FACE_LANDMARKS_FACE_OVAL);
  const alphas = new Float32Array(VERTEX_COUNT);
  alphas.fill(1.0);

  for (const idx of ovalSet) {
    alphas[idx] = 0.0;
  }

  for (const idx of INNER_MOUTH_INDICES) {
    alphas[idx] = 0.0;
  }

  return alphas;
}

function buildFaceTriangleIndices() {
  const filtered = [];
  for (let i = 0; i < CANONICAL_FACE_TRIANGLES.length; i += 3) {
    const a = CANONICAL_FACE_TRIANGLES[i];
    const b = CANONICAL_FACE_TRIANGLES[i + 1];
    const c = CANONICAL_FACE_TRIANGLES[i + 2];
    if (
      INNER_MOUTH_INDICES.has(a) &&
      INNER_MOUTH_INDICES.has(b) &&
      INNER_MOUTH_INDICES.has(c)
    ) {
      continue;
    }
    filtered.push(a, b, c);
  }
  return filtered;
}

// --- Three.js Setup ---
const renderer = new THREE.WebGLRenderer({
  canvas: overlayEl,
  alpha: true,
  antialias: false,
  powerPreference: "default",
  premultipliedAlpha: false,
  preserveDrawingBuffer: true,
});
renderer.setClearColor(0x000000, 0);
renderer.toneMapping = THREE.NoToneMapping;

const scene = new THREE.Scene();
const camera = new THREE.OrthographicCamera(0, 1, 0, 1, -1000, 1000);
camera.position.z = 10;

const drawingTexture = new THREE.CanvasTexture(drawingCanvas);
drawingTexture.colorSpace = THREE.NoColorSpace;
drawingTexture.minFilter = THREE.LinearFilter;
drawingTexture.magFilter = THREE.LinearFilter;

const alphas = buildOuterEdgeAlphas();
const faceTriangleIndices = buildFaceTriangleIndices();

const faceMaterial = new THREE.ShaderMaterial({
  transparent: true,
  blending: THREE.NormalBlending,
  depthTest: false,
  depthWrite: false,
  side: THREE.DoubleSide,
  uniforms: {
    uMap: { value: drawingTexture },
    uOpacity: { value: FACE_OPACITY },
  },
  vertexShader: `
    attribute float aAlpha;
    varying vec2 vUv;
    varying float vAlpha;
    void main() {
      vUv = uv;
      vAlpha = aAlpha;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: `
    uniform sampler2D uMap;
    uniform float uOpacity;
    varying vec2 vUv;
    varying float vAlpha;
    void main() {
      vec4 tex = texture2D(uMap, vUv);
      float edgeAlpha = smoothstep(0.0, 0.22, vAlpha);
      gl_FragColor = vec4(tex.rgb, tex.a * edgeAlpha * uOpacity);
    }
  `,
});

const faceMeshes = [];
const faceFilterStates = [];

for (let f = 0; f < MAX_FACES; f++) {
  const geometry = new THREE.BufferGeometry();
  const positions = new Float32Array(VERTEX_COUNT * 3);
  const uvs = new Float32Array(VERTEX_COUNT * 2);

  geometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
  geometry.setAttribute("aAlpha", new THREE.BufferAttribute(alphas, 1));
  geometry.setIndex(faceTriangleIndices);

  const mesh = new THREE.Mesh(geometry, faceMaterial);
  mesh.visible = false;
  mesh.frustumCulled = false;
  scene.add(mesh);

  faceMeshes.push(mesh);
  faceFilterStates.push(createFaceOneEuroState());
}

let lastDrawW = 0;
let lastDrawH = 0;

function syncDrawingUVs() {
  const dispW = drawingCanvas.clientWidth;
  const dispH = drawingCanvas.clientHeight;
  if (!dispW || !dispH) return;
  if (dispW === lastDrawW && dispH === lastDrawH) return;

  lastDrawW = dispW;
  lastDrawH = dispH;
  textureDirty = true;

  const size = Math.min(dispW, dispH) * 0.9;
  const offsetX = (dispW - size) / 2;
  const offsetY = (dispH - size) / 2;

  for (let f = 0; f < MAX_FACES; f++) {
    const uvAttr = faceMeshes[f].geometry.getAttribute("uv");
    for (let i = 0; i < VERTEX_COUNT; i++) {
      const [u, v] = CANONICAL_FACE_UV[i];
      // Single horizontal flip (1 - u) so left side of template maps to left side of mirrored face
      const px = offsetX + (1 - u) * size;
      const py = offsetY + (1 - v) * size;
      uvAttr.setXY(i, px / dispW, 1 - py / dispH);
    }
    uvAttr.needsUpdate = true;
  }
}

let lastOverlayW = 0;
let lastOverlayH = 0;
let lastOverlayDpr = 0;
let hadVisibleFaces = false;

function syncRendererSize() {
  const dispW = webcamEl.clientWidth;
  const dispH = webcamEl.clientHeight;
  if (!dispW || !dispH) return null;

  const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
  if (dispW !== lastOverlayW || dispH !== lastOverlayH || dpr !== lastOverlayDpr) {
    lastOverlayW = dispW;
    lastOverlayH = dispH;
    lastOverlayDpr = dpr;
    renderer.setPixelRatio(dpr);
    renderer.setSize(dispW, dispH, false);

    camera.left = 0;
    camera.right = dispW;
    camera.top = 0;
    camera.bottom = dispH;
    camera.updateProjectionMatrix();
  }

  return { dispW, dispH };
}

function updateFaceMeshes(faceLandmarksList, dispW, dispH, dt) {
  const vidW = webcamEl.videoWidth;
  const vidH = webcamEl.videoHeight;
  if (!vidW || !vidH || !faceLandmarksList || faceLandmarksList.length === 0) {
    for (let f = 0; f < MAX_FACES; f++) {
      faceMeshes[f].visible = false;
      faceFilterStates[f].active = false;
    }
    return;
  }

  // Match CSS object-fit: cover + transform: scaleX(-1)
  const scale = Math.max(dispW / vidW, dispH / vidH);
  const renderedW = vidW * scale;
  const renderedH = vidH * scale;
  const offsetX = (dispW - renderedW) / 2;
  const offsetY = (dispH - renderedH) / 2;

  const dAlpha = smoothingAlpha(ONE_EURO_D_CUTOFF, dt);

  for (let f = 0; f < MAX_FACES; f++) {
    const landmarks = faceLandmarksList[f];
    const mesh = faceMeshes[f];
    const state = faceFilterStates[f];

    if (!landmarks || landmarks.length < VERTEX_COUNT) {
      mesh.visible = false;
      state.active = false;
      continue;
    }

    mesh.visible = true;
    const posAttr = mesh.geometry.getAttribute("position");

    const noseJump = state.active
      ? Math.hypot(landmarks[1].x - state.x[1], landmarks[1].y - state.y[1])
      : Infinity;
    const snap = !state.active || noseJump > 0.3;

    for (let i = 0; i < VERTEX_COUNT; i++) {
      const rawX = landmarks[i].x;
      const rawY = landmarks[i].y;

      let fx;
      let fy;

      if (snap) {
        fx = rawX;
        fy = rawY;
        state.dx[i] = 0;
        state.dy[i] = 0;
      } else {
        const vx = (rawX - state.x[i]) / dt;
        const vy = (rawY - state.y[i]) / dt;

        const edx = state.dx[i] + dAlpha * (vx - state.dx[i]);
        const edy = state.dy[i] + dAlpha * (vy - state.dy[i]);
        state.dx[i] = edx;
        state.dy[i] = edy;

        const speed = Math.hypot(edx, edy);
        const cutoff = ONE_EURO_MIN_CUTOFF + ONE_EURO_BETA * speed;
        const alpha = smoothingAlpha(cutoff, dt);

        fx = state.x[i] + alpha * (rawX - state.x[i]);
        fy = state.y[i] + alpha * (rawY - state.y[i]);
      }

      state.x[i] = fx;
      state.y[i] = fy;

      const px = offsetX + (1 - fx) * renderedW;
      const py = offsetY + fy * renderedH;
      posAttr.setXYZ(i, px, py, 0);
    }

    state.active = true;
    posAttr.needsUpdate = true;
  }
}

async function initFaceLandmarker() {
  try {
    const vision = await FilesetResolver.forVisionTasks(
      "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@0.10.14/wasm"
    );
    faceLandmarker = await FaceLandmarker.createFromOptions(vision, {
      baseOptions: {
        modelAssetPath:
          "https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task",
        delegate: "GPU",
      },
      runningMode: "VIDEO",
      numFaces: MAX_FACES,
    });
    trackerStatusEl.hidden = true;
  } catch (err) {
    trackerStatusEl.hidden = true;
    showError(`Could not load face tracker: ${err && err.message ? err.message : err}`);
  }
}

function processVideoFrame(now) {
  const size = syncRendererSize();
  syncDrawingUVs();

  if (textureDirty && drawingCanvas.width > 0 && drawingCanvas.height > 0) {
    drawingTexture.needsUpdate = true;
    textureDirty = false;
  }

  const dt = lastFrameNow > 0 ? Math.min(0.2, Math.max(1 / 120, (now - lastFrameNow) / 1000)) : 1 / 30;
  lastFrameNow = now;

  if (
    size &&
    faceLandmarker &&
    webcamEl.readyState >= 2 &&
    webcamEl.videoWidth > 0 &&
    webcamEl.currentTime !== lastVideoTime
  ) {
    lastVideoTime = webcamEl.currentTime;
    const result = faceLandmarker.detectForVideo(webcamEl, now);
    const hasFaces = Boolean(result.faceLandmarks && result.faceLandmarks.length > 0);
    updateFaceMeshes(result.faceLandmarks, size.dispW, size.dispH, dt);
    if (hasFaces || hadVisibleFaces) {
      renderer.render(scene, camera);
    }
    hadVisibleFaces = hasFaces;
  }
}

function scheduleNextVideoFrame() {
  if (!detectLoopRunning) return;

  if ("requestVideoFrameCallback" in HTMLVideoElement.prototype) {
    webcamEl.requestVideoFrameCallback((now) => {
      processVideoFrame(now);
      scheduleNextVideoFrame();
    });
  } else {
    requestAnimationFrame((now) => {
      processVideoFrame(now);
      scheduleNextVideoFrame();
    });
  }
}

// Mark texture dirty on live drawing interactions and re-render on next animation frame
// (after drawing.js has finished updating drawingCanvas)
let renderScheduled = false;

function markTextureDirty() {
  textureDirty = true;
  if (!renderScheduled && detectLoopRunning) {
    renderScheduled = true;
    requestAnimationFrame(() => {
      renderScheduled = false;
      if (textureDirty && drawingCanvas.width > 0 && drawingCanvas.height > 0) {
        drawingTexture.needsUpdate = true;
        textureDirty = false;
        renderer.render(scene, camera);
      }
    });
  }
}

drawingCanvas.addEventListener("pointerdown", markTextureDirty);
drawingCanvas.addEventListener("pointermove", (e) => {
  if (e.buttons > 0 || e.pointerType === "touch") markTextureDirty();
});
drawingCanvas.addEventListener("pointerup", markTextureDirty);
undoBtn.addEventListener("click", markTextureDirty);
clearBtn.addEventListener("click", markTextureDirty);

async function tryMobileLandscapeFullscreen() {
  if (!window.matchMedia("(pointer: coarse)").matches) return;
  try {
    if (document.documentElement.requestFullscreen && !document.fullscreenElement) {
      await document.documentElement.requestFullscreen();
    }
  } catch (_) {
    // Ignore unsupported or denied fullscreen
  }
  try {
    if (screen.orientation && screen.orientation.lock) {
      await screen.orientation.lock("landscape");
    }
  } catch (_) {
    // Ignore unsupported or denied orientation lock
  }
}

async function startCamera() {
  clearError();

  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    showError("Camera access is not supported in this browser or requires HTTPS / localhost.");
    return;
  }

  tryMobileLandscapeFullscreen();
  startCameraBtn.disabled = true;

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: "user" },
      audio: false,
    });
    webcamEl.srcObject = stream;
    await webcamEl.play();

    if (!detectLoopRunning) {
      detectLoopRunning = true;
      scheduleNextVideoFrame();
    }
  } catch (err) {
    startCameraBtn.disabled = false;
    showError(getCameraErrorMessage(err));
  }
}

startCameraBtn.addEventListener("click", startCamera);
window.addEventListener("orientationchange", () => {
  setTimeout(() => {
    syncRendererSize();
    syncDrawingUVs();
    if (detectLoopRunning) {
      renderer.render(scene, camera);
    }
  }, 120);
});
initFaceLandmarker();
