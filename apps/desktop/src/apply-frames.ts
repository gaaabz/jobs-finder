/// <reference lib="dom" />
/// <reference lib="dom.iterable" />

export function keepFrames(): void {
  const FALLBACK_MS = 200;
  const SWEEP_MS = 500;
  const next = window.requestAnimationFrame.bind(window);
  const cancel = window.cancelAnimationFrame.bind(window);
  const timers = new Map<number, ReturnType<typeof setTimeout>>();

  window.requestAnimationFrame = (callback) => {
    const run = (time: number): void => {
      if (!timers.has(id)) return;
      clearTimeout(timers.get(id));
      timers.delete(id);
      cancel(id);
      callback(time);
    };
    const id = next(run);
    timers.set(
      id,
      setTimeout(() => run(performance.now()), FALLBACK_MS),
    );
    return id;
  };
  window.cancelAnimationFrame = (id) => {
    clearTimeout(timers.get(id));
    timers.delete(id);
    cancel(id);
  };

  const Native = window.IntersectionObserver;
  const watching = new Set<Watcher>();

  class Watcher extends Native {
    readonly seen: Map<Element, boolean | null>;
    readonly tell: IntersectionObserverCallback;

    constructor(callback: IntersectionObserverCallback, options?: IntersectionObserverInit) {
      const seen = new Map<Element, boolean | null>();
      super((entries, observer) => {
        for (const { target, isIntersecting } of entries)
          if (seen.has(target)) seen.set(target, isIntersecting);
        callback.call(observer, entries, observer);
      }, options);
      this.seen = seen;
      this.tell = callback;
    }

    override observe(target: Element): void {
      super.observe(target);
      if (!this.seen.has(target)) this.seen.set(target, null);
      watching.add(this);
    }

    override unobserve(target: Element): void {
      super.unobserve(target);
      this.seen.delete(target);
      if (this.seen.size === 0) watching.delete(this);
    }

    override disconnect(): void {
      super.disconnect();
      this.seen.clear();
      watching.delete(this);
    }

    sweep(): void {
      const entries: IntersectionObserverEntry[] = [];
      for (const [target, before] of this.seen) {
        const box = target.getBoundingClientRect();
        const isIntersecting =
          target.isConnected &&
          target.checkVisibility() &&
          box.bottom >= 0 &&
          box.right >= 0 &&
          box.top <= window.innerHeight &&
          box.left <= window.innerWidth;
        if (isIntersecting === before) continue;
        this.seen.set(target, isIntersecting);
        entries.push({
          target,
          isIntersecting,
          intersectionRatio: isIntersecting ? 1 : 0,
          boundingClientRect: box,
          intersectionRect: isIntersecting ? box : new DOMRect(),
          rootBounds: null,
          time: performance.now(),
        });
      }
      if (entries.length > 0) this.tell.call(this, entries, this);
    }
  }
  window.IntersectionObserver = Watcher;

  let drawn = true;
  setInterval(() => {
    if (watching.size === 0) return;
    if (!drawn) for (const watcher of [...watching]) watcher.sweep();
    else {
      drawn = false;
      next(() => {
        drawn = true;
      });
    }
  }, SWEEP_MS);
}
