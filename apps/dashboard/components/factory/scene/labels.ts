import type { Object3D, PerspectiveCamera, Vector3 } from 'three';

const PANEL =
  'background:rgba(12,17,30,.8);border:1px solid rgba(148,163,184,.16);border-radius:8px;padding:6px 10px;backdrop-filter:blur(6px);-webkit-backdrop-filter:blur(6px);box-shadow:0 8px 24px rgba(0,0,0,.35);white-space:nowrap;';
const KICK =
  "font:600 9.5px/1 var(--font-geist-mono),'Geist Mono',ui-monospace,monospace;letter-spacing:.14em;text-transform:uppercase;display:flex;align-items:center;gap:6px;";
const VAL =
  'font:600 14px/1.15 var(--font-geist-sans),Geist,system-ui,sans-serif;color:#E6EAF2;margin-top:4px;';
const MONO = "var(--font-geist-mono),'Geist Mono',ui-monospace,monospace";
const SANS = 'var(--font-geist-sans),Geist,system-ui,sans-serif';

const LABEL_GAP = 4;

export interface Label {
  el: HTMLDivElement;
  pos: Vector3 | null;
  obj: Object3D | null;
  off: number;
  visible: boolean;
  anchor: 'bottom' | 'right';
  avoid?: boolean;
  /** Chips hidden in the overview unless they belong to the top packages. */
  top?: boolean;
}

function div(css: string, text?: string): HTMLDivElement {
  const el = document.createElement('div');
  el.style.cssText = css;
  if (text !== undefined) el.textContent = text;
  return el;
}

function dot(color: string, round: boolean): HTMLSpanElement {
  const el = document.createElement('span');
  el.style.cssText = `width:6px;height:6px;border-radius:${round ? '50%' : '2px'};background:${color};${round ? `box-shadow:0 0 8px ${color};` : ''}`;
  return el;
}

export class LabelLayer {
  readonly overlay: HTMLDivElement;
  private labels: Label[] = [];

  constructor(host: HTMLElement) {
    this.overlay = div(
      `position:absolute;inset:0;pointer-events:none;overflow:hidden;font-family:${SANS};`,
    );
    host.appendChild(this.overlay);
  }

