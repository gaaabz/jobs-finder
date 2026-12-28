import type { SourceName } from '@jobs-finder/database';
import * as THREE from 'three';
import type { FactoryArea, FactoryEvent, FactoryJob, FactorySnapshot } from '@/lib/factory/types';
import { filletPolyline, pathMetrics } from './belt-path';
import { type Label, LabelLayer } from './labels';
import {
  ANALYSIS_X,
  BURN_MOUTH_X,
  BURN_Z,
  COLLECTOR_X,
  COLORS,
  clamp,
  DISMISS_EAST_X,
  DISMISS_MERGE_X,
  DISMISS_TURN_Z,
  DISMISS_Z,
  DISTRIBUTOR_X,
  DOCK_ENTRY_X,
  EAST,
  ease,
  type FactoryStation,
  GOOD_BELT_Z,
  INTAKE_X,
  LOOP_X,
  laneMergeX,
  PK_Y,
  PRE_SCORING_X,
  RACK_CLEAR_Y,
  REJECTED_BELT_Z,
  ROUTER_INLET_X,
  ROUTER_X,
  rnd,
  SOURCE_LANES,
  SPEED,
  STATION_FOCUS,
  STORAGE_INSIDE_Z,
  scoringFocus,
  WAIT_X,
} from './layout';
import { type Cell, type ScoringMachine, World } from './world';

export interface PackageTarget {
  key: string;
  jobId: string | null;
}

export interface PackageInfo {
  title: string;
  company: string;
  source: SourceName | null;
  score: number | null;
}

export interface FactorySceneCallbacks {
  onHover(target: (PackageTarget & { x: number; y: number }) | null): void;
  onSelect(target: PackageTarget | null): void;
  onFocus(station: FactoryStation | null): void;
  onSource(source: SourceName): void;
  /** The user pressed Burn all on the incinerator. */
  onBurnAll(): void;
  /** Resolves display data for packages that join mid-flow without a CARD_FOUND. */
  describe(jobId: string): PackageInfo | undefined;
}

export interface FactorySceneOptions {
  showLabels: boolean;
  reducedMotion: boolean;
  minimumScore: number;
  scoringConcurrency: number;
  scoringPaused: boolean;
}

export interface FactoryLabelCounts {
  backlog: number;
  good: number;
  rejected: number;
  applicationsToday: number;
  applied: number;
}

type Stage =
  | 'intake'
  | 'analysis'
  | 'waiting'
  | 'queue'
  | 'scoring'
  | 'routing'
  | 'good'
  | 'rejected'
  | 'applications';
type Tone = 'neutral' | 'analysis' | 'scoring' | 'good' | 'strong' | 'rejected' | 'applied';
type CellKind = 'incoming' | 'queue' | 'good' | 'rejected' | 'dock';

type Step =
  | { kind: 'analysis' }
  | { kind: 'wait' }
  | { kind: 'queue' }
  | { kind: 'scoring'; slot: number | undefined }
  | { kind: 'route'; to: 'good' | 'rejected'; score: number | null }
  | { kind: 'reject' }
  | { kind: 'apply' }
  | { kind: 'vanish'; drop: boolean }
  | { kind: 'burn' };

interface Path {
  P: THREE.Vector3[];
  cum: number[];
  len: number;
}

interface Pkg {
  key: string;
  jobId: string | null;
  info: PackageInfo;
  seq: number;
  g: THREE.Group;
  body: THREE.Mesh;
  band: THREE.Mesh;
  band2: THREE.Mesh;
  tone: Tone;
  stage: Stage;
  cell: Cell | null;
  cellKind: CellKind | null;
  onBelt: boolean;
  path: Path | null;
  s: number;
  dir: THREE.Vector2;
  blocked: boolean;
  onArrive: (() => void) | null;
  dwell: number;
  timer: { t: number; fn: () => void } | null;
  steps: Step[];
  /** Headed for the incinerator; nothing else may move it. */
  burning: boolean;
  awaitingStation: boolean;
  /** Rides through a machine without being scored there (prefiltered). */
  pass: boolean;
  blink: { t: number; at: THREE.Vector3; then: () => void } | null;
  /** Scoring machine the package is bound to while it waits for, enters or sits in it. */
  slot: number | null;
  spawnK: number;
  fade: { t: number; drop: boolean } | null;
  label: Label | null;
  chip: Label | null;
  halo: THREE.Sprite | null;
}

type Pt = THREE.Vector3 | [number, number, number];

/** A package with more moves than this queued skips to its last one instead of chaining them. */
const MAX_PENDING_MOVES = 4;
/** Packages shown travelling to the incinerator at once; the rest burn instantly. */
const MAX_BURN_ANIMATIONS = 20;
const VSYNC_SLACK_MS = 4;
const FRAME_GAP_MS = 1000 / 30 - VSYNC_SLACK_MS;
const SOFTWARE_FRAME_GAP_MS = 200;
const MAX_STEP_S = 0.2;
const SOFTWARE_RENDERER = /basic render|swiftshader|llvmpipe|software/i;

interface Reveal {
  p: Pkg;
  score: number | null;
  to: 'good' | 'rejected';
  t0: number;
  show: number;
}

interface Machine {
  w: ScoringMachine;
  queue: Pkg[];
  entering: Pkg | null;
  cur: Pkg | null;
  reveal: Reveal | null;
  color: THREE.Color;
  target: THREE.Color;
  act: number;
  /** 0 lit, 1 dimmed while paused and idle. */
  dim: number;
  /** 1-based number shown on the machine chip. */
  no: number;
  /** The station label for a lone machine, else its number chip. */
  label: { label: Label; value: HTMLElement; sub: HTMLElement | null };
  /** Only a lone machine has room for the full score panel. */
  panel: { label: Label; score: HTMLElement; title: HTMLElement; verdict: HTMLElement } | null;
}

type StationView = { label: Label; value: HTMLElement; sub: HTMLElement };

const DWELL = { analysis: 1.2, scoring: 1.4, reveal: 1.3, wait: 0.15 };
const TONE_HEX: Record<Tone, number> = {
  neutral: COLORS.neutral,
  analysis: COLORS.analysis,
  scoring: COLORS.scoring,
  good: COLORS.good,
  strong: COLORS.good,
  rejected: COLORS.rejected,
  applied: COLORS.applied,
};
const TONE_GLOW: Record<Tone, number> = {
  neutral: 0.25,
  analysis: 0.9,
  scoring: 0.9,
  good: 0.7,
  strong: 1.1,
  rejected: 0.12,
  applied: 1.1,
};

let SEQ = 1;

export class FactoryScene {
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly cam = new THREE.PerspectiveCamera(30, 1, 0.5, 400);
  private readonly world: World;
  private readonly labels: LabelLayer;
  private readonly ray = new THREE.Raycaster();
  private readonly mouse = new THREE.Vector2();
  private readonly v3 = new THREE.Vector3();
  private readonly ro: ResizeObserver;
  private readonly home = {
    target: new THREE.Vector3(2 + EAST / 2, 0, 0.5),
    radius: 56,
    theta: 0.3,
    phi: 0.9,
  };
  private readonly view = {
    target: new THREE.Vector3(2 + EAST / 2, 0, 0.5),
    radius: 64,
    theta: 0.42,
    phi: 0.82,
  };
  private readonly goal = {
    target: new THREE.Vector3(2 + EAST / 2, 0, 0.5),
    radius: 56,
    theta: 0.3,
    phi: 0.9,
  };

  private pkgs: Pkg[] = [];
  private goodJobs: readonly FactoryJob[] = [];
  private nextRelease = 0;
  private readonly byKey = new Map<string, Pkg>();
  private readonly byJob = new Map<string, Pkg>();
  private pickables: THREE.Object3D[] = [];
  private machines: Machine[] = [];
  private scoringGroup: StationView | null = null;
  private scoringPaused: boolean;
  private analysisCur: Pkg | null = null;
  private routerState = {
    gateA: 0,
    gateGoal: 0,
    armK: 0,
    col: new THREE.Color(0x94a3b8),
    colGoal: new THREE.Color(0x94a3b8),
  };
  private act = { analysis: 0 };
  private sourceLabels = new Map<SourceName, HTMLElement>();

