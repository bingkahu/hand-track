/* ============================================================
   GESTURE TODO — script.js
   p5.js (global mode) + ml5.js Handpose
   ------------------------------------------------------------
   Architecture overview
   ─────────────────────
   setup()   → init canvas, webcam, ml5 handpose, HTML bindings
   draw()    → main loop:
               1. drawBackground()       webcam feed (mirrored)
               2. processHandTracking()  update cursorX/Y + pinch
               3. handleGestures()       pinch-start / drag / drop
               4. animatePositions()     lerp cards toward targets
               5. renderDropIndicator()  glowing insert-line while dragging
               6. renderCards()          draw all todo cards
               7. renderCursor()         hand cursor overlay
               8. renderHUD()            progress bar + counter

   Coordinate system
   ─────────────────
   Webcam → displayed mirrored (translate+scale trick).
   ml5 landmarks are in raw video space → we mirror X manually
   so the cursor aligns with the reflected hand on screen.
   ============================================================ */

// ─────────────────────────────────────────────────────────────
//  Layout constants
// ─────────────────────────────────────────────────────────────
const SIDEBAR_W  = 300;    // matches CSS --sidebar-w
const CARD_W     = 380;    // card width (px)
const CARD_H     = 72;     // card height (px)
const CARD_RADIUS = 12;    // corner radius
const CARD_GAP   = 13;     // vertical gap between cards
const LIST_TOP   = 96;     // Y position of first card
const CB_W       = 58;     // checkbox zone width (left of card)
const DEL_W      = 48;     // delete zone width (right of card)

// ─────────────────────────────────────────────────────────────
//  Interaction constants
// ─────────────────────────────────────────────────────────────
const PINCH_PX    = 50;    // max canvas-space dist for pinch detection
const LERP_CURSOR = 0.20;  // cursor smoothing — lower = smoother but laggier
const LERP_CARD   = 0.16;  // card animation smoothing

// ─────────────────────────────────────────────────────────────
//  Runtime state
// ─────────────────────────────────────────────────────────────
let vid;               // p5 video capture element
let handModel;         // ml5 handpose model
let handResults = [];  // latest prediction array from ml5

// Smoothed index-finger-tip position (canvas coords)
let curX = 0;
let curY = 0;

// Pinch state
let pinching  = false;   // is the user pinching this frame?
let prevPinch = false;   // pinch state last frame (edge detection)

// Drag state
let dragId   = null;  // id of the grabbed todo card (null if none)
let dragOffX = 0;     // cursor-to-card-topLeft offset when grab started
let dragOffY = 0;

// TODO list
let todos  = [];   // array of todo objects (see addTask for shape)
let nextId = 0;    // auto-increment id counter

// Misc
let modelReady = false;

// ─────────────────────────────────────────────────────────────
//  p5 setup
// ─────────────────────────────────────────────────────────────
function setup() {
  const cnv = createCanvas(windowWidth, windowHeight);
  cnv.parent('canvas-wrap');

  // Create webcam capture (hidden HTML element; drawn manually onto canvas)
  vid = createCapture(VIDEO);
  vid.size(640, 480);
  vid.hide();

  // ── ml5 Handpose ──────────────────────────────────────────
  // flipHorizontal: false → we receive raw video-space coords
  // and mirror them ourselves to match the mirrored video draw.
  handModel = ml5.handpose(vid, { flipHorizontal: false }, onModelReady);

  // 'predict' fires each time the model has a new result
  handModel.on('predict', (results) => {
    handResults = results;
  });

  // ── HTML bindings ─────────────────────────────────────────
  const inputEl = document.getElementById('task-input');
  const addBtn  = document.getElementById('add-btn');

  addBtn.addEventListener('click', () => addFromInput());
  inputEl.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') addFromInput();
  });

  // ── Seed tasks ────────────────────────────────────────────
  addTask('Buy groceries 🛒');
  addTask('Review the design brief 📋');
  addTask('Call dentist appointment 🦷');
  addTask('Read for 30 minutes 📖');
  addTask('Evening run 🏃');

  // Font preference (system-ui as fallback, Exo 2 loaded via CSS)
  textFont('DM Sans, system-ui, sans-serif');
}

// ml5 callback: model finished loading
function onModelReady() {
  modelReady = true;
  setStatus('ready', '✅  Ready — show your hand!');
}

function windowResized() {
  resizeCanvas(windowWidth, windowHeight);
}

