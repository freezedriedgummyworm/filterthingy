(() => {
  const SVG_NS = "http://www.w3.org/2000/svg";
  const XLINK_NS = "http://www.w3.org/1999/xlink";
  const STAR_COUNT = 10000;
  const CELL_SIZE = 100;
  const REPEL_RADIUS = 110;
  const REPEL_RADIUS_SQ = REPEL_RADIUS * REPEL_RADIUS;
  const MAX_PUSH = 34;
  const GRAB_RADIUS = 24;
  const HOLD_TO_POP_MS = 3000;

  const svg = document.getElementById("starfield");
  if (!svg) return;

  let vw = window.innerWidth || 1280;
  let vh = window.innerHeight || 720;
  svg.setAttribute("viewBox", `0 0 ${vw} ${vh}`);

  let cols = Math.max(1, Math.ceil(vw / CELL_SIZE));
  let rows = Math.max(1, Math.ceil(vh / CELL_SIZE));
  let grid = new Array(cols * rows);

  const stars = new Array(STAR_COUNT);
  const activeStars = new Set();
  const popParticles = [];

  let pointerX = -9999;
  let pointerY = -9999;
  let pointerActive = false;
  let grabbedStar = null;
  let rafId = null;

  function ensureTick() {
    if (rafId === null && (activeStars.size > 0 || popParticles.length > 0)) {
      rafId = requestAnimationFrame(tick);
    }
  }

  function cellIndex(x, y) {
    const cx = Math.max(0, Math.min(cols - 1, Math.floor(x / CELL_SIZE)));
    const cy = Math.max(0, Math.min(rows - 1, Math.floor(y / CELL_SIZE)));
    return cy * cols + cx;
  }

  function rebuildGrid() {
    cols = Math.max(1, Math.ceil(vw / CELL_SIZE));
    rows = Math.max(1, Math.ceil(vh / CELL_SIZE));
    grid = new Array(cols * rows);
    for (let i = 0; i < cols * rows; i++) {
      grid[i] = [];
    }
    for (let i = 0; i < STAR_COUNT; i++) {
      const s = stars[i];
      const idx = cellIndex(s.homeX, s.homeY);
      s.cell = idx;
      grid[idx].push(s);
    }
  }

  function moveStarCell(star, newX, newY) {
    const oldCell = grid[star.cell];
    if (oldCell) {
      const pos = oldCell.indexOf(star);
      if (pos !== -1) oldCell.splice(pos, 1);
    }
    star.homeX = newX;
    star.homeY = newY;
    const newIdx = cellIndex(newX, newY);
    star.cell = newIdx;
    grid[newIdx].push(star);
  }

  function applyTransform(star) {
    const x = star.homeX + star.ox;
    const y = star.homeY + star.oy;
    const r = star.baseRadius * star.scale;
    star.el.setAttribute(
      "transform",
      `translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${star.rot.toFixed(1)}) scale(${r.toFixed(2)})`
    );
  }

  function initStars() {
    for (let i = 0; i < cols * rows; i++) {
      grid[i] = [];
    }

    const frag = document.createDocumentFragment();

    for (let i = 0; i < STAR_COUNT; i++) {
      const homeX = Math.random() * vw;
      const homeY = Math.random() * vh;
      // 8-16px diameter => radius 4-8px
      const baseRadius = 4 + Math.random() * 4;
      const baseRot = Math.random() * 360;
      const baseOpacity = 0.25 + Math.random() * 0.6;

      const el = document.createElementNS(SVG_NS, "use");
      el.setAttribute("href", "#star-glyph");
      el.setAttributeNS(XLINK_NS, "xlink:href", "#star-glyph");
      el.setAttribute("fill", "#FFFFFF");
      el.setAttribute("opacity", baseOpacity.toFixed(2));

      const star = {
        el,
        homeX,
        homeY,
        ox: 0,
        oy: 0,
        baseRadius,
        scale: 1,
        baseRot,
        rot: baseRot,
        baseOpacity,
        opacity: baseOpacity,
        state: "idle", // idle | repelled | grabbed | returning | fadingIn
        grabStartTime: 0,
        cell: 0,
      };

      applyTransform(star);
      const idx = cellIndex(homeX, homeY);
      star.cell = idx;
      grid[idx].push(star);
      stars[i] = star;
      frag.appendChild(el);
    }

    svg.appendChild(frag);
  }

  function queryStarsInRadius(x, y, radius, callback) {
    const minCx = Math.max(0, Math.floor((x - radius) / CELL_SIZE));
    const maxCx = Math.min(cols - 1, Math.floor((x + radius) / CELL_SIZE));
    const minCy = Math.max(0, Math.floor((y - radius) / CELL_SIZE));
    const maxCy = Math.min(rows - 1, Math.floor((y + radius) / CELL_SIZE));

    for (let cy = minCy; cy <= maxCy; cy++) {
      const rowOffset = cy * cols;
      for (let cx = minCx; cx <= maxCx; cx++) {
        const bucket = grid[rowOffset + cx];
        for (let i = 0; i < bucket.length; i++) {
          callback(bucket[i]);
        }
      }
    }
  }

  function spawnPopPieces(x, y) {
    const pieceCount = 6;
    for (let i = 0; i < pieceCount; i++) {
      const angle = (Math.PI * 2 * i) / pieceCount + (Math.random() - 0.5) * 0.5;
      const speed = 1.6 + Math.random() * 2.2;
      const size = 2 + Math.random() * 2;

      const el = document.createElementNS(SVG_NS, "use");
      el.setAttribute("href", "#star-glyph");
      el.setAttributeNS(XLINK_NS, "xlink:href", "#star-glyph");
      el.setAttribute("fill", "#FFFFFF");
      el.setAttribute("opacity", "1");
      el.setAttribute("transform", `translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${size.toFixed(2)})`);
      svg.appendChild(el);

      popParticles.push({
        el,
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        size,
        life: 1,
      });
    }
  }

  function activateNearbyStars() {
    if (!pointerActive) return;
    queryStarsInRadius(pointerX, pointerY, REPEL_RADIUS, (star) => {
      if (star.state === "idle") {
        star.state = "repelled";
        activeStars.add(star);
      }
    });
  }

  function findClosestGrabbableStar(x, y) {
    let best = null;
    let bestDistSq = GRAB_RADIUS * GRAB_RADIUS;

    queryStarsInRadius(x, y, GRAB_RADIUS + MAX_PUSH, (star) => {
      if (star.state === "fadingIn") return;
      const sx = star.homeX + star.ox;
      const sy = star.homeY + star.oy;
      const dx = sx - x;
      const dy = sy - y;
      const dSq = dx * dx + dy * dy;
      if (dSq < bestDistSq) {
        bestDistSq = dSq;
        best = star;
      }
    });

    return best;
  }

  function releaseGrabbedStar() {
    if (!grabbedStar) return;
    grabbedStar.state = "returning";
    activeStars.add(grabbedStar);
    grabbedStar = null;
    document.body.classList.remove("is-dragging-star");
  }

  window.addEventListener("pointerdown", (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    if (
      e.target &&
      e.target.closest &&
      e.target.closest(".panel, button, a, input, select, textarea, .error-message")
    ) {
      return;
    }

    pointerX = e.clientX;
    pointerY = e.clientY;
    pointerActive = true;

    const targetStar = findClosestGrabbableStar(pointerX, pointerY);
    if (!targetStar) return;

    grabbedStar = targetStar;
    grabbedStar.state = "grabbed";
    grabbedStar.grabStartTime = performance.now();
    grabbedStar.opacity = 1;
    grabbedStar.el.setAttribute("opacity", "1");
    activeStars.add(grabbedStar);
    document.body.classList.add("is-dragging-star");
    ensureTick();
  });

  window.addEventListener("pointermove", (e) => {
    pointerX = e.clientX;
    pointerY = e.clientY;
    pointerActive = true;
    if (!grabbedStar) {
      activateNearbyStars();
      ensureTick();
    }
  });

  window.addEventListener("pointerup", () => {
    releaseGrabbedStar();
    ensureTick();
  });
  window.addEventListener("pointercancel", () => {
    releaseGrabbedStar();
    ensureTick();
  });

  document.addEventListener("mouseleave", () => {
    pointerActive = false;
  });

  window.addEventListener("resize", () => {
    const newVw = window.innerWidth || 1280;
    const newVh = window.innerHeight || 720;
    if (newVw === vw && newVh === vh) return;

    const sx = newVw / vw;
    const sy = newVh / vh;
    vw = newVw;
    vh = newVh;
    svg.setAttribute("viewBox", `0 0 ${vw} ${vh}`);

    for (let i = 0; i < STAR_COUNT; i++) {
      const s = stars[i];
      s.homeX *= sx;
      s.homeY *= sy;
      if (s.state === "idle") {
        applyTransform(s);
      }
    }
    rebuildGrid();
  });

  function tick(now) {
    rafId = null;
    if (pointerActive && !grabbedStar) {
      activateNearbyStars();
    }

    for (const star of activeStars) {
      if (star.state === "grabbed") {
        const elapsed = now - star.grabStartTime;
        if (elapsed >= HOLD_TO_POP_MS) {
          const popX = star.homeX + star.ox;
          const popY = star.homeY + star.oy;
          spawnPopPieces(popX, popY);

          // Relocate star and fade in at new position
          moveStarCell(star, Math.random() * vw, Math.random() * vh);
          star.ox = 0;
          star.oy = 0;
          star.scale = 0.2;
          star.rot = star.baseRot;
          star.opacity = 0;
          star.state = "fadingIn";
          star.el.setAttribute("opacity", "0");
          applyTransform(star);

          grabbedStar = null;
          document.body.classList.remove("is-dragging-star");
          continue;
        }

        const targetOx = pointerX - star.homeX;
        const targetOy = pointerY - star.homeY;
        star.ox += (targetOx - star.ox) * 0.35;
        star.oy += (targetOy - star.oy) * 0.35;
        star.scale += (1.9 - star.scale) * 0.2;
        star.rot = star.baseRot + Math.sin(elapsed * 0.015) * 14;
        applyTransform(star);
      } else if (star.state === "fadingIn") {
        star.opacity += (star.baseOpacity - star.opacity) * 0.06;
        star.scale += (1 - star.scale) * 0.08;
        star.el.setAttribute("opacity", star.opacity.toFixed(2));
        applyTransform(star);

        if (Math.abs(star.baseOpacity - star.opacity) < 0.015 && Math.abs(1 - star.scale) < 0.02) {
          star.opacity = star.baseOpacity;
          star.scale = 1;
          star.state = "idle";
          star.el.setAttribute("opacity", star.baseOpacity.toFixed(2));
          applyTransform(star);
          activeStars.delete(star);
        }
      } else if (star.state === "returning") {
        star.ox += (0 - star.ox) * 0.09;
        star.oy += (0 - star.oy) * 0.09;
        star.scale += (1 - star.scale) * 0.12;
        star.rot += (star.baseRot - star.rot) * 0.12;
        star.opacity += (star.baseOpacity - star.opacity) * 0.1;
        star.el.setAttribute("opacity", star.opacity.toFixed(2));
        applyTransform(star);

        if (
          Math.abs(star.ox) < 0.15 &&
          Math.abs(star.oy) < 0.15 &&
          Math.abs(1 - star.scale) < 0.02
        ) {
          star.ox = 0;
          star.oy = 0;
          star.scale = 1;
          star.rot = star.baseRot;
          star.opacity = star.baseOpacity;
          star.state = "idle";
          star.el.setAttribute("opacity", star.baseOpacity.toFixed(2));
          applyTransform(star);
          activeStars.delete(star);
        }
      } else if (star.state === "repelled") {
        let targetDx = 0;
        let targetDy = 0;

        if (pointerActive && !grabbedStar) {
          const dx = star.homeX - pointerX;
          const dy = star.homeY - pointerY;
          const distSq = dx * dx + dy * dy;

          if (distSq > 0.01 && distSq < REPEL_RADIUS_SQ) {
            const dist = Math.sqrt(distSq);
            const strength = 1 - dist / REPEL_RADIUS;
            targetDx = (dx / dist) * strength * MAX_PUSH;
            targetDy = (dy / dist) * strength * MAX_PUSH;
          }
        }

        star.ox += (targetDx - star.ox) * 0.09;
        star.oy += (targetDy - star.oy) * 0.09;
        applyTransform(star);

        if (
          targetDx === 0 &&
          targetDy === 0 &&
          Math.abs(star.ox) < 0.1 &&
          Math.abs(star.oy) < 0.1
        ) {
          star.ox = 0;
          star.oy = 0;
          star.state = "idle";
          applyTransform(star);
          activeStars.delete(star);
        }
      }
    }

    for (let i = popParticles.length - 1; i >= 0; i--) {
      const p = popParticles[i];
      p.x += p.vx;
      p.y += p.vy;
      p.vx *= 0.94;
      p.vy *= 0.94;
      p.life -= 0.035;
      p.size *= 0.95;

      if (p.life <= 0) {
        p.el.remove();
        popParticles.splice(i, 1);
      } else {
        p.el.setAttribute("opacity", p.life.toFixed(2));
        p.el.setAttribute(
          "transform",
          `translate(${p.x.toFixed(1)} ${p.y.toFixed(1)}) scale(${p.size.toFixed(2)})`
        );
      }
    }

    if (activeStars.size > 0 || popParticles.length > 0) {
      rafId = requestAnimationFrame(tick);
    }
  }

  initStars();
})();
