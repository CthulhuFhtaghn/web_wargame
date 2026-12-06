// Pan and zoom of the SVG map, shared by the battle screen and the map editor.
// Mouse: right drag pans, right click (no drag) = context action, wheel zooms.
// Touch: one finger pans (or draws, in the editor's stroke mode), two fingers pan and pinch-zoom,
// a long press = context action. A tap stays a normal click (the browser sends it).

export interface ViewportOptions {
  /** Right click without dragging, or a long press: open the hex menu. */
  onContext?: (hex: string, x: number, y: number) => void;
  /** Called when a drag, pinch or right button press starts (e.g. to close popups). */
  onGestureStart?: () => void;
  /** No long press while this is true (e.g. during a turn replay). */
  contextBlocked?: () => boolean;
  /** Editor: when this returns true, one finger (touch) or the left button (mouse) draws instead of panning. */
  strokeMode?: () => boolean;
  /** Editor stroke: called with the hex under the pointer on press and on every new hex while dragging. */
  onStroke?: (phase: 'start' | 'move' | 'end', hex: string | null, client: { x: number; y: number }) => void;
  minZoom?: number;
  maxZoom?: number;
}

/** Hex key of the hit polygon under a screen point (data-hex attribute), or null. */
export const hexAtPoint = (x: number, y: number): string | null =>
  document.elementFromPoint(x, y)?.closest('[data-hex]')?.getAttribute('data-hex') ?? null;

export class MapViewport {
  x = 0;
  y = 0;
  zoom = 1;
  /** True while (and right after) a drag or pinch: clicks are ignored then. */
  moved = false;
  private fitted = false;

  constructor(private wrap: HTMLElement, private svg: SVGSVGElement, private opts: ViewportOptions = {}) {
    this.bindMouse();
    this.bindTouch();
  }

  apply() {
    this.svg.style.transform = `translate(${this.x}px, ${this.y}px) scale(${this.zoom})`;
  }

  /** Forget the fit, so the next fit() call places the map again (a new map was loaded). */
  refit() {
    this.fitted = false;
  }

  /**
   * Place a map of w x h pixels once: whole map on a large screen; on a phone keep hexes
   * big enough to tap and start at the west (players') edge.
   */
  fit(w: number, h: number, mobile: boolean) {
    if (this.fitted) return;
    const r = this.wrap.getBoundingClientRect();
    this.zoom = Math.min(1, (r.width - 20) / w, (r.height - 40) / h);
    if (mobile) this.zoom = Math.max(this.zoom, 0.6);
    this.x = Math.max(10, (r.width - w * this.zoom) / 2);
    this.y = mobile ? 34 : Math.max(30, (r.height - h * this.zoom) / 2);
    this.fitted = true;
    this.apply();
  }

  private clampZoom(z: number) {
    return Math.min(this.opts.maxZoom ?? 2.5, Math.max(this.opts.minZoom ?? 0.3, z));
  }