  private stationLabels!: Record<
    | 'incoming'
    | 'queue'
    | 'analysis'
    | 'router'
    | 'good'
    | 'storage'
    | 'rejected'
    | 'applications'
    | 'incinerator',
    { label: Label; value: HTMLElement; sub: HTMLElement }
  >;
  private burnAllEl: HTMLElement | null = null;
  private burnFlare = 0;
  private selLine: THREE.LineSegments;
  private hovLine: THREE.LineSegments;
  private readonly pkGeo = new THREE.BoxGeometry(0.8, 0.66, 0.8);
  private readonly bandGeo = new THREE.BoxGeometry(0.2, 0.68, 0.82);
  private readonly bandGeo2 = new THREE.BoxGeometry(0.82, 0.68, 0.12);
  private readonly edgeGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(0.94, 0.8, 0.94));

  private selected: Pkg | null = null;
  private hovered: Pkg | null = null;
  private follow: Pkg | null = null;
  private drag: { x: number; y: number; sx: number; sy: number; moved: boolean } | null = null;
  private mouseIn = false;
  private hoverDirty = false;
  private mx = 0;
  private my = 0;
  private W = 1;
  private H = 1;
  private t = 0;
  private last = performance.now();
  private raf = 0;
  private dead = false;
  private active = true;
  private showLabels: boolean;
  private readonly reduced: boolean;
  readonly software: boolean;

  constructor(
    private readonly el: HTMLElement,
    private readonly cb: FactorySceneCallbacks,
    opts: FactorySceneOptions,
  ) {
    this.showLabels = opts.showLabels;
    this.reduced = opts.reducedMotion;
    this.scoringPaused = opts.scoringPaused;
    const r = new THREE.WebGLRenderer({ antialias: true });
    this.renderer = r;
    const gl = r.getContext();
    const gpu = gl.getExtension('WEBGL_debug_renderer_info');
    this.software = SOFTWARE_RENDERER.test(
      String(gl.getParameter(gpu ? gpu.UNMASKED_RENDERER_WEBGL : gl.RENDERER)),
    );
    r.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    r.outputColorSpace = THREE.SRGBColorSpace;
    r.toneMapping = THREE.ACESFilmicToneMapping;
    r.toneMappingExposure = 1.2;
    r.shadowMap.enabled = true;
    r.shadowMap.type = THREE.PCFShadowMap;
    r.setClearColor(COLORS.ground);
    r.domElement.style.cssText =
      'position:absolute;inset:0;width:100%;height:100%;display:block;outline:none;touch-action:none;';
    el.appendChild(r.domElement);
    this.labels = new LabelLayer(el);
    this.scene.fog = new THREE.Fog(COLORS.ground, 80, 170);
    this.world = new World(this.scene);
    this.pickables = [...this.world.pickables];
    this.selLine = new THREE.LineSegments(
      this.edgeGeo,
      new THREE.LineBasicMaterial({ color: 0x7dd3fc }),
    );
    this.hovLine = new THREE.LineSegments(
      this.edgeGeo,
      new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.7 }),
    );
    this.buildLabels(opts.minimumScore);
    this.setScoringConcurrency(opts.scoringConcurrency);
    this.bind();
    this.resize();
    this.ro = new ResizeObserver(() => {
      this.resize();
      this.frame(this.active ? 0 : Infinity);
    });
    this.ro.observe(el);
    this.raf = requestAnimationFrame(this.loop);
  }

  // ---------- public API

  load(snapshot: FactorySnapshot): void {
    for (const p of this.pkgs.slice()) this.removePkg(p);
    for (const m of this.machines) {
      m.queue = [];
      m.entering = m.cur = m.reveal = null;
    }
    this.analysisCur = null;
    const place = (jobs: FactoryJob[], cells: Cell[], kind: CellKind) => {
      jobs.slice(0, cells.length).forEach((job, i) => {
        const cell = cells[i];
        if (!cell) return;
        const p = this.addPkg(
          job.postingKey,
          job.id,
          infoOf(job),
          new THREE.Vector3(cell.x, cell.y, cell.z),
        );
        p.spawnK = 1;
        p.g.scale.setScalar(1);
        this.occupy(p, cell, kind);
        this.settleIn(p, kind);
        if (kind === 'rejected') p.g.rotation.y = rnd(-0.25, 0.25);
      });
    };
    for (const c of [
      ...this.world.incomingCells,
      ...this.world.queueCells,
      ...this.world.goodSlots,
      ...this.world.rejectedCells,
      ...this.world.dockCells,
    ])
      c.taken = null;
    place(snapshot.jobs.queued, this.world.queueCells, 'queue');
    this.goodJobs = snapshot.jobs.good;
    place(snapshot.jobs.good, this.world.goodSlots, 'good');
    place(snapshot.jobs.rejected, this.world.rejectedCells, 'rejected');
    place(snapshot.jobs.applications, this.world.dockCells, 'dock');
    snapshot.queueCards.slice(0, this.world.incomingCells.length).forEach((card, i) => {
      const cell = this.world.incomingCells[i];
      if (!cell || this.byKey.has(card.postingKey)) return;
      const info = { title: card.title, company: card.company, source: card.source, score: null };
      const p = this.addPkg(card.postingKey, null, info, new THREE.Vector3(cell.x, cell.y, cell.z));
      p.spawnK = 1;
      p.g.scale.setScalar(1);
      this.occupy(p, cell, 'incoming');
      this.settleIn(p, 'incoming');
    });
    this.refreshChips();
    if (!this.active) this.frame(Infinity);
  }

  handleEvent(e: FactoryEvent): void {
    let p = (e.jobId ? this.byJob.get(e.jobId) : undefined) ?? this.byKey.get(e.postingKey);
    switch (e.type) {
      case 'CARD_FOUND': {
        if (p) return;
        const info: PackageInfo = {
          title: e.payload.title,
          company: e.payload.company,
          source: e.payload.source,
          score: null,
        };
        this.spawnAtIntake(e.postingKey, info, e.payload.source);
        return;
      }
      case 'DETAIL_FETCHING':
        p ??= this.spawnAtIntake(
          e.postingKey,
          this.infoFor(e.jobId, e.postingKey),
          sourceOf(e.postingKey),
        );
        this.push(p, { kind: 'analysis' });
        return;
      case 'DETAIL_FETCHED':
        p ??= this.spawnAt(e.postingKey, e.jobId, [WAIT_X, PK_Y, 0], 'waiting', true);
        this.push(p, { kind: 'wait' });
        return;
      case 'FILTERED_OUT':
        if (p) this.push(p, { kind: 'vanish', drop: true });
        return;
      case 'PERSISTED': {
        p ??= this.spawnAt(e.postingKey, e.jobId, [WAIT_X, PK_Y, 0], 'waiting', true);
        const existing = e.jobId ? this.byJob.get(e.jobId) : undefined;
        if (existing && existing !== p) {
          this.push(p, { kind: 'vanish', drop: false });
          return;
        }
        if (e.jobId) this.bindJob(p, e.jobId);
        this.push(p, { kind: 'queue' });
        return;
      }
      case 'SCORING_STARTED':
        p ??= this.spawnAt(e.postingKey, e.jobId, [PRE_SCORING_X - 1.2, PK_Y, 0], 'waiting', true);
        this.push(p, { kind: 'scoring', slot: e.payload?.slot });
        return;
      case 'SCORED':
        p ??= this.spawnAt(e.postingKey, e.jobId, [ROUTER_X, PK_Y, 0], 'routing', true);
        p.info.score = e.payload.score;
        // Scored without a visible SCORING_STARTED: it still passes through a machine.
        if (p.slot === null && p.stage !== 'routing' && !p.steps.some((s) => s.kind === 'scoring'))
          this.push(p, { kind: 'scoring', slot: e.payload.slot });
        this.push(p, {
          kind: 'route',
          to: e.payload.status === 'PASSED' ? 'good' : 'rejected',
          score: e.payload.score,
        });
        return;
      case 'PREFILTERED':
        if (!p) {
          this.placeNew(e.postingKey, e.jobId, 'rejected');
          return;
        }
        this.push(p, { kind: 'reject' });
        return;
      case 'SCORING_FAILED':
        if (!p) {
          this.placeNew(e.postingKey, e.jobId, 'queue');
          return;
        }
        this.push(p, { kind: 'queue' });
        return;
      case 'APPLIED':
      case 'RESCUED':
        if (!p) {
          this.placeNew(e.postingKey, e.jobId, 'dock');
          return;
        }
        if (p.stage === 'applications' || p.steps.some((s) => s.kind === 'apply')) return;
        this.push(p, { kind: 'apply' });
        return;
      case 'RESTORED':
        if (!p) this.placeNew(e.postingKey, e.jobId, 'good');
        else if (p.burning) this.recover(p, 'good');
        return;
      case 'DISMISSED':
      case 'BURNED':
        if (p && !p.burning) this.queueBurn(p);
        return;
    }
  }

  /** Optimistic user action: animates before the server confirms. */
  /** Sends a package to the incinerator, staggered, with the visible queue capped. */
  burn(jobId: string): void {
    const p = this.byJob.get(jobId);
    if (p && !p.burning) this.queueBurn(p);
  }

  burnMany(jobIds: string[]): void {
    for (const id of jobIds) this.burn(id);
  }

  private queueBurn(p: Pkg): void {
    this.goodJobs = this.goodJobs.filter((job) => job.id !== p.jobId);
    const waiting = this.pkgs.filter((q) => q.burning).length;
    if (waiting >= MAX_BURN_ANIMATIONS) {
      this.removePkg(p);
      return;
    }
    p.burning = true;
    p.steps = [{ kind: 'burn' }];
    p.dwell = waiting * 0.45;
  }

  apply(jobId: string): void {
    const p = this.byJob.get(jobId);
    if (!p || p.stage === 'applications') return;
    p.steps = [{ kind: 'apply' }];
  }

  discard(jobId: string): void {
    this.burn(jobId);
  }

  /** Puts a job back where its status says it belongs, e.g. after a failed action. */
  restore(job: FactoryJob): void {
    const p = this.byJob.get(job.id);
    if (job.area === null) {
      if (p) p.steps = [{ kind: 'vanish', drop: false }];
      return;
    }
    const kind: CellKind =
      job.area === 'applications' ? 'dock' : job.area === 'queued' ? 'queue' : job.area;
    if (!p) {
      this.placeNew(job.postingKey, job.id, kind, infoOf(job));
      return;
    }
    this.recover(p, kind);
  }

  private recover(p: Pkg, kind: CellKind): void {
    p.steps = [];
    p.burning = false;
    if (p.fade) {
      p.fade = null;
      p.g.scale.setScalar(1);
    }
    this.moveToCell(p, kind);
  }

  select(jobId: string | null): void {
    this.selected = jobId ? (this.byJob.get(jobId) ?? null) : null;
    this.setOutline();
    if (this.selected) {
      this.follow = this.selected;
      this.goal.radius = Math.min(this.goal.radius, 20);
    }
  }

  clearSelection(): void {
    this.selected = null;
    this.setOutline();
    if (this.follow && !this.follow.path) this.follow = null;
  }

  focusStation(k: FactoryStation): void {
    const F = k === 'scoring' ? scoringFocus(this.machines.length) : STATION_FOCUS[k];
    this.follow = null;
    this.goal.target.set(F[0], F[1], F[2]);
    this.goal.radius = F[3];
    this.goal.theta = clamp(this.goal.theta, this.home.theta - 0.45, this.home.theta + 0.45);
    this.cb.onFocus(k);
  }

  overview(): void {
    this.follow = null;
    this.goal.target.copy(this.home.target);
    this.goal.radius = this.home.radius;
    this.goal.theta = this.home.theta;
    this.goal.phi = this.home.phi;
    this.cb.onFocus(null);
  }

  setShowLabels(on: boolean): void {
    this.showLabels = on;
    if (!on)
      for (const p of this.pkgs) {
        this.labels.remove(p.label);
        p.label = null;
      }
  }

  /** Dims the tunnel label of each source runs no longer search, and says so in words. */
  setEnabledSources(enabled: SourceName[]): void {
    for (const lane of SOURCE_LANES) {
      const el = this.sourceLabels.get(lane.source);
      if (!el?.lastChild) continue;
      const on = enabled.includes(lane.source);
      el.style.opacity = on ? '' : '0.4';
      el.lastChild.textContent = on ? lane.label : `${lane.label} · off`;
    }
  }

  setActive(on: boolean): void {
    if (on === this.active) return;
    this.active = on;
    cancelAnimationFrame(this.raf);
    if (!on) {
      this.frame(Infinity);
      return;
    }
    this.last = performance.now();
    this.resync();
    this.raf = requestAnimationFrame(this.loop);
  }

  /** Rebuilds the machines; packages inside a removed one go back to the queue. */
  setScoringConcurrency(count: number): void {
    const n = clamp(Math.round(count), 1, 8);
    if (n === this.machines.length) return;
    const old = this.machines;
    const oldHits = new Set(old.flatMap((m) => m.w.hits));
    this.pickables = this.pickables.filter((o) => !oldHits.has(o));
    for (const m of old) {
      this.labels.remove(m.label.label);
      this.labels.remove(m.panel?.label);
    }
    this.labels.remove(this.scoringGroup?.label);
    this.scoringGroup = null;
    const built = this.world.setScoringMachines(n);
    this.machines = built.map((w, i) => this.buildMachine(w, i, n));
    if (n > 1) this.scoringGroup = this.buildScoringGroup(built);
    for (const w of built) this.pickables.push(...w.hits);

    const waiting: Pkg[] = [];
    old.forEach((m, i) => {
      waiting.push(...m.queue);
      const busy = m.cur ?? m.entering;
      if (!busy) return;
      const target = this.machines[i];
      if (target) {
        target.entering = busy;
        this.enterMachine(busy, i);
      } else {
        busy.slot = null;
        busy.awaitingStation = false;
        this.moveToCell(busy, 'queue');
      }
    });
    for (const p of waiting) {
      const i = this.pickMachine(undefined);
      p.slot = i;
      this.machines[i]?.queue.push(p);
    }
  }

  /** Idle machines dim and say so; calls already in flight still finish. */
  setScoringPaused(paused: boolean): void {
    this.scoringPaused = paused;
  }

  setThreshold(n: number): void {
    this.stationLabels.router.value.textContent = `≥ ${n} → Good`;
  }

  setGoodJobs(jobs: readonly FactoryJob[]): void {
    this.goodJobs = jobs;
  }

  setCounts(c: FactoryLabelCounts): void {
    const L = this.stationLabels;
    const onStand = Math.min(c.good, this.world.goodSlots.length);
    setText(L.queue.value, `${c.backlog} queued`);
    setText(L.good.value, `${onStand} opportunities`);
    setText(L.storage.value, c.good > onStand ? `${c.good - onStand} waiting` : 'Empty');
    setText(L.rejected.value, `${c.rejected} jobs`);
    if (this.burnAllEl) {
      setText(
        this.burnAllEl,
        c.rejected > 0 ? `Burn all rejected · ${c.rejected}` : 'Nothing to burn',
      );
      this.burnAllEl.style.opacity = c.rejected > 0 ? '1' : '0.45';
    }
    setText(L.applications.value, `${c.applicationsToday} today`);
    setText(L.applications.sub, `Applied ${c.applied} total`);
  }

  destroy(): void {
    this.dead = true;
    cancelAnimationFrame(this.raf);
    this.ro.disconnect();
    const c = this.renderer.domElement;
    c.removeEventListener('pointerdown', this.onDown);
    c.removeEventListener('pointermove', this.onMove);
    c.removeEventListener('pointerup', this.onUp);
    c.removeEventListener('pointerleave', this.onLeave);
    c.removeEventListener('wheel', this.onWheel);
    document.removeEventListener('visibilitychange', this.onVisibility);
    for (const p of this.pkgs.slice()) this.removePkg(p);
    this.world.dispose();
    this.pkGeo.dispose();
    this.bandGeo.dispose();
    this.bandGeo2.dispose();
    this.edgeGeo.dispose();
    this.renderer.dispose();
    c.remove();
    this.labels.destroy();
  }

  // ---------- packages

  private infoFor(jobId: string | null, key: string): PackageInfo {
    const known = jobId ? this.cb.describe(jobId) : undefined;
    return known ?? { title: 'Job posting', company: key, source: sourceOf(key), score: null };
  }

  private addPkg(key: string, jobId: string | null, info: PackageInfo, pos: THREE.Vector3): Pkg {
    const g = new THREE.Group();
    const body = new THREE.Mesh(
      this.pkGeo,
      this.world.mat('pkBody', 0xd9dce4, { r: 0.62, m: 0.05 }),
    );
    body.castShadow = true;
    body.receiveShadow = true;
    body.userData.pkgKey = key;
    const bandMat = this.toneMat('neutral');
    const band = new THREE.Mesh(this.bandGeo, bandMat);
    const band2 = new THREE.Mesh(this.bandGeo2, bandMat);
    g.add(body, band, band2);
    g.position.copy(pos);
    g.scale.setScalar(0.01);
    this.world.root.add(g);
    this.pickables.push(body);
    const p: Pkg = {
      key,
      jobId,
      info,
      seq: SEQ++,
      g,
      body,
      band,
      band2,
      tone: 'neutral',
      stage: 'intake',
      cell: null,
      cellKind: null,
      onBelt: false,
      path: null,
      s: 0,
      dir: new THREE.Vector2(),
      blocked: false,
      onArrive: null,
      dwell: 0,
      timer: null,
      steps: [],
      burning: false,
      awaitingStation: false,
      pass: false,
      blink: null,
      slot: null,
      spawnK: this.reduced ? 1 : 0,
      fade: null,
      label: null,
      chip: null,
      halo: null,
    };
    if (this.reduced) g.scale.setScalar(1);
    this.pkgs.push(p);
    this.byKey.set(key, p);
    if (jobId) this.bindJob(p, jobId);
    return p;
  }

  private bindJob(p: Pkg, jobId: string): void {
    p.jobId = jobId;
    this.byJob.set(jobId, p);
    const known = this.cb.describe(jobId);
    if (known && p.info.title === 'Job posting') p.info = known;
  }

  private removePkg(p: Pkg): void {
    this.world.root.remove(p.g);
    this.pickables = this.pickables.filter((x) => x !== p.body);
    this.labels.remove(p.label);
    this.labels.remove(p.chip);
    if (p.halo) p.halo.material.dispose();
    this.release(p);
    this.pkgs = this.pkgs.filter((x) => x !== p);
    this.detach(p);
    for (const m of this.machines) if (m.reveal?.p === p) m.reveal = null;
    if (this.byKey.get(p.key) === p) this.byKey.delete(p.key);
    if (p.jobId && this.byJob.get(p.jobId) === p) this.byJob.delete(p.jobId);
    if (this.analysisCur === p) this.analysisCur = null;
    if (this.hovered === p) {
      this.hovered = null;
      this.cb.onHover(null);
    }
    if (this.follow === p) this.follow = null;
    if (this.selected === p) {
      this.selected = null;
      this.setOutline();
    }
  }

  private spawnAtIntake(key: string, info: PackageInfo, source: SourceName | null): Pkg {
    const lane = SOURCE_LANES.find((l) => l.source === source) ?? SOURCE_LANES[0];
    const z = lane?.z ?? 0;
    const p = this.addPkg(key, null, info, new THREE.Vector3(-20.1, PK_Y, z));
    p.onBelt = true;
    this.go(p, [[-16.2, PK_Y, z]], () => {}, true);
    if (this.showLabels) {
      p.label = this.labels.add(
        this.labels.packageTitle(
          info.title,
          `${info.company}${info.source ? ` · ${sourceLabel(info.source)}` : ''}`,
        ),
        { obj: p.g, off: 0.75 },
      );
      p.label.top = false;
    }
    return p;
  }

  private spawnAt(
    key: string,
    jobId: string | null,
    at: [number, number, number],
    stage: Stage,
    onBelt: boolean,
  ): Pkg {
    const p = this.addPkg(key, jobId, this.infoFor(jobId, key), new THREE.Vector3(...at));
    p.stage = stage;
    p.onBelt = onBelt;
    return p;
  }

  private placeNew(key: string, jobId: string | null, kind: CellKind, info?: PackageInfo): void {
    const cell = this.freeCell(kind);
    if (!cell) return;
    const p = this.addPkg(
      key,
      jobId,
      info ?? this.infoFor(jobId, key),
      new THREE.Vector3(cell.x, cell.y, cell.z),
    );
    this.occupy(p, cell, kind);
    this.settleIn(p, kind);
    this.refreshChips();
  }

  private push(p: Pkg, step: Step): void {
    p.steps.push(step);
  }

  private toneMat(tone: Tone): THREE.MeshStandardMaterial {
    const hex = TONE_HEX[tone];
    return this.world.mat(`band-${tone}`, hex, { e: hex, ei: TONE_GLOW[tone], r: 0.5 });
  }

  private setTone(p: Pkg, tone: Tone): void {
    p.tone = tone;
    const m = this.toneMat(tone);
    p.band.material = m;
    p.band2.material = m;
    p.body.material =
      tone === 'rejected'
        ? this.world.mat('pkDim', 0x7b8294, { r: 0.8 })
        : this.world.mat('pkBody');
  }

  private settleIn(p: Pkg, kind: CellKind): void {
    p.onBelt = false;
    if (kind === 'incoming') {
      p.stage = 'intake';
      this.setTone(p, 'neutral');
    } else if (kind === 'queue') {
      p.stage = 'queue';
      this.setTone(p, 'neutral');
    } else if (kind === 'good') {
      p.stage = 'good';
      this.setTone(p, (p.info.score ?? 0) >= 90 ? 'strong' : 'good');
    } else if (kind === 'rejected') {
      p.stage = 'rejected';
      this.setTone(p, 'rejected');
    } else {
      p.stage = 'applications';
      this.setTone(p, 'applied');
    }
  }

  private cellsOf(kind: CellKind): Cell[] {
    return kind === 'incoming'
      ? this.world.incomingCells
      : kind === 'queue'
        ? this.world.queueCells
        : kind === 'good'
          ? this.world.goodSlots
          : kind === 'rejected'
            ? this.world.rejectedCells
            : this.world.dockCells;
  }

  /** A free cell, evicting a resting package when full: its job stays in the data, only the mesh goes. */
  private freeCell(kind: CellKind): Cell | null {
    const cells = this.cellsOf(kind);
    const free = cells.find((c) => c.taken === null);
    if (free) return free;
    if (kind === 'queue' || kind === 'incoming') return null;
    const resting = this.pkgs.filter((p) => p.cellKind === kind && !p.path && p.steps.length === 0);
    if (resting.length === 0) return null;
    const victim =
      kind === 'good'
        ? resting.reduce((a, b) => ((a.info.score ?? 0) <= (b.info.score ?? 0) ? a : b))
        : resting.reduce((a, b) => (a.seq <= b.seq ? a : b));
    const cell = victim.cell;
    if (kind === 'good') this.startVanish(victim, false);
    else this.removePkg(victim);
    return cell;
  }

  private lowestOnStand(): Pkg | null {
    return this.pkgs
      .filter((p) => p.cellKind === 'good' && !p.path && p.steps.length === 0)
      .reduce<Pkg | null>(
        (low, p) => (low && (low.info.score ?? 0) <= (p.info.score ?? 0) ? low : p),
        null,
      );
  }

  private fitsOnStand(score: number): boolean {
    if (this.world.goodSlots.some((c) => c.taken === null)) return true;
    const lowest = this.lowestOnStand();
    return lowest !== null && score > (lowest.info.score ?? 0);
  }

  private restock(): void {
    if (this.t < this.nextRelease) return;
    const job = this.goodJobs.find((j) => !this.byJob.has(j.id) && !this.byKey.has(j.postingKey));
    if (!job) return;
    const cell = this.world.goodSlots.find((c) => c.taken === null);
    if (!cell) {
      const lowest = this.lowestOnStand();
      if (lowest && (job.score?.score ?? 0) > (lowest.info.score ?? 0))
        this.startVanish(lowest, false);
      return;
    }
    this.nextRelease = this.t + 0.6;
    const p = this.addPkg(
      job.postingKey,
      job.id,
      infoOf(job),
      new THREE.Vector3(ROUTER_X, PK_Y, STORAGE_INSIDE_Z),
    );
    p.spawnK = 1;
    p.g.scale.setScalar(1);
    p.stage = 'routing';
    this.setTone(p, (p.info.score ?? 0) >= 90 ? 'strong' : 'good');
    this.occupy(p, cell, 'good');
    this.go(
      p,
      [
        [ROUTER_X, PK_Y, GOOD_BELT_Z],
        [cell.x, PK_Y, GOOD_BELT_Z],
        [cell.x, cell.y, GOOD_BELT_Z],
        [cell.x, cell.y, cell.z],
      ],
      () => {
        this.settleIn(p, 'good');
        this.refreshChips();
      },
      true,
    );
  }

  private occupy(p: Pkg, cell: Cell, kind: CellKind): void {
    this.release(p);
    cell.taken = p.key;
    p.cell = cell;
    p.cellKind = kind;
  }

  private release(p: Pkg): void {
    if (p.cell && p.cell.taken === p.key) p.cell.taken = null;
    p.cell = null;
    p.cellKind = null;
    if (p.chip) {
      this.labels.remove(p.chip);
      p.chip = null;
    }
    if (p.halo) {
      p.g.remove(p.halo);
      p.halo.material.dispose();
      p.halo = null;
    }
  }

  private go(p: Pkg, pts: Pt[], onArrive: () => void, onBelt = false): void {
    const raw = [
      p.g.position,
      ...pts.map((a) => (a instanceof THREE.Vector3 ? a : new THREE.Vector3(...a))),
    ].map((v): [number, number, number] => [v.x, v.y, v.z]);
    const P = filletPolyline(raw).map((v) => new THREE.Vector3(...v));
    const { cum, len } = pathMetrics(P.map((v): [number, number, number] => [v.x, v.y, v.z]));
    p.path = { P, cum, len };
    p.s = this.reduced ? len : 0;
    p.onBelt = onBelt;
    p.onArrive = onArrive;
  }

  /** Fades a package out and back in elsewhere, for the rare moves no belt can carry. */
  private teleport(p: Pkg, to: Pt, then: () => void): void {
    this.dropTitle(p);
    p.path = null;
    p.onArrive = null;
    p.onBelt = false;
    const at = to instanceof THREE.Vector3 ? to.clone() : new THREE.Vector3(...to);
    if (this.reduced) {
      p.g.position.copy(at);
      then();
      return;
    }
    p.blink = { t: 0, at, then };
  }

  private onMainBelt(p: Pkg): boolean {
    const cur = p.g.position;
    return p.onBelt && Math.abs(cur.z) < 0.1 && Math.abs(cur.y - PK_Y) < 0.05;
  }

  /** The belt point a shelf cell slides on and off from. */
  private beltBeside(cell: Cell, kind: CellKind): THREE.Vector3 {
    return kind === 'incoming'
      ? new THREE.Vector3(INTAKE_X, PK_Y, cell.z)
      : new THREE.Vector3(cell.x, PK_Y, 0);
  }

  /** Off a shelf onto the belt beside it; an upper-layer package steps down one layer. */
  private offShelf(p: Pkg): Pt[] {
    const cell = p.cell;
    const kind = p.cellKind;
    if (!cell || (kind !== 'queue' && kind !== 'incoming')) return [];
    const b = this.beltBeside(cell, kind);
    this.release(p);
    return cell.y > PK_Y + 0.1 ? [[b.x, cell.y, b.z], b] : [b];
  }

  private onShelf(cell: Cell, kind: CellKind): Pt[] {
    const b = this.beltBeside(cell, kind);
    const into: Pt = [cell.x, cell.y, cell.z];
    return cell.y > PK_Y + 0.1 ? [b, [b.x, cell.y, b.z], into] : [b, into];
  }

  private moveToCell(p: Pkg, kind: CellKind): void {
    const cell = p.cellKind === kind ? p.cell : this.freeCell(kind);
    if (!cell) {
      this.startVanish(p, false);
      return;
    }
    const done = () => {
      this.settleIn(p, kind);
      this.refreshChips();
    };
    const home =
      p.cell === cell && p.g.position.distanceTo(this.v3.set(cell.x, cell.y, cell.z)) < 0.05;
    this.occupy(p, cell, kind);
    if (home) done();
    else if (kind === 'queue' && this.onMainBelt(p) && p.g.position.x <= DISTRIBUTOR_X)
      this.go(p, this.onShelf(cell, kind), done, true);
    else this.teleport(p, [cell.x, cell.y, cell.z], done);
  }
  // ---------- steps

  private startStep(p: Pkg, step: Step): void {
    if (this.analysisCur === p && step.kind !== 'analysis') this.analysisCur = null;
    switch (step.kind) {
      case 'analysis':
        this.go(
          p,
          this.fromIntake(p, [ANALYSIS_X, PK_Y, 0]),
          () => {
            p.stage = 'analysis';
            this.analysisCur = p;
            this.setTone(p, 'analysis');
            if (p.label) p.label.el.style.opacity = '0';
            p.dwell = DWELL.analysis;
          },
          true,
        );
        return;
      case 'wait':
        this.go(
          p,
          this.fromIntake(p, [WAIT_X, PK_Y, 0]),
          () => {
            p.stage = 'waiting';
            this.setTone(p, 'neutral');
            if (p.label) p.label.el.style.opacity = '1';
            p.dwell = DWELL.wait;
          },
          true,
        );
        return;
      case 'queue':
        this.dropTitle(p);
        this.detach(p);
        this.moveToCell(p, 'queue');
        return;
      case 'scoring': {
        this.detach(p);
        const i = this.pickMachine(step.slot);
        p.slot = i;
        p.awaitingStation = true;
        this.machines[i]?.queue.push(p);
        return;
      }
      case 'route':
        this.startRoute(p, step.to, step.score);
        return;
      case 'reject': {
        // Prefiltered jobs still ride the belts: through a machine lane without stopping.
        this.dropTitle(p);
        if (p.cellKind === 'rejected') return;
        this.detach(p);
        p.pass = true;
        const i = this.pickMachine(undefined);
        p.slot = i;
        p.awaitingStation = true;
        this.machines[i]?.queue.push(p);
        p.steps.unshift({ kind: 'route', to: 'rejected', score: null });
        return;
      }
      case 'apply':
        this.startApply(p);
        return;
      case 'vanish':
        this.startVanish(p, step.drop);
        return;
      case 'burn':
        this.startBurn(p);
        return;
    }
  }

  private dropTitle(p: Pkg): void {
    this.labels.remove(p.label);
    p.label = null;
  }

  /** Path onto the main belt: off the intake shelf, or along the source lane. */
  private fromIntake(p: Pkg, end: Pt): Pt[] {
    const cur = p.g.position;
    if (p.cellKind === 'incoming') return [...this.offShelf(p), [INTAKE_X, PK_Y, 0], end];
    if (p.stage !== 'intake') return [end];
    const mx = laneMergeX(cur.z);
    return [[mx, PK_Y, cur.z], [mx, PK_Y, 0], end];
  }

  private detach(p: Pkg): void {
    for (const m of this.machines) {
      if (m.queue.includes(p)) m.queue = m.queue.filter((x) => x !== p);
      if (m.entering === p) m.entering = null;
      if (m.cur === p) m.cur = null;
    }
    p.slot = null;
    p.pass = false;
    p.awaitingStation = false;
  }

  /** The harness's slot when it names a machine we draw, else the least loaded one. */
  private pickMachine(slot: number | undefined): number {
    const n = this.machines.length;
    if (slot !== undefined && Number.isInteger(slot) && slot >= 0 && slot < n) return slot;
    const load = (m: Machine) => m.queue.length + (m.cur ? 1 : 0) + (m.entering ? 1 : 0);
    let best = 0;
    this.machines.forEach((m, i) => {
      const b = this.machines[best];
      if (b && load(m) < load(b)) best = i;
    });
    return best;
  }

  private dispatchScoring(): void {
    this.machines.forEach((m, i) => {
      if (m.entering || m.cur) return;
      const p = m.queue.shift();
      if (!p) return;
      m.entering = p;
      this.dropTitle(p);
      this.enterMachine(p, i);
    });
  }

  /** Off the queue shelf onto the main belt, then down the machine's own lane. */
  private enterMachine(p: Pkg, i: number): void {
    const m = this.machines[i];
    if (!m) return;
    const arrive = () => {
      if (m.entering === p && this.machines[i] === m) this.seat(p, m);
    };
    const shelved = p.cellKind === 'queue' || p.cellKind === 'incoming';
    if (shelved || (this.onMainBelt(p) && p.g.position.x <= DISTRIBUTOR_X)) {
      this.go(p, [...this.offShelf(p), ...m.w.entry], arrive, true);
      return;
    }
    this.release(p);
    this.teleport(p, [PRE_SCORING_X, PK_Y, 0], () => {
      p.onBelt = true;
      this.go(p, m.w.entry, arrive, true);
    });
  }

  private seat(p: Pkg, m: Machine): void {
    m.cur = p;
    m.entering = null;
    p.awaitingStation = false;
    p.stage = 'scoring';
    if (p.pass) {
      this.setTone(p, 'rejected');
      return;
    }
    this.setTone(p, 'scoring');
    p.dwell = DWELL.scoring;
    m.target.setHex(COLORS.scoring);
    m.reveal = null;
  }

  /** Belt points from a machine (or the main belt) to the router; null when off the belts. */
  private toRouter(p: Pkg, w: ScoringMachine | null): Pt[] | null {
    if (w) return w.exit;
    const x = p.g.position.x;
    if (!this.onMainBelt(p) || x > ROUTER_X) return null;
    return this.machines.length <= 1 || x >= COLLECTOR_X ? [] : null;
  }
  private startRoute(p: Pkg, to: 'good' | 'rejected', score: number | null): void {
    const hex = to === 'good' ? COLORS.good : COLORS.rejected;
    const m = p.slot === null ? undefined : this.machines[p.slot];
    const leave = () => {
      const seated = m !== undefined && m.cur === p && this.machines.includes(m);
      const head = this.toRouter(p, seated ? m.w : null);
      if (m?.reveal?.p === p) m.reveal.show = 1.6;
      this.detach(p);
      p.stage = 'routing';
      this.setTone(p, to === 'good' ? ((score ?? 0) >= 90 ? 'strong' : 'good') : 'rejected');
      this.routerState.gateGoal = to === 'good' ? -0.75 : 0.75;
      this.routerState.colGoal.setHex(hex);
      this.routerState.armK = 1;
      const kind: CellKind = to === 'good' ? 'good' : 'rejected';
      if (kind === 'good' && !this.fitsOnStand(score ?? 0)) {
        this.release(p);
        const into: Pt[] = [
          [ROUTER_X, PK_Y, 0],
          [ROUTER_X, PK_Y, STORAGE_INSIDE_Z],
        ];
        const store = () => this.removePkg(p);
        if (head) this.go(p, [...head, ...into], store, true);
        else
          this.teleport(p, [ROUTER_INLET_X, PK_Y, 0], () => {
            p.onBelt = true;
            this.go(p, into, store, true);
          });
        return;
      }
      const cell = this.freeCell(kind);
      if (!cell) {
        this.startVanish(p, false);
        return;
      }
      this.occupy(p, cell, kind);
      const x = cell.x;
      // Bins are entered over their wall: one layer up off the belt, across, then down.
      const over = Math.max(PK_Y + 0.68, cell.y);
      const pts: Pt[] =
        to === 'good'
          ? [
              [ROUTER_X, PK_Y, 0],
              [ROUTER_X, PK_Y, GOOD_BELT_Z],
              [x, PK_Y, GOOD_BELT_Z],
              [x, cell.y, GOOD_BELT_Z],
              [x, cell.y, cell.z],
            ]
          : [
              [ROUTER_X, PK_Y, 0],
              [ROUTER_X, PK_Y, REJECTED_BELT_Z],
              [x, PK_Y, REJECTED_BELT_Z],
              [x, over, REJECTED_BELT_Z],
              [x, over, cell.z],
              [x, cell.y, cell.z],
            ];
      const settle = () => {
        this.settleIn(p, kind);
        if (kind === 'rejected') p.g.rotation.y = rnd(-0.25, 0.25);
        this.refreshChips();
      };
      if (head) this.go(p, [...head, ...pts], settle, true);
      else
        this.teleport(p, [ROUTER_INLET_X, PK_Y, 0], () => {
          p.onBelt = true;
          this.go(p, pts, settle, true);
        });
    };
    if (p.stage === 'scoring' && m?.cur === p && !p.pass) {
      m.reveal = { p, score, to, t0: this.t, show: 99 };
      m.target.setHex(hex);
      p.timer = { t: this.reduced ? DWELL.reveal * 0.3 : DWELL.reveal, fn: leave };
    } else leave();
  }

  private startApply(p: Pkg): void {
    const from = p.cellKind;
    const cur = p.g.position.clone();
    const cell = this.freeCell('dock');
    if (!cell) return;
    this.occupy(p, cell, 'dock');
    this.dropTitle(p);
    this.setTone(p, 'applied');
    p.g.rotation.y = 0;
    const end: Pt = [cell.x, cell.y, cell.z];
    const done = () => {
      this.settleIn(p, 'dock');
      if (this.follow === p) this.follow = null;
    };
    const dock: Pt[] = [[DOCK_ENTRY_X, PK_Y, GOOD_BELT_Z], end];
    if (from === 'rejected') {
      this.teleport(p, [cur.x, PK_Y, REJECTED_BELT_Z], () => {
        p.onBelt = true;
        this.go(
          p,
          [[LOOP_X, PK_Y, REJECTED_BELT_Z], [LOOP_X, PK_Y, GOOD_BELT_Z], ...dock],
          done,
          true,
        );
      });
      this.refreshChips();
      return;
    }
    if (from !== 'good') {
      this.teleport(p, [LOOP_X, PK_Y, GOOD_BELT_Z], () => {
        p.onBelt = true;
        this.go(p, dock, done, true);
      });
      this.refreshChips();
      return;
    }
    this.go(
      p,
      [
        [cur.x, cur.y, GOOD_BELT_Z],
        [cur.x, PK_Y, GOOD_BELT_Z],
        [LOOP_X, PK_Y, GOOD_BELT_Z],
        ...dock,
      ],
      done,
    );
    this.refreshChips();
  }

  /** Puts every package with queued moves where its last queued move ends, with no travel. */
  private resync(): void {
    for (const p of this.pkgs.slice()) {
      const leave = p.timer?.fn;
      p.timer = null;
      leave?.();
      if (p.steps.length > 0) this.detach(p);
    }
    for (const p of this.pkgs.slice()) {
      if (p.fade || p.burning) this.removePkg(p);
      else if (p.steps.length > 0 || p.blink || (p.stage === 'intake' && !p.cell)) this.settle(p);
      else if (p.path) p.s = p.path.len;
    }
    for (const p of this.pkgs.slice()) if (p.fade) this.removePkg(p);
    this.refreshChips();
  }

  private settle(p: Pkg): void {
    if (p.burning) {
      this.removePkg(p);
      return;
    }
    const last = p.steps[p.steps.length - 1];
    p.steps = [];
    p.path = null;
    p.onArrive = null;
    p.timer = null;
    p.blink = null;
    p.dwell = 0;
    p.blocked = false;
    p.spawnK = 1;
    p.g.scale.setScalar(1);
    this.dropTitle(p);
    const entering = this.machines.find((m) => m.entering === p);
    this.detach(p);
    for (const m of this.machines) if (m.reveal?.p === p) m.reveal = null;
    if (this.analysisCur === p) this.analysisCur = null;

    const inside = (m: Machine): void => {
      this.release(p);
      p.g.position.set(m.w.x, PK_Y, m.w.z);
      p.onBelt = true;
      p.slot = this.machines.indexOf(m);
      this.seat(p, m);
    };
    const into = (kind: CellKind): void => {
      const stays = p.cellKind === kind;
      const fits = stays || kind !== 'good' || this.fitsOnStand(p.info.score ?? 0);
      const cell = stays ? p.cell : fits ? this.freeCell(kind) : null;
      if (!cell) {
        this.removePkg(p);
        return;
      }
      this.occupy(p, cell, kind);
      p.g.position.set(cell.x, cell.y, cell.z);
      this.settleIn(p, kind);
      if (kind === 'rejected') p.g.rotation.y = rnd(-0.25, 0.25);
    };
    if (!last) {
      if (p.cellKind) into(p.cellKind);
      else if (entering) inside(entering);
      else if (p.stage === 'intake') into('incoming');
      else if (p.stage === 'routing') this.removePkg(p);
      return;
    }
    switch (last.kind) {
      case 'vanish':
      case 'burn':
        this.removePkg(p);
        return;
      case 'route':
        into(last.to);
        return;
      case 'reject':
        into('rejected');
        return;
      case 'apply':
        into('dock');
        return;
      case 'queue':
        into('queue');
        return;
      case 'scoring': {
        const m = this.machines[this.pickMachine(last.slot)];
        if (!m || m.cur || m.entering) {
          into('queue');
          if (p.cell) p.steps = [last];
          return;
        }
        inside(m);
        return;
      }
      default:
        this.release(p);
        p.g.position.set(WAIT_X, PK_Y, 0);
        p.onBelt = true;
        p.stage = 'waiting';
        this.setTone(p, 'neutral');
    }
  }

  /** Rides the burn belt into the furnace mouth, then burns up. */
  private startBurn(p: Pkg): void {
    this.dropTitle(p);
    const cell = p.cell;
    const kind = p.cellKind;
    const mouth: Pt = [BURN_MOUTH_X + 0.35, PK_Y, BURN_Z];
    const ignite = () => {
      this.burnFlare = 1;
      this.puff();
      p.fade = { t: 0, drop: false };
    };
    this.release(p);
    this.detach(p);
    if (kind === 'good' && cell) {
      this.go(
        p,
        [
          [cell.x, RACK_CLEAR_Y, cell.z],
          [cell.x, RACK_CLEAR_Y, DISMISS_Z],
          [cell.x, PK_Y, DISMISS_Z],
          [DISMISS_EAST_X, PK_Y, DISMISS_Z],
          [DISMISS_EAST_X, PK_Y, DISMISS_TURN_Z],
          [DISMISS_MERGE_X, PK_Y, DISMISS_TURN_Z],
          [DISMISS_MERGE_X, PK_Y, BURN_Z],
          mouth,
        ],
        ignite,
        true,
      );
      return;
    }
    if (kind === 'rejected' && cell) {
      const over = Math.max(PK_Y + 0.68, cell.y);
      this.go(
        p,
        [[cell.x, over, cell.z], [cell.x, over, BURN_Z], [cell.x, PK_Y, BURN_Z], mouth],
        ignite,
        true,
      );
      return;
    }
    this.teleport(p, [14.2, PK_Y, BURN_Z], () => {
      p.onBelt = true;
      this.go(p, [mouth], ignite, true);
    });
  }

  private puff(): void {
    const free = this.world.incinerator.smoke.find((s) => s.age < 0);
    if (free) free.age = 0;
  }

  private animIncinerator(dt: number): void {
    const inc = this.world.incinerator;
    this.burnFlare = Math.max(0, this.burnFlare - dt * 0.9);
    const idle = 0.6 + Math.sin(this.t * 2.3) * 0.12;
    inc.ember.emissiveIntensity = idle + this.burnFlare * 3.2;
    (inc.glow.material as THREE.SpriteMaterial).opacity = 0.22 + this.burnFlare * 0.6;
    for (const s of inc.smoke) {
      if (s.age < 0) continue;
      s.age += dt;
      const k = s.age / 2.6;
      if (k >= 1) {
        s.age = -1;
        s.sprite.visible = false;
        continue;
      }
      s.sprite.visible = true;
      s.sprite.position.set(inc.chimney.x + k * 0.5, inc.chimney.y + k * 2.2, inc.chimney.z);
      const size = 0.5 + k * 1.6;
      s.sprite.scale.set(size, size, 1);
      (s.sprite.material as THREE.SpriteMaterial).opacity = (1 - k) * 0.45;
    }
    setText(this.stationLabels.incinerator.value, this.burnFlare > 0.05 ? 'Burning…' : 'Idle');
  }

  private startVanish(p: Pkg, drop: boolean): void {
    this.dropTitle(p);
    this.release(p);
    this.detach(p);
    p.path = null;
    p.onBelt = false;
    p.fade = { t: 0, drop };
    this.refreshChips();
  }

  private refreshChips(): void {
    const good = this.pkgs.filter((p) => p.cellKind === 'good' && p.stage === 'good');
    const top = good
      .slice()
      .sort((a, b) => (b.info.score ?? 0) - (a.info.score ?? 0))
      .slice(0, 3);
    for (const p of good) {
      if (p.info.score === null) continue;
      if (!p.chip) p.chip = this.labels.add(this.labels.chip(p.info.score), { obj: p.g, off: 0.5 });
      p.chip.top = top.includes(p);
      if (p.info.score >= 90 && !p.halo) {
        p.halo = this.world.glowSprite(COLORS.good, 1.8, 0.55);
        p.halo.position.y = 0.1;
        p.g.add(p.halo);
      }
    }
  }

  // ---------- frame

  private readonly loop = (): void => {
    if (this.dead) return;
    this.raf = requestAnimationFrame(this.loop);
    const now = performance.now();
    if (now - this.last < this.frameGap()) return;
    const dt = Math.min(MAX_STEP_S, (now - this.last) / 1000);
    this.last = now;
    this.t += dt;
    this.update(dt);
    this.frame(dt);
    this.doHover();
  };

  private frame(dt: number): void {
    this.updateCamera(dt);
    this.renderer.render(this.scene, this.cam);
    this.labels.update(this.cam, this.W, this.H, this.view.radius < 32, this.v3);
  }

  private frameGap(): number {
    const { view, goal } = this;
    const steering =
      this.drag !== null ||
      view.target.distanceTo(goal.target) > 0.01 ||
      Math.abs(view.radius - goal.radius) > 0.01 ||
      Math.abs(view.theta - goal.theta) > 0.001 ||
      Math.abs(view.phi - goal.phi) > 0.001;
    if (steering) return 0;
    return this.software ? SOFTWARE_FRAME_GAP_MS : FRAME_GAP_MS;
  }

  /** Bursts of events speed the floor up so the animation never lags far behind the pipeline. */
  private pressure(): number {
    let pending = 0;
    for (const m of this.machines) pending += m.queue.length;
    for (const p of this.pkgs) pending += p.steps.length;
    return 1 + Math.min(1, pending / 10);
  }

  private update(dt: number): void {
    const k = this.pressure();
    const sdt = dt * k;
    for (const tex of this.world.belts) tex.offset.x -= (SPEED * dt) / 0.7;
    this.updateBlocking();

    for (const p of this.pkgs.slice()) {
      if (p.spawnK < 1) {
        p.spawnK = Math.min(1, p.spawnK + dt * 2.5);
        p.g.scale.setScalar(ease(p.spawnK) * (this.hovered === p ? 1.1 : 1));
      }
      if (p.blink) {
        const b = p.blink;
        const before = b.t;
        b.t = Math.min(2, b.t + sdt / 0.3);
        if (before < 1 && b.t >= 1) p.g.position.copy(b.at);
        p.g.scale.setScalar(Math.max(0.01, b.t < 1 ? 1 - ease(b.t) : ease(b.t - 1)));
        if (b.t >= 2) {
          p.blink = null;
          p.g.scale.setScalar(1);
          b.then();
        }
        continue;
      }
      if (p.fade) {
        p.fade.t += this.reduced ? 1 : sdt / 0.6;
        const f = Math.min(1, p.fade.t);
        p.g.scale.setScalar(Math.max(0.01, 1 - ease(f)));
        if (p.fade.drop) {
          p.g.position.z += sdt * 2.2;
          p.g.position.y -= sdt * 1.5;
        }
        if (f >= 1) this.removePkg(p);
        continue;
      }
      if (p.path) {
        p.s = Math.min(p.path.len, p.s + (p.blocked ? 0 : SPEED * sdt));
        this.pointAt(p.path, p.s, p.g.position, p.dir);
        if (p.s >= p.path.len) {
          p.path = null;
          const done = p.onArrive;
          p.onArrive = null;
          done?.();
        }
        continue;
      }
      if (p.timer) {
        p.timer.t -= sdt;
        if (p.timer.t <= 0) {
          const fn = p.timer.fn;
          p.timer = null;
          fn();
        }
        continue;
      }
      if (p.awaitingStation) continue;
      if (p.dwell > 0) {
        p.dwell -= this.reduced ? sdt * 3 : sdt;
        continue;
      }
      if (p.steps.length > MAX_PENDING_MOVES) {
        this.settle(p);
        continue;
      }
      const next = p.steps.shift();
      if (next) this.startStep(p, next);
    }
    this.dispatchScoring();
    this.restock();
    this.animStations(dt);
  }

  private updateBlocking(): void {
    const belt = this.pkgs.filter((p) => p.onBelt && !p.fade);
    for (const p of belt) {
      p.blocked = false;
      if (!p.path) continue;
      const len = Math.hypot(p.dir.x, p.dir.y) || 1;
      for (const o of belt) {
        if (o === p) continue;
        const moving = o.path !== null;
        if (moving && o.seq > p.seq && !(o.blocked && o.dir.x * p.dir.x + o.dir.y * p.dir.y > 0.5))
          continue;
        const ox = o.g.position.x - p.g.position.x;
        const oz = o.g.position.z - p.g.position.z;
        const d = Math.hypot(ox, oz);
        if (
          d < 1.12 &&
          Math.abs(o.g.position.y - p.g.position.y) < 0.5 &&
          (ox * p.dir.x + oz * p.dir.y) / len > 0.3 * d
        ) {
          p.blocked = true;
          break;
        }
      }
    }
  }

  private pointAt(path: Path, s: number, out: THREE.Vector3, dir: THREE.Vector2): void {
    const { P, cum } = path;
    let i = 1;
    while (i < cum.length - 1 && (cum[i] ?? 0) < s) i++;
    const a = P[i - 1];
    const b = P[i];
    if (!a || !b) {
      if (a) out.copy(a);
      return;
    }
    const c0 = cum[i - 1] ?? 0;
    const seg = (cum[i] ?? 0) - c0 || 1;
    out.lerpVectors(a, b, clamp((s - c0) / seg, 0, 1));
    dir.set(b.x - a.x, b.z - a.z);
  }

  private animStations(dt: number): void {
    const t = this.t;
    const A = this.world.analysis;
    const R = this.world.router;
    const rs = this.routerState;
    this.act.analysis += ((this.analysisCur ? 1 : 0) - this.act.analysis) * Math.min(1, dt * 5);
    const aa = this.act.analysis;
    A.beam.material.opacity = aa * 0.55;
    A.beam.position.x = Math.sin(t * 3.2) * 1.3;
    A.led.emissiveIntensity = 0.4 + aa * (1 + Math.sin(t * 10) * 0.5);
    A.arm.rotation.y = Math.sin(t * 0.8) * 0.8 + aa * Math.sin(t * 4) * 0.4;
    A.lamp.material.emissiveIntensity = 0.6 + aa * 1.5;
    A.pts.material.opacity = 0.08 + aa * 0.7;
    const pa = A.pts.geometry.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < pa.count; i++) {
      let y = pa.getY(i) + dt * (A.speeds[i] ?? 0.5) * (0.3 + aa * 1.6);
      if (y > 2.5) y = 0.4;
      pa.setY(i, y);
    }
    pa.needsUpdate = true;
    setText(this.stationLabels.analysis.value, this.analysisCur ? 'Fetching details…' : 'Idle');

    this.animIncinerator(dt);
    for (const m of this.machines) this.animMachine(m, dt);
    const group = this.scoringGroup;
    if (group) {
      const scoring = this.machines.filter((m) => m.cur).length;
      const busy = this.machines.some((m) => m.entering || m.queue.length > 0);
      setText(
        group.value,
        scoring > 0
          ? `${scoring} scoring`
          : busy
            ? 'Loading…'
            : this.scoringPaused
              ? 'Idle'
              : 'Waiting',
      );
      group.sub.style.display = this.scoringPaused ? '' : 'none';
    }

    rs.gateA += (rs.gateGoal - rs.gateA) * Math.min(1, dt * 8);
    R.gate.rotation.y = rs.gateA;
    rs.col.lerp(rs.colGoal, Math.min(1, dt * 5));
    R.ringM.color.copy(rs.col);
    R.ringM.emissive.copy(rs.col);
    R.beaconM.color.copy(rs.col);
    R.beaconM.emissive.copy(rs.col);
    R.halo.material.color.copy(rs.col);
    rs.armK = Math.max(0, rs.armK - dt * 1.2);
    R.arm.rotation.y =
      Math.sin(t * 0.6) * 0.4 + Math.sin(rs.armK * Math.PI) * (rs.gateGoal > 0 ? 0.9 : -0.9);
    this.world.dockLight.emissiveIntensity = 0.6 + Math.sin(t * 2.4) * 0.3;

    let arriving = 0;
    for (const p of this.pkgs)
      if (p.stage === 'intake' || p.stage === 'analysis' || p.stage === 'waiting') arriving++;
    setText(this.stationLabels.incoming.value, arriving === 0 ? 'Idle' : `${arriving} arriving`);
  }

  private animMachine(m: Machine, dt: number): void {
    const t = this.t;
    const S = m.w;
    const showing = m.cur !== null || (m.reveal !== null && m.reveal.show > 0);
    m.act += ((showing ? 1 : 0) - m.act) * Math.min(1, dt * 5);
    const idle = !showing && !m.entering;
    m.dim += ((this.scoringPaused && idle ? 1 : 0) - m.dim) * Math.min(1, dt * 4);
    const sa = m.act;
    const lit = 1 - m.dim;
    S.ring.rotation.z += dt * (0.6 * lit + 0.1 + sa * 2.5);
    S.ring2.rotation.z -= dt * (0.9 * lit + 0.1 + sa * 3);
    S.ring.position.y = 2.55 + Math.sin(t * 2) * 0.05 * lit;
    m.color.lerp(m.target, Math.min(1, dt * 4));
    S.ringMat.color.copy(m.color);
    S.ringMat.emissive.copy(m.color);
    S.ringMat.emissiveIntensity = 0.12 + 0.98 * lit;
    S.cone.material.color.copy(m.color);
    S.cone.material.opacity = (0.05 + sa * 0.16) * lit;
    S.pts.material.color.copy(m.color);
    S.pts.material.opacity = (0.2 + sa * 0.7) * lit;
    const sp = S.pts.geometry.attributes.position as THREE.BufferAttribute;
    for (let i = 0; i < sp.count; i++) {
      const a = t * (1 + (i % 5) * 0.2) + i * 0.6;
      const r = 0.5 + (i % 7) * 0.12;
      sp.setXYZ(i, Math.cos(a) * r, 0.8 + ((t * 0.5 + i * 0.13) % 2), Math.sin(a) * r);
    }
    sp.needsUpdate = true;
    this.renderScorePanel(m, dt);
  }

  private renderChip(m: Machine, dt: number): void {
    const chip = m.label.value;
    const rv = m.reveal;
    if (rv && rv.show > 0) {
      if (rv.show < 99) rv.show -= dt;
      const k = clamp((this.t - rv.t0) / (DWELL.reveal * 0.85), 0, 1);
      const shown =
        rv.score === null ? '—' : `${Math.round(rv.score * (this.reduced ? 1 : ease(k)))}%`;
      setText(chip, `#${m.no} ${shown}`);
      chip.style.color = k >= 1 ? (rv.to === 'good' ? '#34D399' : '#F87171') : '#C4B5FD';
      if (rv.show <= 0) {
        m.reveal = null;
        m.target.setHex(COLORS.scoring);
      }
      return;
    }
    setText(chip, m.cur ? `#${m.no} …` : `#${m.no}`);
    const idle = !m.cur && !m.entering && m.queue.length === 0;
    chip.style.color = this.scoringPaused && idle ? '#8B93A7' : '#C4B5FD';
  }

  private renderScorePanel(m: Machine, dt: number): void {
    const panel = m.panel;
    if (!panel) {
      this.renderChip(m, dt);
      return;
    }
    const stationLabel = m.label.label.el;
    const rv = m.reveal;
    if (rv && rv.show > 0) {
      if (rv.show < 99) rv.show -= dt;
      const k = clamp((this.t - rv.t0) / (DWELL.reveal * 0.85), 0, 1);
      const final = rv.score;
      setText(
        panel.score,
        final === null ? '—' : `${Math.round(final * (this.reduced ? 1 : ease(k)))}%`,
      );
      panel.score.style.color = k >= 1 ? (rv.to === 'good' ? '#34D399' : '#F87171') : '#C4B5FD';
      setText(panel.title, rv.p.info.title);
      setText(panel.verdict, rv.to === 'good' ? 'Passed → Good Jobs' : 'Rejected → bin');
      panel.label.el.style.opacity = '1';
      stationLabel.style.opacity = '0';
      if (rv.show <= 0) {
        m.reveal = null;
        m.target.setHex(COLORS.scoring);
      }
      return;
    }
    if (m.cur) {
      setText(panel.score, '…');
      panel.score.style.color = '#C4B5FD';
      setText(panel.title, m.cur.info.title);
      setText(panel.verdict, 'Scoring');
      panel.label.el.style.opacity = '1';
      stationLabel.style.opacity = '0';
      setText(m.label.value, 'Scoring…');
      return;
    }
    panel.label.el.style.opacity = '0';
    stationLabel.style.opacity = '1';
    const busy = m.queue.length > 0 || m.entering !== null;
    const paused = this.scoringPaused && !busy;
    setText(m.label.value, busy ? 'Loading…' : paused ? 'Idle' : 'Waiting');
    if (m.label.sub) m.label.sub.style.display = paused ? '' : 'none';
  }
  private updateCamera(dt: number): void {
    const v = this.view;
    const g = this.goal;
    const k = this.reduced ? 1 : 1 - Math.exp(-dt * 5);
    if (this.follow?.g.parent)
      g.target.lerp(
        this.v3.copy(this.follow.g.position).setY(0),
        Math.min(1, this.reduced ? 1 : dt * 6),
      );
    v.target.lerp(g.target, k);
    v.radius += (g.radius - v.radius) * k;
    v.theta += (g.theta - v.theta) * k;
    v.phi += (g.phi - v.phi) * k;
    const s = Math.sin(v.phi);
    this.cam.position.set(
      v.target.x + v.radius * s * Math.sin(v.theta),
      v.target.y + v.radius * Math.cos(v.phi),
      v.target.z + v.radius * s * Math.cos(v.theta),
    );
    this.cam.lookAt(v.target);
  }

  private resize(): void {
    const w = this.el.clientWidth || 1;
    const h = this.el.clientHeight || 1;
    this.renderer.setSize(w, h, false);
    this.cam.aspect = w / h;
    this.cam.updateProjectionMatrix();
    this.W = w;
    this.H = h;
    const r = clamp(
      ((25.5 + EAST / 2) / (Math.tan((15 * Math.PI) / 180) * this.cam.aspect)) * 1.05,
      44,
      110,
    );
    const was = this.home.radius;
    this.home.radius = r;
    if (Math.abs(this.goal.radius - was) < 0.5) this.goal.radius = r;
  }

  // ---------- labels + input

  private buildLabels(minimumScore: number): void {
    const f = (k: FactoryStation) => () => this.focusStation(k);
    const station = (
      key: FactoryStation,
      kick: string,
      color: string,
      value: string,
      dot: boolean,
      pos: THREE.Vector3,
      css?: string,
    ) => {
      const view = this.labels.station(kick, color, value, dot);
      const label = this.labels.add(view.root, { pos }, { onClick: f(key), css });
      label.avoid = true;
      return { label, value: view.value, sub: view.sub };
    };
    for (const lane of SOURCE_LANES) {
      const el = this.labels.source(lane.label, `#${lane.color.toString(16).padStart(6, '0')}`);
      this.sourceLabels.set(lane.source, el);
      // Past the lane's turn, so the left HUD panels never cover it.
      el.title = `${lane.label} search settings`;
      this.labels.add(
        el,
        { pos: new THREE.Vector3(-13.6, 1.2, lane.z) },
        { css: 'padding:6px;margin-top:6px;', onClick: () => this.cb.onSource(lane.source) },
      );
    }
    this.stationLabels = {
      incoming: station(
        'incoming',
        'Incoming',
        '#94A3B8',
        'Idle',
        true,
        new THREE.Vector3(-11, 0.3, 2.2),
        'margin-top:70px;',
      ),
      queue: station(
        'queue',
        'Queue',
        '#94A3B8',
        '0 queued',
        false,
        new THREE.Vector3(-2.4, 2.2, -2.6),
      ),
      analysis: station(
        'analysis',
        'Analysis',
        '#38BDF8',
        'Idle',
        true,
        new THREE.Vector3(ANALYSIS_X, 3.3, 0),
      ),
      router: station(
        'router',
        'Router',
        '#CBD5E1',
        `≥ ${minimumScore} → Good`,
        false,
        new THREE.Vector3(ROUTER_X + 1, 0.5, 2.4),
      ),
      good: station(
        'good',
        'Good Jobs',
        '#34D399',
        '0 opportunities',
        true,
        new THREE.Vector3(12.2 + EAST, 2.3, -8.6),
      ),
      storage: station(
        'good',
        'Storage',
        '#34D399',
        'Empty',
        false,
        new THREE.Vector3(ROUTER_X, 2.6, -8.6),
      ),
      rejected: station(
        'rejected',
        'Rejected',
        '#94A3B8',
        '0 jobs',
        false,
        new THREE.Vector3(12.4 + EAST, 1.2, 9.6),
      ),
      incinerator: station(
        'incinerator',
        'Incinerator',
        '#FB923C',
        'Idle',
        true,
        new THREE.Vector3(BURN_MOUTH_X + 1.4, 3.7, BURN_Z + 0.6),
      ),
      applications: station(
        'applications',
        'Applications',
        '#38BDF8',
        '0 today',
        true,
        new THREE.Vector3(20.6 + EAST, 0.3, -1.6),
        'margin-top:84px;',
      ),
    };
    this.stationLabels.applications.sub.style.display = '';
    this.burnAllEl = this.labels.action('Burn all rejected', '#FB923C');
    this.labels.add(
      this.burnAllEl,
      { pos: new THREE.Vector3(BURN_MOUTH_X + 1.4, 0.1, BURN_Z + 2.1) },
      { onClick: () => this.cb.onBurnAll() },
    );
  }

  /** A lone machine keeps the full station label and panel; a group shares one label. */
  private buildMachine(w: ScoringMachine, i: number, n: number): Machine {
    const onClick = () => this.focusStation('scoring');
    let label: Machine['label'];
    let panel: Machine['panel'] = null;
    if (n === 1) {
      const view = this.labels.station('AI Scoring', '#A78BFA', 'Waiting', true);
      view.sub.style.color = '#F5B84B';
      view.sub.textContent = 'Paused';
      const pos = new THREE.Vector3(w.x, 3.6, w.z);
      label = { label: this.labels.add(view.root, { pos }, { onClick }), ...view };
      const sp = this.labels.scorePanel();
      panel = {
        // Offset right so the panel clears the Queue label.
        label: this.labels.add(
          sp.root,
          { pos: new THREE.Vector3(w.x + 1.6, 4.4, w.z) },
          { css: 'transition:opacity .25s;opacity:0;' },
        ),
        score: sp.score,
        title: sp.title,
        verdict: sp.verdict,
      };
    } else {
      const chip = this.labels.machineChip(`#${i + 1}`);
      const pos = new THREE.Vector3(w.x, 3.4 * w.scale + 0.35, w.z);
      label = { label: this.labels.add(chip, { pos }, { onClick }), value: chip, sub: null };
    }
    return {
      w,
      queue: [],
      entering: null,
      cur: null,
      reveal: null,
      color: new THREE.Color(COLORS.scoring),
      target: new THREE.Color(COLORS.scoring),
      act: 0,
      dim: 0,
      no: i + 1,
      label,
      panel,
    };
  }

  /** Sits behind and right of the group, clear of the Queue label and the machine chips. */
  private buildScoringGroup(built: ScoringMachine[]): StationView {
    const xs = built.map((w) => w.x);
    const scale = built[0]?.scale ?? 1;
    const x = (Math.min(...xs) + Math.max(...xs)) / 2 + 1.4;
    const z = Math.min(...built.map((w) => w.z)) - 1.3 * scale;
    const view = this.labels.station(`AI Scoring · ${built.length}`, '#A78BFA', 'Waiting', true);
    view.sub.style.color = '#F5B84B';
    view.sub.textContent = 'Paused';
    const label = this.labels.add(
      view.root,
      { pos: new THREE.Vector3(x, 3.6 * scale + 2.2, z) },
      { onClick: () => this.focusStation('scoring') },
    );
    return { label, value: view.value, sub: view.sub };
  }
  private setOutline(): void {
    this.selLine.removeFromParent();
    if (this.selected) this.selected.g.add(this.selLine);
    this.hovLine.removeFromParent();
    if (this.hovered && this.hovered !== this.selected) this.hovered.g.add(this.hovLine);
  }

  private readonly onDown = (e: PointerEvent): void => {
    this.drag = { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, moved: false };
    this.renderer.domElement.setPointerCapture(e.pointerId);
  };

  private readonly onMove = (e: PointerEvent): void => {
    const c = this.renderer.domElement;
    const r = c.getBoundingClientRect();
    this.mouse.set(
      ((e.clientX - r.left) / r.width) * 2 - 1,
      -((e.clientY - r.top) / r.height) * 2 + 1,
    );
    this.mx = e.clientX - r.left;
    this.my = e.clientY - r.top;
    this.mouseIn = true;
    this.hoverDirty = true;
    const d = this.drag;
    if (!d) return;
    const dx = e.clientX - d.x;
    const dy = e.clientY - d.y;
    d.x = e.clientX;
    d.y = e.clientY;
    if (Math.hypot(e.clientX - d.sx, e.clientY - d.sy) > 5) d.moved = true;
    if (d.moved) {
      this.goal.theta = clamp(
        this.goal.theta - dx * 0.004,
        this.home.theta - 0.6,
        this.home.theta + 0.6,
      );
      this.goal.phi = clamp(this.goal.phi - dy * 0.003, 0.5, 1.15);
      c.style.cursor = 'grabbing';
    }
  };

  private readonly onUp = (): void => {
    const d = this.drag;
    this.drag = null;
    this.renderer.domElement.style.cursor = '';
    if (d && !d.moved) this.click();
  };

  private readonly onLeave = (): void => {
    this.mouseIn = false;
    this.hoverDirty = true;
  };

  private readonly onWheel = (e: WheelEvent): void => {
    e.preventDefault();
    this.goal.radius = clamp(
      this.goal.radius * (1 + e.deltaY * 0.0012),
      11,
      this.home.radius * 1.3,
    );
  };

  /** Hidden tabs stop animating while events keep queueing; on return, jump instead of replaying. */
  private readonly onVisibility = (): void => {
    if (document.hidden) return;
    this.last = performance.now();
    this.resync();
  };

  private bind(): void {
    document.addEventListener('visibilitychange', this.onVisibility);
    const c = this.renderer.domElement;
    c.addEventListener('pointerdown', this.onDown);
    c.addEventListener('pointermove', this.onMove);
    c.addEventListener('pointerup', this.onUp);
    c.addEventListener('pointerleave', this.onLeave);
    c.addEventListener('wheel', this.onWheel, { passive: false });
  }

  private pick(): { pkg: Pkg } | { station: FactoryStation } | null {
    this.ray.setFromCamera(this.mouse, this.cam);
    const h = this.ray.intersectObjects(this.pickables, false)[0];
    if (!h) return null;
    const key = h.object.userData.pkgKey as string | undefined;
    if (key) {
      const pkg = this.byKey.get(key);
      return pkg ? { pkg } : null;
    }
    const station = h.object.userData.station as FactoryStation | undefined;
    return station ? { station } : null;
  }

  private click(): void {
    const h = this.pick();
    if (h && 'pkg' in h) {
      this.cb.onSelect({ key: h.pkg.key, jobId: h.pkg.jobId });
      this.selected = h.pkg;
      this.follow = h.pkg;
      this.goal.radius = Math.min(this.goal.radius, 20);
      this.setOutline();
    } else if (h && 'station' in h) this.focusStation(h.station);
    else {
      this.cb.onSelect(null);
      this.clearSelection();
    }
  }

  private doHover(): void {
    if (!this.hoverDirty && !this.hovered?.path) return;
    this.hoverDirty = false;
    const h = this.mouseIn && !this.drag ? this.pick() : null;
    const p = h && 'pkg' in h ? h.pkg : null;
    this.renderer.domElement.style.cursor = this.drag?.moved ? 'grabbing' : h ? 'pointer' : '';
    if (p !== this.hovered) {
      if (this.hovered && this.hovered.spawnK >= 1) this.hovered.g.scale.setScalar(1);
      this.hovered = p;
      if (p && p.spawnK >= 1) p.g.scale.setScalar(1.1);
      this.setOutline();
    }
    this.cb.onHover(p ? { key: p.key, jobId: p.jobId, x: this.mx, y: this.my } : null);
  }
}

function infoOf(job: FactoryJob): PackageInfo {
  return {
    title: job.title,
    company: job.company,
    source: job.source,
    score: job.score?.score ?? null,
  };
}

function sourceOf(key: string): SourceName | null {
  const prefix = key.split(':')[0];
  return SOURCE_LANES.find((l) => l.source === prefix)?.source ?? null;
}

function sourceLabel(source: SourceName): string {
  return SOURCE_LANES.find((l) => l.source === source)?.label ?? source;
}

function setText(el: HTMLElement, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

export type { FactoryArea };
