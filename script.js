/**
 * EmoSense AI — script.js
 * Real-time facial expression detection using face-api.js
 *
 * Flow:
 *   1. Inject loading overlay into DOM
 *   2. Load face-api models from ./models
 *   3. Start webcam stream
 *   4. Run detection loop every 300ms
 *   5. Update all UI elements on each tick
 */

'use strict';

/* ================================================================
   CONSTANTS & CONFIG
   ================================================================ */

/** Path to face-api model weights */
const MODEL_URL = './models';

/** Detection loop interval in ms */
const DETECTION_INTERVAL_MS = 300;

/** Maximum history chips shown */
const MAX_HISTORY = 5;

/** Minimum confidence (0–1) to register an emotion */
const MIN_CONFIDENCE = 0.05;

/**
 * Emotion metadata: emoji, CSS color variable, hex colour.
 * Keys must match the property names returned by face-api.js.
 */
const EMOTION_META = {
  happy:     { emoji: '😄', color: '#FFD700', label: 'Happy'     },
  sad:       { emoji: '😢', color: '#4A90D9', label: 'Sad'       },
  angry:     { emoji: '😠', color: '#FF4757', label: 'Angry'     },
  disgusted: { emoji: '🤢', color: '#2ECC71', label: 'Disgusted' },
  fearful:   { emoji: '😨', color: '#9B59B6', label: 'Fearful'   },
  neutral:   { emoji: '😐', color: '#95A5A6', label: 'Neutral'   },
  surprised: { emoji: '😲', color: '#FF6B35', label: 'Surprised' },
};

/** Canonical emotion order for the bar chart (top → bottom) */
const EMOTION_ORDER = ['happy', 'neutral', 'surprised', 'sad', 'fearful', 'angry', 'disgusted'];

/* ================================================================
   DOM REFERENCES  (resolved after DOMContentLoaded)
   ================================================================ */
let video, overlayCanvas, ctx;
let cameraCard, videoWrapper;
let emotionEmoji, emotionName, emotionConfidence;
let statusBar, statusDot, statusText;
let barChart, historyStrip;

/* ================================================================
   STATE
   ================================================================ */
let detectionLoop = null;                 // setInterval handle
let lastDominantEmotion = '';             // track changes for history
let emotionHistory      = [];             // array of { emotion, timestamp }
let currentEmotionColor = '#7c3aed';      // current glow colour

/* ================================================================
   LOADING OVERLAY
   Injected via JS so index.html stays clean.
   ================================================================ */
function injectLoadingOverlay() {
  const overlay = document.createElement('div');
  overlay.id = 'loadingOverlay';
  overlay.innerHTML = `
    <div class="loader-spinner"></div>
    <span class="loader-emoji">🧠</span>
    <p class="loader-title">Loading AI Models…</p>
    <p class="loader-sub">Hang tight — this only takes a moment.</p>
  `;
  document.body.appendChild(overlay);
  return overlay;
}

function dismissLoadingOverlay(overlay) {
  overlay.classList.add('hidden');
  // Remove from DOM after fade-out
  setTimeout(() => overlay.remove(), 700);
}

/* ================================================================
   STATUS BAR HELPERS
   ================================================================ */
const STATUS = {
  LOADING:   { key: 'loading',   text: 'Loading models…'  },
  SCANNING:  { key: 'loading',   text: 'Scanning…'        },
  DETECTED:  { key: 'detected',  text: 'Face Detected'    },
  NO_FACE:   { key: 'no-face',   text: 'No Face Found'    },
  ERROR:     { key: 'error',     text: 'Error — see console' },
  CAM_WAIT:  { key: 'loading',   text: 'Waiting for camera…' },
};

function setStatus(s) {
  statusBar.dataset.status = s.key;
  statusText.textContent   = s.text;
}

/* ================================================================
   EMOTION GLOW — updates CSS custom property on .camera-card
   ================================================================ */
function applyEmotionColor(colorHex) {
  if (colorHex === currentEmotionColor) return;
  currentEmotionColor = colorHex;
  cameraCard.style.setProperty('--emotion-color', colorHex);
  // Update corner frame colours via the same variable (CSS handles it)
}

/* ================================================================
   BUILD BAR CHART DOM
   Called once on init; afterwards we only update fill widths.
   ================================================================ */
function buildBarChart() {
  barChart.innerHTML = '';

  EMOTION_ORDER.forEach(emotion => {
    const meta = EMOTION_META[emotion];

    const row = document.createElement('div');
    row.className = 'bar-row';
    row.dataset.emotion = emotion;

    row.innerHTML = `
      <div class="bar-label">
        <span class="bar-label-emoji">${meta.emoji}</span>
        ${meta.label}
      </div>
      <div class="bar-track">
        <div
          class="bar-fill"
          id="bar-fill-${emotion}"
          style="background: ${meta.color};"
        ></div>
      </div>
      <div class="bar-value" id="bar-val-${emotion}">0%</div>
    `;

    barChart.appendChild(row);
  });
}