// ─────────────────────────────────────────────────────────────
//  Main draw loop
// ─────────────────────────────────────────────────────────────
function draw() {
  drawBackground();
  processHandTracking();
  handleGestures();
  animatePositions();
  renderDropIndicator();
  renderCards();
  renderCursor();
  renderHUD();
  updateSidebarCount();
}

// ─────────────────────────────────────────────────────────────
//  1. Background — mirrored webcam + dark scrim
// ─────────────────────────────────────────────────────────────
function drawBackground() {
  const aw = areaW(); // canvas width left of sidebar

  if (vid && vid.width > 0) {
    /*
      To mirror the video we:
        1. Translate origin to the right edge of the available area.
        2. Scale X by -1 (flip horizontally around that origin).
        3. Draw the video at (0, 0) with width = aw.
      This maps screen-left ↔ video-right, producing a selfie mirror effect.
    */
    push();
    translate(aw, 0);
    scale(-1, 1);
    tint(255, 175);       // slight transparency for depth
    image(vid, 0, 0, aw, height);
    noTint();
    pop();
  } else {
    // Fallback dark grid when no webcam
    background(5, 8, 16);
    drawFallbackGrid();
  }

  // Dark translucent scrim — improves card legibility
  noStroke();
  fill(5, 8, 16, 152);
  rect(0, 0, aw, height);
}

// Dot-grid fallback pattern (visible before webcam loads)
function drawFallbackGrid() {
  const aw = areaW();
  noStroke();
  for (let x = 18; x < aw; x += 30) {
    for (let y = 18; y < height; y += 30) {
      // Subtle vignette: dots fade toward edges
      const dx = (x - aw * 0.5) / (aw * 0.5);
      const dy = (y - height * 0.5) / (height * 0.5);
      const fade = 1 - (dx * dx + dy * dy) * 0.7;
      fill(255, 255, 255, max(0, fade * 14));
      circle(x, y, 1.5);
    }
  }
}

// ─────────────────────────────────────────────────────────────
//  2. Hand tracking — map landmarks → canvas coords + pinch
// ─────────────────────────────────────────────────────────────
function processHandTracking() {
  // No hand detected this frame → gracefully clear pinch state
  if (handResults.length === 0) {
    prevPinch = pinching;
    pinching  = false;
    return;
  }

  /*
    ml5 Handpose returns 21 landmarks as [x, y, z] arrays.
    Landmark indices:
      0  = wrist
      4  = thumb tip
      8  = index finger tip  ← cursor position
      12 = middle finger tip
      16 = ring finger tip
      20 = pinky tip
  */
  const lm = handResults[0].landmarks;
  const vw = vid.width  || 640;
  const vh = vid.height || 480;
  const aw = areaW();

  /*
    Mirror X coords: video x=0 is user's right (camera right),
    but we display the video mirrored, so screen-left should feel
    like the user's left. The transform:
      screenX = aw - (rawX / vw) * aw
    ensures a raw x=0 maps to screen x=aw (right side) and
    raw x=vw maps to screen x=0 (left side), matching the display.
  */
  const thumbX  = aw - (lm[4][0] / vw) * aw;
  const thumbY  = (lm[4][1] / vh) * height;
  const indexX  = aw - (lm[8][0] / vw) * aw;
  const indexY  = (lm[8][1] / vh) * height;

  // Smooth cursor toward index finger tip (exponential lerp)
  curX += (indexX - curX) * LERP_CURSOR;
  curY += (indexY - curY) * LERP_CURSOR;

  // ── Pinch detection ───────────────────────────────────────
  // Pinch = thumb tip very close to index finger tip in canvas space.
  // PINCH_PX threshold is in actual canvas pixels.
  prevPinch = pinching;
  pinching  = dist(thumbX, thumbY, indexX, indexY) < PINCH_PX;

  // Update sidebar status indicator
  if (pinching) {
    setStatus('pinching', '🤏  Pinching!');
  } else {
    setStatus('tracking', '✋  Hand detected');
  }
}

