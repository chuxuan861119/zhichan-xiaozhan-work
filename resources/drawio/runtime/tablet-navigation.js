((root) => {
  const install = ({ editorUi: ui, document, window, canNavigate = () => true }) => {
    const graph = ui.editor.graph;
    const container = graph.container;
    // Selecting a shape must not focus the invisible IME shim on tablets.
    // Native onKeyPress still starts editing for hardware typing from the canvas;
    // explicit label editing keeps its own unchanged text editor.
    const rootDataset = document.documentElement.dataset;
    const compact = () => rootDataset.deviceForm === "tablet";
    const pcTouch = () => rootDataset.touchOptimized === "true";
    let touchInput = false;
    const showTypingShim = ui.showTypingShim;
    const tabletTypingShim = function (...args) {
      if (pcTouch() ? touchInput : compact()) return this.hideTypingShim();
      return showTypingShim.apply(this, args);
    };
    if (typeof showTypingShim === "function") ui.showTypingShim = tabletTypingShim;
    const contacts = new Map();
    let gesture = null,
      frame = null,
      owned = false,
      suppressClick = false,
      releasingNative = false;
    const consume = (event) => {
      event.preventDefault();
      event.stopImmediatePropagation();
    };
    const pair = () => gesture.ids.map((id) => contacts.get(id));
    const midpoint = ([a, b]) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    const distance = ([a, b]) => Math.hypot(b.x - a.x, b.y - a.y);
    const paint = () => {
      frame = null;
      if (!gesture) return;
      const points = pair();
      if (points.some((point) => !point)) return;
      const mid = midpoint(points),
        rect = container.getBoundingClientRect();
      const scale = Math.max(
        0.05,
        Math.min(16, (gesture.scale * distance(points)) / gesture.distance),
      );
      graph.view.scaleAndTranslate(
        scale,
        (mid.x - rect.left + container.scrollLeft) / scale - gesture.world.x,
        (mid.y - rect.top + container.scrollTop) / scale - gesture.world.y,
      );
      // Page-layout listeners may shift the scrollbars while resizing the graph.
      // Restore the focal point after that synchronous native adjustment.
      container.scrollLeft =
        (gesture.world.x + graph.view.translate.x) * graph.view.scale - (mid.x - rect.left);
      container.scrollTop =
        (gesture.world.y + graph.view.translate.y) * graph.view.scale - (mid.y - rect.top);
    };
    const down = (event) => {
      touchInput = event.pointerType === "touch";
      if (event.pointerType !== "touch") return;
      if (owned) {
        contacts.set(event.pointerId, { x: event.clientX, y: event.clientY });
        consume(event);
        return;
      }
      suppressClick = false;
      if (
        (!compact() && !pcTouch()) ||
        !container.contains(event.target) ||
        ui.dialog ||
        graph.isEditing() ||
        !graph.isEnabled() ||
        !canNavigate()
      )
        return;
      contacts.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (contacts.size !== 2) return;
      const points = [...contacts.values()];
      if (distance(points) < 8) return;
      const mid = midpoint(points),
        rect = container.getBoundingClientRect();
      // Escape resets drag/resize/connection previews without creating a model edit.
      graph.escape(event);
      graph.panningHandler.reset();
      if (ui.rubberband) ui.rubberband.reset();
      graph.isMouseDown = false;
      // The native pinch recognizer saw the first down. Clear its contact list
      // before owning the pair, so it cannot retain a stale finger afterwards.
      if (window.PointerEvent) {
        const cancel = new window.PointerEvent("pointerup", {
          pointerId: [...contacts.keys()][0],
          pointerType: "touch",
          bubbles: true,
        });
        cancel.isConsumed = true;
        releasingNative = true;
        try {
          container.dispatchEvent(cancel);
        } finally {
          releasingNative = false;
        }
      }
      gesture = {
        ids: [...contacts.keys()],
        scale: graph.view.scale,
        distance: distance(points),
        world: {
          x: (mid.x - rect.left + container.scrollLeft) / graph.view.scale - graph.view.translate.x,
          y: (mid.y - rect.top + container.scrollTop) / graph.view.scale - graph.view.translate.y,
        },
      };
      owned = suppressClick = true;
      for (const id of gesture.ids) {
        try {
          container.setPointerCapture(id);
        } catch {}
      }
      consume(event);
    };
    const move = (event) => {
      if (!contacts.has(event.pointerId)) return;
      contacts.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (!owned) return;
      consume(event);
      if (gesture && frame === null) frame = window.requestAnimationFrame(paint);
    };
    const up = (event) => {
      if (releasingNative) return;
      if (!contacts.has(event.pointerId)) return;
      if (owned) {
        consume(event);
        if (gesture && gesture.ids.includes(event.pointerId)) {
          if (frame !== null) {
            window.cancelAnimationFrame(frame);
            paint();
          }
          gesture = null;
        }
      }
      contacts.delete(event.pointerId);
      // Keep consuming the remaining finger until all fingers have lifted.
      if (!contacts.size) owned = false;
    };
    const reset = () => {
      if (frame !== null) window.cancelAnimationFrame(frame);
      frame = gesture = null;
      owned = suppressClick = false;
      contacts.clear();
    };
    const events = {
      pointerdown: down,
      pointermove: move,
      pointerup: up,
      pointercancel: up,
      lostpointercapture: up,
      blur: reset,
      keydown: () => {
        touchInput = false;
      },
      click: (event) => {
        if (suppressClick && container.contains(event.target)) consume(event);
      },
    };
    for (const [type, listener] of Object.entries(events))
      window.addEventListener(type, listener, { capture: true, passive: false });
    return {
      reset,
      dispose() {
        reset();
        for (const [type, listener] of Object.entries(events))
          window.removeEventListener(type, listener, true);
        if (ui.showTypingShim === tabletTypingShim) ui.showTypingShim = showTypingShim;
      },
    };
  };
  root.PatentTabletNavigation = Object.freeze({ install });
})(globalThis);