  private bindMouse() {
    const { wrap } = this;
    let drag: { x: number; y: number; px: number; py: number; hex: string | null } | null = null;
    let stroking = false;
    wrap.addEventListener('contextmenu', (e) => e.preventDefault());
    wrap.addEventListener('mousedown', (e) => {
      if (e.button === 0 && this.opts.strokeMode?.()) {
        e.preventDefault();
        stroking = true;
        this.opts.onStroke?.('start', (e.target as Element).getAttribute('data-hex'), { x: e.clientX, y: e.clientY });
        return;
      }
      if (e.button !== 2) return;
      e.preventDefault();
      this.opts.onGestureStart?.();
      drag = { x: e.clientX, y: e.clientY, px: this.x, py: this.y, hex: (e.target as Element).getAttribute('data-hex') };
      this.moved = false;
    });
    window.addEventListener('mousemove', (e) => {
      if (stroking) {
        this.opts.onStroke?.('move', hexAtPoint(e.clientX, e.clientY), { x: e.clientX, y: e.clientY });
        return;
      }
      if (!drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (Math.hypot(dx, dy) > 3) { this.moved = true; wrap.classList.add('panning'); }
      this.x = drag.px + dx;
      this.y = drag.py + dy;
      this.apply();
    });
    window.addEventListener('mouseup', (e) => {
      if (stroking && e.button === 0) {
        stroking = false;
        this.opts.onStroke?.('end', null, { x: e.clientX, y: e.clientY });
        return;
      }
      if (e.button !== 2 || !drag) return;
      if (!this.moved && drag.hex) this.opts.onContext?.(drag.hex, e.clientX, e.clientY);
      drag = null;
      wrap.classList.remove('panning');
      setTimeout(() => (this.moved = false));
    });
    wrap.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = wrap.getBoundingClientRect();
      const mx = e.clientX - r.left, my = e.clientY - r.top;
      const wx = (mx - this.x) / this.zoom, wy = (my - this.y) / this.zoom;
      this.zoom = Math.min(this.opts.maxZoom ?? 2.5, Math.max(0.4, this.zoom * (e.deltaY < 0 ? 1.12 : 1 / 1.12)));
      this.x = mx - wx * this.zoom;
      this.y = my - wy * this.zoom;
      this.apply();
    }, { passive: false });
  }

  private bindTouch() {
    const { wrap } = this;
    let t1: { x: number; y: number; px: number; py: number; hex: string | null; timer: number; stroke: boolean } | null = null;
    let pinch: { d: number; zoom: number; wx: number; wy: number } | null = null;
    let longPressed = false;
    const pt = (t: Touch) => { const r = wrap.getBoundingClientRect(); return { x: t.clientX - r.left, y: t.clientY - r.top }; };
    // Touch events keep going to the element the finger first touched, even if the map is redrawn and that
    // hex is no longer in the page. So move/end handlers are attached to that element itself, not to the map box
    // (otherwise dragging that starts on a hex can stop working; only the empty background would pan).
    const bound = new Set<EventTarget>();
    const bind = (t: EventTarget) => {
      if (bound.has(t)) return;
      bound.add(t);
      t.addEventListener('touchmove', move as EventListener, { passive: false });
      t.addEventListener('touchend', end as EventListener, { passive: false });
      t.addEventListener('touchcancel', end as EventListener, { passive: false });
    };
    const unbindAll = () => {
      for (const t of bound) {
        t.removeEventListener('touchmove', move as EventListener);
        t.removeEventListener('touchend', end as EventListener);
        t.removeEventListener('touchcancel', end as EventListener);
      }
      bound.clear();
    };
    /** A one-finger stroke that already started drawing is cancelled when a second finger comes. */
    let strokeStarted = false;
    const cancelStroke = () => {
      if (strokeStarted) this.opts.onStroke?.('end', null, { x: 0, y: 0 });
      strokeStarted = false;
    };
    wrap.addEventListener('touchstart', (e) => {
      bind(e.target!);
      this.opts.onGestureStart?.();
      if (e.touches.length === 1) {
        const t = e.touches[0];
        longPressed = false;
        this.moved = false;
        const hex = (e.target as Element).getAttribute('data-hex');
        t1 = {
          x: t.clientX, y: t.clientY, px: this.x, py: this.y, hex, stroke: !!this.opts.strokeMode?.(),
          timer: window.setTimeout(() => {
            if (!t1 || this.moved || strokeStarted || !t1.hex || this.opts.contextBlocked?.()) return;
            longPressed = true;
            navigator.vibrate?.(15);
            this.opts.onContext?.(t1.hex, t1.x, t1.y);
          }, 500),
        };
      } else if (e.touches.length === 2) {
        if (t1) clearTimeout(t1.timer);
        t1 = null;
        cancelStroke();
        this.moved = true;
        const a = pt(e.touches[0]), b = pt(e.touches[1]);
        const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        pinch = { d: Math.hypot(a.x - b.x, a.y - b.y), zoom: this.zoom, wx: (mx - this.x) / this.zoom, wy: (my - this.y) / this.zoom };
      }
    }, { passive: true });
    const move = (e: TouchEvent) => {
      e.preventDefault();
      if (pinch && e.touches.length >= 2) {
        const a = pt(e.touches[0]), b = pt(e.touches[1]);
        const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
        this.zoom = this.clampZoom(pinch.zoom * (Math.hypot(a.x - b.x, a.y - b.y) / pinch.d));
        this.x = mx - pinch.wx * this.zoom;
        this.y = my - pinch.wy * this.zoom;
        this.apply();
      } else if (t1 && e.touches.length === 1) {
        const t = e.touches[0];
        const dx = t.clientX - t1.x, dy = t.clientY - t1.y;
        if (t1.stroke) {
          // Editor stroke: start drawing once the finger really moves (a tap stays a click).
          if (!strokeStarted && Math.hypot(dx, dy) > 8) {
            strokeStarted = true;
            this.moved = true;
            clearTimeout(t1.timer);
            this.opts.onStroke?.('start', t1.hex, { x: t1.x, y: t1.y });
          }
          if (strokeStarted) this.opts.onStroke?.('move', hexAtPoint(t.clientX, t.clientY), { x: t.clientX, y: t.clientY });
          return;
        }
        if (!this.moved && Math.hypot(dx, dy) > 8) { this.moved = true; clearTimeout(t1.timer); }
        if (this.moved) { this.x = t1.px + dx; this.y = t1.py + dy; this.apply(); }
      }
    };
    const end = (e: TouchEvent) => {
      if (t1) clearTimeout(t1.timer);
      if (e.touches.length === 0) {
        unbindAll();
        if (strokeStarted) {
          strokeStarted = false;
          this.opts.onStroke?.('end', null, { x: 0, y: 0 });
        }
        t1 = null;
        pinch = null;
        // A drag, pinch or long press must not turn into a click on the map.
        if (this.moved || longPressed) { e.preventDefault(); setTimeout(() => (this.moved = false), 50); }
      }
    };
  }
}