// ─────────────────────────────────────────────────────────────
//  3. Gesture logic — pinch start / drag / drop
// ─────────────────────────────────────────────────────────────
function handleGestures() {
  const hx = curX;
  const hy = curY;

  // ── PINCH START (leading edge) ──────────────────────────
  if (pinching && !prevPinch) {
    // Iterate in reverse so visually topmost (last drawn) card
    // gets hit-tested first, giving it interaction priority.
    for (let i = todos.length - 1; i >= 0; i--) {
      const t  = todos[i];
      const cx = cardLeft();

      // ① Checkbox zone (left CB_W pixels of card)
      if (hit(hx, hy, cx, t.y, CB_W, CARD_H)) {
        t.done = !t.done;   // toggle completion
        return;
      }

      // ② Delete zone (right DEL_W pixels of card)
      if (hit(hx, hy, cx + CARD_W - DEL_W, t.y, DEL_W, CARD_H)) {
        deleteTodo(t.id);
        return;
      }

      // ③ Body zone (middle strip) → start dragging
      if (hit(hx, hy, cx + CB_W, t.y, CARD_W - CB_W - DEL_W, CARD_H)) {
        dragId   = t.id;
        dragOffX = hx - t.x;   // preserve pointer offset within card
        dragOffY = hy - t.y;
        return;
      }
    }
  }

  // ── DRAG IN PROGRESS ────────────────────────────────────
  // Update dragged card position every frame while pinching
  if (pinching && dragId !== null) {
    const t = findTodo(dragId);
    if (t) {
      t.x = hx - dragOffX;
      t.y = hy - dragOffY;
    }
  }

  // ── PINCH RELEASE (trailing edge) → DROP ────────────────
  if (!pinching && prevPinch && dragId !== null) {
    const t = findTodo(dragId);
    if (t) {
      // Calculate where this card slots in based on its Y center
      const insertAt = calcInsertIdx(t.y + CARD_H / 2);
      const fromIdx  = todos.findIndex(x => x.id === dragId);

      // Remove from old position, splice into new position
      const [removed] = todos.splice(fromIdx, 1);
      todos.splice(insertAt, 0, removed);
    }

    dragId = null;
    recalcTargets();   // assign correct targetY to all cards
  }
}

/*
  Given the Y center of the dragged card, return the index
  (within the OTHER todos) at which it should be inserted.
  We compare against the midpoints of where the other cards
  WOULD be in a clean list (ignoring their current animation).
*/
function calcInsertIdx(centerY) {
  const others = todos.filter(t => t.id !== dragId);
  for (let i = 0; i < others.length; i++) {
    const slotMid = LIST_TOP + i * (CARD_H + CARD_GAP) + CARD_H / 2;
    if (centerY < slotMid) return i;
  }
  return others.length; // default: append at end
}

// ─────────────────────────────────────────────────────────────
//  4. Smooth card position animation
// ─────────────────────────────────────────────────────────────
function animatePositions() {
  const cx = cardLeft();

  if (dragId !== null) {
    /*
      While dragging, the non-dragged cards animate in real time
      to show where the dragged card will be inserted (live preview).
      We compute a temporary visual rank for each non-dragged card,
      bumping cards at or after the insert point down by one slot.
    */
    const dragged = findTodo(dragId);
    if (!dragged) return;

    const insert = calcInsertIdx(dragged.y + CARD_H / 2);
    const others = todos.filter(t => t.id !== dragId);

    others.forEach((t, rankAmongOthers) => {
      const visualSlot = rankAmongOthers >= insert
        ? rankAmongOthers + 1
        : rankAmongOthers;

      t.targetY = LIST_TOP + visualSlot * (CARD_H + CARD_GAP);
      t.x += (cx - t.x) * LERP_CARD;
      t.y += (t.targetY - t.y) * LERP_CARD;
    });

  } else {
    // No drag: smoothly animate every card toward its target position
    todos.forEach(t => {
      t.x += (cx - t.x) * LERP_CARD;
      t.y += (t.targetY - t.y) * LERP_CARD;
    });
  }
}

// ─────────────────────────────────────────────────────────────
//  5. Drop indicator — glowing insert-position line
// ─────────────────────────────────────────────────────────────
function renderDropIndicator() {
  if (dragId === null) return;

  const dragged = findTodo(dragId);
  if (!dragged) return;

  const insert = calcInsertIdx(dragged.y + CARD_H / 2);
  const lineY  = LIST_TOP + insert * (CARD_H + CARD_GAP) - 6;
  const cx     = cardLeft();

  push();
  drawingContext.shadowColor = 'rgba(74, 158, 255, 0.8)';
  drawingContext.shadowBlur  = 12;
  stroke(74, 158, 255, 210);
  strokeWeight(2.5);
  line(cx, lineY, cx + CARD_W, lineY);
  // Endpoint dots
  noStroke();
  fill(74, 158, 255, 210);
  circle(cx,           lineY, 8);
  circle(cx + CARD_W,  lineY, 8);
  drawingContext.shadowBlur = 0;
  pop();
}