/* ================================================================
   UPDATE BAR CHART
   ================================================================ */
function updateBarChart(expressions) {
  EMOTION_ORDER.forEach(emotion => {
    const score = expressions[emotion] ?? 0;
    const pct   = Math.round(score * 100);

    const fill  = document.getElementById(`bar-fill-${emotion}`);
    const val   = document.getElementById(`bar-val-${emotion}`);

    if (fill) fill.style.width = `${pct}%`;
    if (val)  val.textContent  = `${pct}%`;
  });
}

/* ================================================================
   UPDATE DOMINANT EMOTION DISPLAY
   ================================================================ */
function updateDominantEmotion(emotion, score) {
  const meta = EMOTION_META[emotion];
  const pct  = Math.round(score * 100);

  emotionEmoji.textContent      = meta.emoji;
  emotionName.textContent       = meta.label;
  emotionConfidence.textContent = `${pct}% confidence`;
  emotionConfidence.style.color = meta.color;

  // Glow colour
  applyEmotionColor(meta.color);

  // Emit a tiny scale-pop on emoji when emotion changes
  if (emotion !== lastDominantEmotion) {
    emotionEmoji.style.transform = 'scale(1.4)';
    setTimeout(() => { emotionEmoji.style.transform = 'scale(1)'; }, 250);
    addHistoryChip(emotion);
    lastDominantEmotion = emotion;
  }
}

/* ================================================================
   EMOTION HISTORY STRIP
   ================================================================ */
function addHistoryChip(emotion) {
  const meta = EMOTION_META[emotion];
  const now  = new Date();
  const time = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });

  // Record in state array
  emotionHistory.unshift({ emotion, time });
  if (emotionHistory.length > MAX_HISTORY) emotionHistory.pop();

  // Rebuild strip DOM
  historyStrip.innerHTML = '';

  emotionHistory.forEach(entry => {
    const chip = document.createElement('div');
    chip.className = 'history-chip';
    chip.style.borderColor = EMOTION_META[entry.emotion].color + '55';
    chip.innerHTML = `
      <span class="chip-emoji">${EMOTION_META[entry.emotion].emoji}</span>
      <span class="chip-name">${EMOTION_META[entry.emotion].label}</span>
      <span class="chip-time">${entry.time}</span>
    `;
    historyStrip.appendChild(chip);
  });
}

/* ================================================================
   RESET TO IDLE STATE (no face / between frames)
   ================================================================ */
function resetToIdle() {
  emotionEmoji.textContent      = '🤖';
  emotionName.textContent       = 'No Face';
  emotionConfidence.textContent = '— %';
  emotionConfidence.style.color = '';

  // Zero out all bars
  EMOTION_ORDER.forEach(emotion => {
    const fill = document.getElementById(`bar-fill-${emotion}`);
    const val  = document.getElementById(`bar-val-${emotion}`);
    if (fill) fill.style.width = '0%';
    if (val)  val.textContent  = '0%';
  });

  // Reset glow to purple default
  applyEmotionColor('#7c3aed');
  setStatus(STATUS.NO_FACE);
}

/* ================================================================
   SYNC CANVAS SIZE TO VIDEO
   face-api needs canvas dimensions to match the video element.
   ================================================================ */
function syncCanvasSize() {
  const { videoWidth, videoHeight } = video;
  if (!videoWidth || !videoHeight) return;

  overlayCanvas.width  = videoWidth;
  overlayCanvas.height = videoHeight;

  // Match the rendered CSS size as well
  overlayCanvas.style.width  = video.offsetWidth  + 'px';
  overlayCanvas.style.height = video.offsetHeight + 'px';
}

/* ================================================================
   DRAW FACE-DETECTION BOX
   ================================================================ */
function drawDetectionBox(detection, emotionColor) {
  const dims = faceapi.matchDimensions(overlayCanvas, video, true);
  const resized = faceapi.resizeResults(detection, dims);

  ctx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);

  const box = resized.detection.box;

  // Outer glow
  ctx.save();
  ctx.shadowColor  = emotionColor;
  ctx.shadowBlur   = 18;
  ctx.strokeStyle  = emotionColor;
  ctx.lineWidth    = 2.5;
  ctx.strokeRect(box.x, box.y, box.width, box.height);
  ctx.restore();

  // Inner accent lines at corners
  const cs = 18; // corner size
  ctx.save();
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth   = 2;
  ctx.lineCap     = 'round';

  const corners = [
    // [startX, startY, endX1, endY1 (H), endX2, endY2 (V)]
    [box.x,              box.y,               box.x + cs,       box.y,         box.x,             box.y + cs      ],
    [box.x + box.width,  box.y,               box.x+box.width-cs, box.y,       box.x+box.width,   box.y + cs      ],
    [box.x,              box.y + box.height,  box.x + cs,       box.y+box.height, box.x,           box.y+box.height-cs],
    [box.x + box.width,  box.y + box.height,  box.x+box.width-cs, box.y+box.height, box.x+box.width, box.y+box.height-cs],
  ];

  corners.forEach(([ox, oy, hx, hy, vx, vy]) => {
    ctx.beginPath();
    ctx.moveTo(hx, hy); ctx.lineTo(ox, oy); ctx.lineTo(vx, vy);
    ctx.stroke();
  });

  ctx.restore();
}

