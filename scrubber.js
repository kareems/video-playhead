(() => {
  "use strict";

  const host = document.createElement("ig-video-scrubber");
  const shadow = host.attachShadow({ mode: "open" });
  const style = document.createElement("style");
  style.textContent = `
    :host {
      all: initial !important;
      position: fixed !important;
      left: var(--ig-left) !important;
      top: var(--ig-top) !important;
      width: var(--ig-width) !important;
      z-index: 2147483647 !important;
      display: block !important;
      color-scheme: dark;
    }
    :host([hidden]) { display: none !important; }
    .bar {
      box-sizing: border-box; height: 34px; display: flex; align-items: center;
      gap: 10px; padding: 0 12px; border-radius: 18px;
      background: rgba(18,18,20,.92); color: white; direction: ltr;
      box-shadow: inset 0 0 0 1px #ffffff29, 0 2px 8px #0003;
      font: 500 11px/1.2 system-ui, sans-serif; font-variant-numeric: tabular-nums;
      user-select: none;
    }
    span { white-space: nowrap; }
    :host([data-compact]) span { display: none; }
    input {
      appearance: none; flex: 1; min-width: 32px; height: 28px; margin: 0;
      background: transparent; cursor: pointer; touch-action: none;
    }
    input::-webkit-slider-runnable-track {
      height: 4px; border-radius: 4px;
      background: linear-gradient(to right, white var(--played), #666 var(--played));
    }
    input::-webkit-slider-thumb {
      appearance: none; width: 12px; height: 12px; margin-top: -4px;
      border-radius: 50%; background: white;
    }
    input:focus-visible { outline: 2px solid white; outline-offset: 1px; border-radius: 4px; }
  `;
  const bar = document.createElement("div");
  bar.className = "bar";
  const range = document.createElement("input");
  range.type = "range";
  range.min = "0";
  range.step = "any";
  range.setAttribute("aria-label", "Video playback position");
  const clock = document.createElement("span");
  clock.setAttribute("aria-hidden", "true");
  bar.append(range, clock);
  shadow.append(style, bar);

  let video = null;
  let pointer = null;
  let frame = 0;
  let dragging = false;
  let keyboardSeeking = false;
  let controls = null;
  const videoSize = new ResizeObserver(schedule);

  function formatTime(seconds) {
    const whole = Math.floor(seconds);
    return Math.floor(whole / 60) + ":" + String(whole % 60).padStart(2, "0");
  }

  function paint() {
    if (!video || !Number.isFinite(video.duration) || video.duration <= 0) return;
    const time = video.currentTime;
    range.max = String(video.duration);
    range.value = String(time);
    range.style.setProperty("--played", (100 * time / video.duration) + "%");
    const label = formatTime(time) + " / " + formatTime(video.duration);
    clock.textContent = label;
    range.setAttribute("aria-valuetext", label.replace(" / ", " of "));
  }

  function usable(v) {
    return v?.isConnected && Number.isFinite(v.duration) && v.duration > 0;
  }

  function underPointer() {
    if (!pointer) return null;
    const { x, y } = pointer;
    const hits = document.elementsFromPoint(x, y);
    const top = hits.find(el => el !== host);
    if (!top || top === document.documentElement || top === document.body) return null;
    const modal = top.closest('dialog, [role="dialog"]');
    const matches = v => usable(v) && v.closest('dialog, [role="dialog"]') === modal;
    const direct = hits.find(el => el instanceof HTMLVideoElement && matches(el));
    if (direct) return direct;

    // Some players disable pointer events on the video and use a sibling tap target.
    for (let parent = top; parent && parent !== document.body; parent = parent.parentElement) {
      for (const v of parent.querySelectorAll("video")) {
        if (!matches(v) || !v.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
        const r = v.getBoundingClientRect();
        if (x >= r.left && x < r.right && y >= r.top && y < r.bottom) return v;
      }
      if (parent === modal || parent.matches('article, main, [role="main"]')) break;
    }
    return null;
  }

  // Include sibling overlays even when the video lives inside its own wrapper.
  function playerContainer(bounds) {
    let root = video.parentElement;
    while (root.parentElement && root.parentElement !== document.body) {
      if (root.matches('article, dialog, [role="dialog"], main, [role="main"]')) break;
      const r = root.getBoundingClientRect();
      if (r.height > bounds.height + 96 || r.width > bounds.width + 96) break;
      root = root.parentElement;
    }
    return root;
  }

  function controlRow(bounds) {
    const corners = {};
    if (!controls) {
      const interactive = 'button, [role="button"], a[href]';
      const icons = playerContainer(bounds).querySelectorAll(interactive + ", svg");
      controls = new Set(Array.from(icons, icon => icon.closest(interactive) || icon));
    }
    for (const target of controls) {
      const r = target.getBoundingClientRect();
      if (r.width < 12 || r.width > 88 || r.height < 12 || r.height > 72) continue;
      const centerX = r.left + r.width / 2;
      const centerY = r.top + r.height / 2;
      const fromBottom = bounds.bottom - centerY;
      const fromLeft = centerX - bounds.left;
      const fromRight = bounds.right - centerX;
      const fromSide = Math.min(fromLeft, fromRight);
      if (fromBottom < 0 || fromBottom > Math.min(88, bounds.height / 3) ||
          fromSide < 0 || fromSide > Math.min(96, bounds.width / 3)) continue;
      if (!target.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
      const side = fromLeft < fromRight ? "left" : "right";
      const distance = Math.hypot(fromBottom, fromSide);
      if (!corners[side] || distance < corners[side].distance) {
        const inset = side === "left" ? r.right - bounds.left : bounds.right - r.left;
        corners[side] = { inset, centerY, distance };
      }
    }
    // Mirror a lone control. Reserve both corners while Instagram loads its controls.
    const { left, right } = corners;
    return {
      leftInset: left?.inset ?? right?.inset ?? 48,
      rightInset: right?.inset ?? left?.inset ?? 48,
      centerY: left && right ? (left.centerY + right.centerY) / 2 :
        (left?.centerY ?? right?.centerY ?? bounds.bottom - 29)
    };
  }

  function update() {
    frame = 0;
    const retain = dragging || (keyboardSeeking && shadow.activeElement === range);
    const next = retain && usable(video) ? video : underPointer();
    if (next !== video) {
      video?.removeEventListener("timeupdate", paint);
      videoSize.disconnect();
      controls = null;
      video = next;
      if (video) videoSize.observe(video);
      video?.addEventListener("timeupdate", paint);
    }
    if (!video) {
      host.hidden = true;
      return;
    }
    const r = video.getBoundingClientRect();
    const row = controlRow(r);
    const gap = 8;
    const left = Math.max(0, r.left + row.leftInset) + gap;
    const right = Math.min(document.documentElement.clientWidth, r.right - row.rightInset) - gap;
    const bottom = Math.min(window.innerHeight, r.bottom);
    const width = Math.min(right - left, 420);
    if (width < 60 || bottom - Math.max(0, r.top) < 60) {
      host.hidden = true;
      return;
    }
    const container = video.closest("dialog[open]") || document.fullscreenElement || document.body;
    if (host.parentNode !== container) container.append(host);
    host.style.setProperty("--ig-left", (left + (right - left - width) / 2) + "px");
    host.style.setProperty("--ig-top", (Math.min(row.centerY, bottom - 17) - 17) + "px");
    host.toggleAttribute("data-compact", width < 148);
    host.style.setProperty("--ig-width", width + "px");
    host.hidden = false;
    paint();
  }

  function schedule() {
    if (!frame) frame = requestAnimationFrame(update);
  }

  document.addEventListener("pointermove", event => {
    keyboardSeeking = false;
    pointer = { x: event.clientX, y: event.clientY };
    schedule();
  }, { capture: true, passive: true });
  document.addEventListener("pointerout", event => {
    if (!event.relatedTarget) {
      pointer = null;
      schedule();
    }
  }, true);
  document.addEventListener("scroll", schedule, { capture: true, passive: true });
  window.addEventListener("resize", schedule);
  for (const type of ["loadedmetadata", "durationchange", "emptied", "fullscreenchange"]) {
    document.addEventListener(type, schedule, true);
  }
  new MutationObserver(records => {
    if ((pointer || video) && records.some(r => r.target !== host && r.target.getRootNode() !== shadow)) {
      controls = null;
      schedule();
    }
  }).observe(document.body, { childList: true, subtree: true });

  function seekAtPointer(event) {
    if (!usable(video)) return;
    const rect = range.getBoundingClientRect();
    const thumbRadius = 6;
    const fraction = (event.clientX - rect.left - thumbRadius) / (rect.width - 2 * thumbRadius);
    video.currentTime = video.duration * Math.min(1, Math.max(0, fraction));
    paint();
  }

  range.addEventListener("pointerdown", event => {
    if (!event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    range.focus({ preventScroll: true });
    range.setPointerCapture(event.pointerId);
    dragging = true;
    seekAtPointer(event);
  });
  range.addEventListener("pointermove", event => {
    if (dragging && range.hasPointerCapture(event.pointerId)) seekAtPointer(event);
  });
  range.addEventListener("pointerup", event => {
    if (dragging && range.hasPointerCapture(event.pointerId)) seekAtPointer(event);
  });
  function finishDrag() {
    if (!dragging) return;
    dragging = false;
    schedule();
  }
  range.addEventListener("lostpointercapture", finishDrag);
  range.addEventListener("pointercancel", finishDrag);
  window.addEventListener("blur", () => {
    pointer = null;
    finishDrag();
    range.blur();
    schedule();
  });
  range.addEventListener("blur", schedule);
  range.addEventListener("input", () => {
    if (usable(video)) video.currentTime = range.valueAsNumber;
    paint();
  });
  range.addEventListener("keydown", event => {
    if (!usable(video)) return;
    const t = video.currentTime;
    const positions = { ArrowLeft: t - 5, ArrowRight: t + 5, Home: 0, End: video.duration };
    if (Object.hasOwn(positions, event.key)) {
      keyboardSeeking = true;
      event.preventDefault();
      video.currentTime = Math.min(video.duration, Math.max(0, positions[event.key]));
      paint();
    }
  });
  // Keep slider gestures and keystrokes from bubbling to Instagram's player.
  for (const type of ["pointerdown", "pointerup", "mousedown", "mouseup", "click", "dblclick",
                      "touchstart", "touchend", "keydown", "keyup", "input", "change"]) {
    shadow.addEventListener(type, event => event.stopPropagation());
  }
})();