// ─────────────────────────────────────────────────────────────
//  6. Render cards (non-dragged first, then dragged on top)
// ─────────────────────────────────────────────────────────────
function renderCards() {
  const nonDragged = todos.filter(t => t.id !== dragId);
  const dragged    = findTodo(dragId);

  nonDragged.forEach(t => drawCard(t, false));
  if (dragged) drawCard(dragged, true);
}

function drawCard(t, isDragging) {
  const hx = curX;
  const hy = curY;
  const cx = cardLeft();

  // ── Hover detection per zone ──
  const hoverCB   = hit(hx, hy, cx,                       t.y, CB_W,  CARD_H);
  const hoverDel  = hit(hx, hy, cx + CARD_W - DEL_W,      t.y, DEL_W, CARD_H);
  const hoverBody = hit(hx, hy, cx + CB_W,                t.y, CARD_W - CB_W - DEL_W, CARD_H);
  const hoverAny  = hoverCB || hoverDel || hoverBody;

  push();

  // ── Drop shadow (via native canvas API for glow effects) ──
  if (isDragging) {
    drawingContext.shadowColor   = 'rgba(74, 158, 255, 0.8)';
    drawingContext.shadowBlur    = 42;
    drawingContext.shadowOffsetY = 14;
  } else if (hoverAny) {
    drawingContext.shadowColor   = 'rgba(255, 255, 255, 0.08)';
    drawingContext.shadowBlur    = 20;
    drawingContext.shadowOffsetY = 5;
  } else {
    drawingContext.shadowColor   = 'rgba(0, 0, 0, 0.55)';
    drawingContext.shadowBlur    = 16;
    drawingContext.shadowOffsetY = 6;
  }

  // ── Card background ──
  let r = 14, g = 20, b = 42;
  if (t.done)     { r =  10; g = 38; b = 26; }  // dark teal for done
  if (isDragging) { r =  12; g = 30; b = 72; }  // elevated blue when grabbed

  fill(r, g, b, isDragging ? 248 : 218);

  if (isDragging) {
    stroke(74, 158, 255, 240); strokeWeight(1.5);
  } else if (hoverAny) {
    stroke(255, 255, 255, 50); strokeWeight(1);
  } else {
    stroke(255, 255, 255, 16); strokeWeight(1);
  }

  rect(t.x, t.y, CARD_W, CARD_H, CARD_RADIUS);

  // Clear shadow so inner elements don't inherit glow
  drawingContext.shadowBlur    = 0;
  drawingContext.shadowOffsetY = 0;

  // ── Left accent strip ──
  noStroke();
  if (t.done) fill(0, 229, 160, 200);
  else        fill(74, 158, 255, 180);
  rect(t.x, t.y + 11, 3, CARD_H - 22, 2);

  // ── Zone divider lines ──
  stroke(255, 255, 255, 14); strokeWeight(1);
  line(t.x + CB_W,            t.y + 12, t.x + CB_W,            t.y + CARD_H - 12);
  line(t.x + CARD_W - DEL_W, t.y + 12, t.x + CARD_W - DEL_W, t.y + CARD_H - 12);

  // ── Checkbox ──────────────────────────────────────────────
  const cbX  = t.x + 14;
  const cbY  = t.y + (CARD_H - 22) / 2;
  const cbSz = 22;

  if (hoverCB) {
    fill(0, 229, 160, 210);  stroke(0, 229, 160, 255);
  } else if (t.done) {
    fill(0, 180, 120, 190);  stroke(0, 229, 160, 200);
  } else {
    fill(255, 255, 255, 12); stroke(255, 255, 255, 80);
  }
  strokeWeight(1.5);
  rect(cbX, cbY, cbSz, cbSz, 5);

  // Draw checkmark when done
  if (t.done) {
    stroke(255, 255, 255, 235);
    strokeWeight(2.2);
    noFill();
    // Two-segment ✓ shape
    line(cbX + 4,           cbY + cbSz * 0.52,
         cbX + cbSz * 0.44, cbY + cbSz - 5);
    line(cbX + cbSz * 0.44, cbY + cbSz - 5,
         cbX + cbSz - 3,    cbY + 5);
  }

  // ── Task text ─────────────────────────────────────────────
  const txtX   = t.x + CB_W + 10;
  const txtMaxW = CARD_W - CB_W - DEL_W - 16;

  noStroke();
  textSize(14.5);

  // Truncate text with ellipsis if it overflows the card body
  let display = t.text;
  if (textWidth(display) > txtMaxW) {
    while (display.length > 0 && textWidth(display + '…') > txtMaxW) {
      display = display.slice(0, -1);
    }
    display += '…';
  }

  textStyle(t.done ? ITALIC : NORMAL);
  fill(255, 255, 255, t.done ? 105 : 218);
  textAlign(LEFT, CENTER);
  text(display, txtX, t.y + CARD_H / 2);
  textStyle(NORMAL); // always reset

  // Strikethrough line for done tasks
  if (t.done) {
    const tw = textWidth(display);
    stroke(255, 255, 255, 60); strokeWeight(1.3);
    line(txtX, t.y + CARD_H / 2, txtX + tw, t.y + CARD_H / 2);
  }

  // ── Drag handle indicator (shown on body hover) ───────────
  if (!isDragging && hoverBody) {
    noStroke();
    fill(255, 255, 255, 80);
    const dcx = t.x + (CB_W + CARD_W - DEL_W) / 2;
    const dcy = t.y + CARD_H / 2;
    // 2×3 dot grid
    for (let row = -1; row <= 1; row++) {
      for (let col = -1; col <= 1; col += 2) {
        circle(dcx + col * 5.5, dcy + row * 5.5, 2.5);
      }
    }
  }

  // ── Delete button ─────────────────────────────────────────
  const delCX = t.x + CARD_W - DEL_W / 2;
  const delCY = t.y + CARD_H / 2;

  if (hoverDel) {
    drawingContext.shadowColor = 'rgba(255, 68, 102, 0.5)';
    drawingContext.shadowBlur  = 12;
    fill(220, 45, 80, 220);
    stroke(255, 100, 130, 230);
  } else {
    fill(255, 255, 255, 10);
    stroke(255, 255, 255, 50);
  }
  strokeWeight(1);
  circle(delCX, delCY, 26);
  drawingContext.shadowBlur = 0;

  // X mark inside the circle
  const xs = 5.5;
  stroke(hoverDel ? color(255, 200, 210, 255) : color(255, 255, 255, 120));
  strokeWeight(2);
  noFill();
  line(delCX - xs, delCY - xs, delCX + xs, delCY + xs);
  line(delCX + xs, delCY - xs, delCX - xs, delCY + xs);

  pop();
}