/* ================================================================
   SINGLE DETECTION TICK
   ================================================================ */
async function detectEmotions() {
  if (video.paused || video.ended || !video.videoWidth) return;

  try {
    const detections = await faceapi
      .detectAllFaces(video, new faceapi.TinyFaceDetectorOptions({ inputSize: 224, scoreThreshold: 0.4 }))
      .withFaceExpressions();

    // Clear canvas regardless
    ctx.clearRect(0, 0, overlayCanvas.width, overlayCanvas.height);

    if (!detections || detections.length === 0) {
      resetToIdle();
      return;
    }

    setStatus(STATUS.DETECTED);

    // Use first (most prominent) face
    const detection   = detections[0];
    const expressions = detection.expressions; // { happy: 0.9, sad: 0.01, … }

    // Find dominant emotion
    let dominantEmotion = 'neutral';
    let dominantScore   = 0;
    for (const [emotion, score] of Object.entries(expressions)) {
      if (score > dominantScore) {
        dominantScore   = score;
        dominantEmotion = emotion;
      }
    }

    // Update UI
    updateDominantEmotion(dominantEmotion, dominantScore);
    updateBarChart(expressions);
    drawDetectionBox(detection, EMOTION_META[dominantEmotion].color);

  } catch (err) {
    // Silently skip one bad frame — don't crash the loop
    console.warn('[EmoSense] Detection tick error:', err);
  }
}

/* ================================================================
   START DETECTION LOOP
   ================================================================ */
function startDetectionLoop() {
  if (detectionLoop) clearInterval(detectionLoop);
  setStatus(STATUS.SCANNING);
  syncCanvasSize();
  detectionLoop = setInterval(detectEmotions, DETECTION_INTERVAL_MS);
}

/* ================================================================
   START WEBCAM
   ================================================================ */
async function startWebcam() {
  setStatus(STATUS.CAM_WAIT);

  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } },
      audio: false,
    });

    video.srcObject = stream;

    await new Promise((resolve, reject) => {
      video.onloadedmetadata = resolve;
      video.onerror          = reject;
    });

    await video.play();
    syncCanvasSize();

    // Re-sync on resize
    window.addEventListener('resize', syncCanvasSize);

    startDetectionLoop();

  } catch (err) {
    console.error('[EmoSense] Webcam error:', err);
    setStatus(STATUS.ERROR);
    statusText.textContent =
      err.name === 'NotAllowedError'
        ? 'Camera permission denied — please allow access.'
        : `Camera error: ${err.message}`;
  }
}

/* ================================================================
   LOAD MODELS
   ================================================================ */
async function loadModels() {
  try {
    await Promise.all([
      faceapi.nets.tinyFaceDetector.loadFromUri(MODEL_URL),
      faceapi.nets.faceExpressionNet.loadFromUri(MODEL_URL),
    ]);
  } catch (err) {
    console.error('[EmoSense] Model loading failed:', err);
    setStatus(STATUS.ERROR);
    statusText.textContent = 'Failed to load AI models. Check the ./models folder.';
    throw err; // halt init
  }
}

/* ================================================================
   BOOTSTRAP
   ================================================================ */
async function init() {
  // Resolve DOM references
  video             = document.getElementById('video');
  overlayCanvas     = document.getElementById('overlayCanvas');
  ctx               = overlayCanvas.getContext('2d');
  cameraCard        = document.getElementById('cameraCard');
  videoWrapper      = document.getElementById('videoWrapper');
  emotionEmoji      = document.getElementById('emotionEmoji');
  emotionName       = document.getElementById('emotionName');
  emotionConfidence = document.getElementById('emotionConfidence');
  statusBar         = document.getElementById('statusBar');
  statusDot         = document.getElementById('statusDot');
  statusText        = document.getElementById('statusText');
  barChart          = document.getElementById('barChart');
  historyStrip      = document.getElementById('historyStrip');

  // Show loading overlay
  const overlay = injectLoadingOverlay();

  // Build static chart DOM
  buildBarChart();

  // Load AI models
  setStatus(STATUS.LOADING);
  await loadModels();

  // Dismiss overlay & start camera
  dismissLoadingOverlay(overlay);
  await startWebcam();
}

/* ================================================================
   ENTRY POINT
   ================================================================ */
if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', init);
} else {
  init();
}