  add(
    content: HTMLElement,
    at: { pos?: Vector3; obj?: Object3D; off?: number },
    opts: { anchor?: 'bottom' | 'right'; css?: string; onClick?: () => void } = {},
  ): Label {
    const el = div(`position:absolute;left:0;top:0;will-change:transform;${opts.css ?? ''}`);
    el.appendChild(content);
    if (opts.onClick) {
      const onClick = opts.onClick;
      el.style.pointerEvents = 'auto';
      el.style.cursor = 'pointer';
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        onClick();
      });
    }
    this.overlay.appendChild(el);
    const label: Label = {
      el,
      pos: at.pos ?? null,
      obj: at.obj ?? null,
      off: at.off ?? 0,
      visible: true,
      anchor: opts.anchor ?? 'bottom',
    };
    this.labels.push(label);
    return label;
  }

  remove(label: Label | null | undefined): void {
    if (!label) return;
    label.el.remove();
    this.labels = this.labels.filter((l) => l !== label);
  }

  station(
    kick: string,
    color: string,
    value: string,
    withDot: boolean,
  ): { root: HTMLElement; value: HTMLElement; sub: HTMLElement } {
    const root = div(PANEL);
    const k = div(`${KICK}color:${color};`);
    if (withDot) k.appendChild(dot(color, true));
    k.append(kick);
    const v = div(VAL, value);
    const sub = div(`font:500 10.5px/1.5 ${MONO};color:#94A3B8;margin-top:4px;display:none;`);
    root.append(k, v, sub);
    return { root, value: v, sub };
  }

  action(text: string, color: string): HTMLElement {
    return div(
      `${PANEL}font:700 10.5px/1 ${MONO};letter-spacing:.1em;text-transform:uppercase;color:${color};border-color:${color}66;`,
      text,
    );
  }

  source(name: string, color: string): HTMLElement {
    const k = div(`${KICK}color:#94A3B8;`);
    k.append(dot(color, false), name);
    return k;
  }

  packageTitle(title: string, meta: string): HTMLElement {
    const root = div(
      'background:rgba(12,17,30,.82);border:1px solid rgba(148,163,184,.14);border-radius:6px;padding:4px 7px;white-space:nowrap;max-width:220px;overflow:hidden;text-overflow:ellipsis',
    );
    root.append(
      div(
        `font:600 10.5px/1.2 ${SANS};color:#E6EAF2;overflow:hidden;text-overflow:ellipsis`,
        title,
      ),
      div(`font:500 9.5px/1.3 ${MONO};color:#8B93A7;overflow:hidden;text-overflow:ellipsis`, meta),
    );
    return root;
  }

  chip(score: number): HTMLElement {
    return div(
      `display:flex;align-items:center;gap:4px;background:rgba(6,30,24,.88);border:1px solid rgba(52,211,153,.45);border-radius:5px;padding:2px 5px;font:600 10px/1.2 ${MONO};color:#6EE7B7`,
      `${score}%`,
    );
  }

  /** Machine number in a scoring group; it also carries that machine's live score. */
  machineChip(text: string): HTMLElement {
    return div(
      `background:rgba(24,18,48,.88);border:1px solid rgba(167,139,250,.45);border-radius:5px;padding:2px 6px;font:600 10px/1.2 ${MONO};color:#C4B5FD;white-space:nowrap`,
      text,
    );
  }

  scorePanel(): {
    root: HTMLElement;
    score: HTMLElement;
    title: HTMLElement;
    verdict: HTMLElement;
  } {
    const root = div(`${PANEL}padding:9px 12px;min-width:150px`);
    const kick = div(`${KICK}color:#A78BFA;`, 'AI Scoring');
    const score = div(
      `font:700 34px/1 ${SANS};letter-spacing:-.02em;color:#C4B5FD;margin:6px 0 2px`,
      '…',
    );
    const title = div(
      `font:500 10.5px/1.2 ${SANS};color:#94A3B8;margin-bottom:5px;max-width:170px;overflow:hidden;text-overflow:ellipsis`,
    );
    const verdict = div(
      `font:600 10px/1.3 ${MONO};letter-spacing:.08em;text-transform:uppercase;color:#94A3B8`,
    );
    root.append(kick, score, title, verdict);
    return { root, score, title, verdict };
  }
  update(cam: PerspectiveCamera, width: number, height: number, zoomed: boolean, v: Vector3): void {
    const placed: { x: number; y: number; w: number; h: number }[] = [];
    for (const label of this.labels) {
      if (label.obj) {
        if (!label.obj.parent) {
          this.show(label, false);
          continue;
        }
        v.copy(label.obj.position);
        v.y += label.off;
      } else if (label.pos) {
        v.copy(label.pos);
      } else continue;
      if (label.top !== undefined && !label.top && !zoomed) {
        this.show(label, false);
        continue;
      }
      v.project(cam);
      const on = v.z < 1 && v.x > -1.2 && v.x < 1.2 && v.y > -1.2 && v.y < 1.2;
      this.show(label, on);
      if (!on) continue;
      const x = ((v.x * 0.5 + 0.5) * width) | 0;
      let y = ((-v.y * 0.5 + 0.5) * height) | 0;
      if (label.avoid) {
        const w = label.el.offsetWidth + LABEL_GAP;
        const h = label.el.offsetHeight + LABEL_GAP;
        for (const box of placed) {
          const clear =
            Math.abs(box.x - x) >= (box.w + w) / 2 || y <= box.y - box.h || y - h >= box.y;
          if (!clear) y = box.y - box.h;
        }
        placed.push({ x, y, w, h });
      }
      label.el.style.transform =
        label.anchor === 'right'
          ? `translate(${x}px,${y}px) translate(-100%,-50%)`
          : `translate(${x}px,${y}px) translate(-50%,-100%)`;
    }
  }

  private show(label: Label, on: boolean): void {
    if (on === label.visible) return;
    label.el.style.display = on ? '' : 'none';
    label.visible = on;
  }

  destroy(): void {
    this.overlay.remove();
    this.labels = [];
  }
}