// ─────────────────────────────────────────────────────────────
//  7. Hand cursor overlay
// ─────────────────────────────────────────────────────────────
function renderCursor() {
  if (handResults.length === 0) {
    // Hint text at the bottom of the canvas area
    push();
    noStroke();
    fill(255, 255, 255, 35);
    textSize(13);
    textAlign(CENTER, BOTTOM);
    text('📷  Hold your hand in front of the webcam', areaW() / 2, height - 18);
    pop();
    return;
  }

  const x = curX;
  const y = curY;

  push();

  if (pinching) {
    // ── Pinch state: contracted glowing ring + fat dot ──────
    // Ambient pulse
    const pulse = (sin(frameCount * 0.18) * 0.5 + 0.5);
    noFill();
    stroke(74, 158, 255, 35 + pulse * 55);
    strokeWeight(1.5);
    circle(x, y, 26 + pulse * 14);

    // Main ring
    drawingContext.shadowColor = 'rgba(74, 158, 255, 0.9)';
    drawingContext.shadowBlur  = 16;
    stroke(74, 200, 255, 255);
    strokeWeight(2.5);
    noFill();
    circle(x, y, 22);

    // Center fill
    drawingContext.shadowBlur = 0;
    noStroke();
    fill(74, 200, 255, 240);
    circle(x, y, 11);

    // Expanding ripple
    const rp = (frameCount % 22) / 22;  // 0→1 every 22 frames
    noFill();
    stroke(74, 200, 255, 180 * (1 - rp));
    strokeWeight(1.5);
    circle(x, y, 22 + rp * 52);

  } else {
    // ── Idle state: open ring + small dot ───────────────────
    drawingContext.shadowColor = 'rgba(255, 255, 255, 0.3)';
    drawingContext.shadowBlur  = 8;
    noFill();
    stroke(255, 255, 255, 160);
    strokeWeight(1.8);
    circle(x, y, 34);

    drawingContext.shadowBlur = 0;
    noStroke();
    fill(255, 255, 255, 200);
    circle(x, y, 7);
  }

  pop();
}

// ─────────────────────────────────────────────────────────────
//  8. HUD — progress bar + task counter
// ─────────────────────────────────────────────────────────────
function renderHUD() {
  const done  = todos.filter(t => t.done).length;
  const total = todos.length;
  const cx    = cardLeft();

  push();
  noStroke();
  textAlign(LEFT, CENTER);

  // Counter label
  fill(255, 255, 255, 48);
  textSize(11);
  textFont('DM Mono, monospace');
  text(`${done} / ${total} completed`, cx, LIST_TOP - 20);
  textFont('DM Sans, system-ui, sans-serif'); // restore

  // Progress bar track
  const barY = LIST_TOP - 8;
  fill(255, 255, 255, 15);
  rect(cx, barY, CARD_W, 3, 2);

  // Progress bar fill
  if (total > 0) {
    const pct = done / total;

    // Animated shimmer on the fill bar
    const shimmer  = (sin(frameCount * 0.06) * 0.5 + 0.5) * 30;
    drawingContext.shadowColor = 'rgba(0, 229, 160, 0.5)';
    drawingContext.shadowBlur  = 4;
    fill(0, 200 + shimmer, 140, 180);
    rect(cx, barY, CARD_W * pct, 3, 2);
    drawingContext.shadowBlur = 0;
  }

  pop();
}

// ─────────────────────────────────────────────────────────────
//  Sidebar helpers (DOM updates from p5 loop)
// ─────────────────────────────────────────────────────────────
function updateSidebarCount() {
  const el = document.getElementById('task-count');
  if (!el) return;
  const done  = todos.filter(t => t.done).length;
  const total = todos.length;
  el.textContent = total > 0
    ? `${total} TASK${total !== 1 ? 'S' : ''} · ${done} DONE`
    : 'NO TASKS YET';
}

// ─────────────────────────────────────────────────────────────
//  TODO data management
// ─────────────────────────────────────────────────────────────

/*
  Todo object shape:
  {
    id:      number   — unique identifier
    text:    string   — task description
    done:    boolean  — completion state
    x:       number   — current visual X (animated)
    y:       number   — current visual Y (animated)
    targetY: number   — Y the card is animating toward
  }
*/
function addTask(text) {
  if (!text || !text.trim()) return;
  const idx = todos.length;
  todos.push({
    id:      ++nextId,
    text:    text.trim(),
    done:    false,
    x:       cardLeft(),
    y:       LIST_TOP + idx * (CARD_H + CARD_GAP),
    targetY: LIST_TOP + idx * (CARD_H + CARD_GAP),
  });
}

function deleteTodo(id) {
  todos  = todos.filter(t => t.id !== id);
  if (dragId === id) dragId = null;  // clear drag if deleted mid-drag
  recalcTargets();
}

function findTodo(id) {
  return todos.find(t => t.id === id) || null;
}

// Recalculate targetY for every card based on current array order
function recalcTargets() {
  todos.forEach((t, i) => {
    t.targetY = LIST_TOP + i * (CARD_H + CARD_GAP);
  });
}

// Triggered by HTML button / Enter key
function addFromInput() {
  const el  = document.getElementById('task-input');
  const val = el.value.trim();
  if (val) {
    addTask(val);
    el.value = '';
    el.focus();
  }
}

// ─────────────────────────────────────────────────────────────
//  Layout helpers
// ─────────────────────────────────────────────────────────────

// Usable canvas width (to the left of the sidebar)
function areaW() {
  return width - SIDEBAR_W;
}

// Left edge of the centred card column
function cardLeft() {
  return max(20, (areaW() - CARD_W) / 2);
}

// ─────────────────────────────────────────────────────────────
//  Utility — AABB hit test
// ─────────────────────────────────────────────────────────────
/*
  Returns true if point (px, py) falls inside the rectangle
  whose top-left is (rx, ry) and whose size is (rw × rh).
*/
function hit(px, py, rx, ry, rw, rh) {
  return px >= rx && px <= rx + rw && py >= ry && py <= ry + rh;
}

// ─────────────────────────────────────────────────────────────
//  Status indicator helper
// ─────────────────────────────────────────────────────────────
function setStatus(state, msg) {
  const dot  = document.getElementById('status-dot');
  const text = document.getElementById('status-text');
  if (!dot || !text) return;

  dot.className  = 'dot dot--' + state;
  text.textContent = msg;
}
