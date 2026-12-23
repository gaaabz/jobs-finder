import * as THREE from 'three';
import { densify, nearestOnPath, type Pt3, pathMetrics } from './belt-path';
import { type BeltPiece, beltPieces, CHEVRON_PITCH } from './belts';
import {
  ANALYSIS_X,
  BURN_MOUTH_X,
  BURN_Z,
  COLORS,
  EAST,
  type FactoryStation,
  type MachineSpot,
  PK_Y,
  ROUTER_X,
  rnd,
  SOURCE_LANES,
  STORAGE_DOOR_Z,
  scoringLayout,
} from './layout';

export interface Cell {
  x: number;
  y: number;
  z: number;
  /** postingKey of the package resting here. */
  taken: string | null;
}

export interface ScoringMachine extends MachineSpot {
  g: THREE.Group;
  ring: THREE.Mesh;
  ring2: THREE.Mesh;
  ringMat: THREE.MeshStandardMaterial;
  cone: THREE.Mesh<THREE.CylinderGeometry, THREE.MeshBasicMaterial>;
  pts: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
  hits: THREE.Object3D[];
}

interface MatOptions {
  r?: number;
  m?: number;
  e?: number;
  ei?: number;
}

export class World {
  readonly root = new THREE.Group();
  readonly pickables: THREE.Object3D[] = [];
  readonly belts: THREE.Texture[] = [];
  readonly goodSlots: Cell[] = [];
  readonly rejectedCells: Cell[] = [];
  readonly dockCells: Cell[] = [];
  readonly queueCells: Cell[] = [];
  readonly incomingCells: Cell[] = [];
  scoringMachines: ScoringMachine[] = [];
  /** Belts and machines rebuilt with the scoring concurrency. */
  private scoringParts: { g: THREE.Object3D }[] = [];
  private scoringOwned: { dispose(): void }[] = [];
  private readonly mats = new Map<string, THREE.MeshStandardMaterial>();
  private readonly disposables: { dispose(): void }[] = [];
  private sink = this.disposables;
  /** Default parent for built meshes; the east group while building the stations it holds. */
  private base: THREE.Object3D = this.root;
  private beltTex!: THREE.CanvasTexture;
  glowTex!: THREE.CanvasTexture;
  incinerator!: {
    ember: THREE.MeshStandardMaterial;
    glow: THREE.Sprite;
    smoke: { sprite: THREE.Sprite; age: number }[];
    chimney: THREE.Vector3;
  };

  analysis!: {
    led: THREE.MeshStandardMaterial;
    beam: THREE.Mesh<THREE.BoxGeometry, THREE.MeshBasicMaterial>;
    arm: THREE.Group;
    lamp: THREE.Mesh<THREE.SphereGeometry, THREE.MeshStandardMaterial>;
    pts: THREE.Points<THREE.BufferGeometry, THREE.PointsMaterial>;
    speeds: number[];
  };
  router!: {
    gate: THREE.Group;
    ringM: THREE.MeshStandardMaterial;
    beaconM: THREE.MeshStandardMaterial;
    halo: THREE.Sprite;
    arm: THREE.Group;
  };
  dockLight!: THREE.MeshStandardMaterial;

  constructor(readonly scene: THREE.Scene) {
    scene.add(this.root);
    this.buildLights();
    this.buildTextures();
    this.buildGround();
    this.buildSources();
    this.buildQueue();
    this.buildAnalysis();
    this.buildRouter();
    this.buildIncinerator();
    const east = new THREE.Group();
    east.position.x = EAST;
    this.root.add(east);
    this.base = east;
    this.buildGood();
    this.buildStorage();
    this.buildRejected();
    this.buildApps();
    this.base = this.root;
  }

  mat(key: string, color?: number, o: MatOptions = {}): THREE.MeshStandardMaterial {
    const cached = this.mats.get(key);
    if (cached) return cached;
    const m = new THREE.MeshStandardMaterial({
      color: color ?? 0xffffff,
      roughness: o.r ?? 0.72,
      metalness: o.m ?? 0.15,
      emissive: o.e ?? 0,
      emissiveIntensity: o.ei ?? 1,
    });
    this.mats.set(key, m);
    return m;
  }

  private own<T extends { dispose(): void }>(thing: T): T {
    this.sink.push(thing);
    return thing;
  }

  box(
    w: number,
    h: number,
    d: number,
    m: THREE.Material,
    x: number,
    y: number,
    z: number,
    parent?: THREE.Object3D,
    shadow = true,
  ): THREE.Mesh {
    const mesh = new THREE.Mesh(this.own(new THREE.BoxGeometry(w, h, d)), m);
    mesh.position.set(x, y, z);
    mesh.castShadow = shadow;
    mesh.receiveShadow = true;
    (parent ?? this.base).add(mesh);
    return mesh;
  }

  private cyl(
    rt: number,
    rb: number,
    h: number,
    m: THREE.Material,
    x: number,
    y: number,
    z: number,
    parent?: THREE.Object3D,
    seg = 24,
  ): THREE.Mesh {
    const mesh = new THREE.Mesh(this.own(new THREE.CylinderGeometry(rt, rb, h, seg)), m);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    (parent ?? this.root).add(mesh);
    return mesh;
  }

  private rr(w: number, h: number, r: number): THREE.Shape {
    const s = new THREE.Shape();
    const x = -w / 2;
    const y = -h / 2;
    s.moveTo(x + r, y);
    s.lineTo(x + w - r, y);
    s.quadraticCurveTo(x + w, y, x + w, y + r);
    s.lineTo(x + w, y + h - r);
    s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    s.lineTo(x + r, y + h);
    s.quadraticCurveTo(x, y + h, x, y + h - r);
    s.lineTo(x, y + r);
    s.quadraticCurveTo(x, y, x + r, y);
    return s;
  }

  private pad(
    cx: number,
    cz: number,
    w: number,
    d: number,
    color: number,
    edge: number,
    edgeOp = 0.55,
  ): THREE.Mesh {
    const sh = this.rr(w, d, 0.5);
    const g = this.own(new THREE.ShapeGeometry(sh, 8));
    g.rotateX(-Math.PI / 2);
    const m = new THREE.Mesh(
      g,
      this.own(new THREE.MeshStandardMaterial({ color, roughness: 0.9, metalness: 0 })),
    );
    m.position.set(cx, 0.005, cz);
    m.receiveShadow = true;
    this.root.add(m);
    const pts = sh.getPoints(8).map((p) => new THREE.Vector3(p.x, 0, -p.y));
    const line = new THREE.LineLoop(
      this.own(new THREE.BufferGeometry().setFromPoints(pts)),
      this.own(new THREE.LineBasicMaterial({ color: edge, transparent: true, opacity: edgeOp })),
    );
    line.position.set(cx, 0.017, cz);
    this.root.add(line);
    return m;
  }

  glowSprite(color: number, size: number, op = 0.8): THREE.Sprite {
    const s = new THREE.Sprite(
      new THREE.SpriteMaterial({
        map: this.glowTex,
        color,
        transparent: true,
        opacity: op,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    s.scale.set(size, size, 1);
    return s;
  }

  private hit(mesh: THREE.Object3D, station: FactoryStation): void {
    mesh.userData.station = station;
    this.pickables.push(mesh);
  }

  private buildLights(): void {
    this.scene.add(new THREE.HemisphereLight(0xd6e2ff, 0x1a2238, 1.5));
    this.scene.add(new THREE.AmbientLight(0x8090b0, 0.45));
    const d = new THREE.DirectionalLight(0xfff4e6, 2.3);
    d.position.set(-14 + EAST / 2, 34, 20);
    d.castShadow = true;
    d.shadow.mapSize.set(2048, 2048);
    const c = d.shadow.camera;
    c.left = -34;
    c.right = 34;
    c.top = 22;
    c.bottom = -22;
    c.near = 5;
    c.far = 90;
    d.shadow.bias = -0.0004;
    d.shadow.radius = 4;
    d.target.position.set(2 + EAST / 2, 0, 0);
    this.scene.add(d, d.target);
    const rim = new THREE.DirectionalLight(0x7aa2ff, 0.35);
    rim.position.set(20, 12, -24);
    this.scene.add(rim);
  }

  private buildTextures(): void {
    const c = document.createElement('canvas');
    c.width = 64;
    c.height = 64;
    const g = c.getContext('2d');
    if (g) {
      g.fillStyle = '#1e2740';
      g.fillRect(0, 0, 64, 64);
      g.strokeStyle = '#34426a';
      g.lineWidth = 6;
      g.beginPath();
      g.moveTo(18, 10);
      g.lineTo(40, 32);
      g.lineTo(18, 54);
      g.stroke();
      g.fillStyle = '#0f1422';
      g.fillRect(0, 0, 64, 4);
      g.fillRect(0, 60, 64, 4);
    }
    this.beltTex = this.own(new THREE.CanvasTexture(c));
    this.beltTex.wrapS = this.beltTex.wrapT = THREE.RepeatWrapping;
    this.beltTex.colorSpace = THREE.SRGBColorSpace;
    this.belts.push(this.beltTex);
    const c2 = document.createElement('canvas');
    c2.width = c2.height = 64;
    const g2 = c2.getContext('2d');
    if (g2) {
      const gr = g2.createRadialGradient(32, 32, 0, 32, 32, 32);
      gr.addColorStop(0, 'rgba(255,255,255,1)');
      gr.addColorStop(0.35, 'rgba(255,255,255,.35)');
      gr.addColorStop(1, 'rgba(255,255,255,0)');
      g2.fillStyle = gr;
      g2.fillRect(0, 0, 64, 64);
    }
    this.glowTex = this.own(new THREE.CanvasTexture(c2));
  }

  private buildGround(): void {
    const ground = new THREE.Mesh(
      this.own(new THREE.PlaneGeometry(400, 400)),
      this.own(new THREE.MeshStandardMaterial({ color: COLORS.ground, roughness: 1 })),
    );
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.62;
    ground.receiveShadow = true;
    this.scene.add(ground);
    const grid = new THREE.GridHelper(160, 80, 0x1a2338, 0x141b2d);
    grid.position.y = -0.6;
    const gm = grid.material as THREE.Material;
    gm.transparent = true;
    gm.opacity = 0.5;
    this.scene.add(grid);
    const pg = this.own(
      new THREE.ExtrudeGeometry(this.rr(49 + EAST, 25, 1.4), {
        depth: 0.6,
        bevelEnabled: false,
        curveSegments: 10,
      }),
    );
    pg.rotateX(-Math.PI / 2);
    const plat = new THREE.Mesh(pg, [
      this.mat('plat', 0x1d2640, { r: 0.85 }),
      this.mat('platSide', 0x1b2440, { r: 0.6, m: 0.2 }),
    ]);
    plat.position.set(2 + EAST / 2, -0.6, 0);
    plat.receiveShadow = true;
    this.root.add(plat);
    const edgePts = this.rr(49 + EAST, 25, 1.4)
      .getPoints(10)
      .map((p) => new THREE.Vector3(p.x + 2 + EAST / 2, 0.005, -p.y));
    this.root.add(
      new THREE.LineLoop(
        this.own(new THREE.BufferGeometry().setFromPoints(edgePts)),
        this.own(new THREE.LineBasicMaterial({ color: 0x2c3a5c, transparent: true, opacity: 0.8 })),
      ),
    );
    this.pad(-17.2, 0, 7.4, 12.4, 0x131a2b, 0x475569, 0.5);
    this.pad(-10.8, 0, 5.2, 3.6, 0x14203a, 0x38bdf8, 0.35);
    this.pad(12.3 + EAST, -5.9, 8.2, 7.6, 0x0f2622, 0x34d399, 0.75);
    this.pad(ROUTER_X, -9.1, 3.7, 5.3, 0x0f2622, 0x34d399, 0.45);
    this.pad(12.3 + EAST, 6.3, 8.2, 7.2, 0x171a23, 0x64748b, 0.45);
    this.pad(21.6 + EAST, -5.9, 5.4, 7.6, 0x0f1d33, 0x38bdf8, 0.6);
  }

  private buildSources(): void {
    const unit = this.own(new THREE.BoxGeometry(1, 1, 1));
    const treeGeo = {
      trunk: this.own(new THREE.CylinderGeometry(0.025, 0.035, 0.14, 6)),
      canopy: this.own(new THREE.IcosahedronGeometry(1, 1)),
    };
    const windows = {
      pane: this.own(new THREE.MeshBasicMaterial({ color: 0xffffff, toneMapped: false })),
      glow: this.own(
        new THREE.MeshBasicMaterial({
          map: this.glowTex,
          transparent: true,
          opacity: 0.55,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
          toneMapped: false,
        }),
      ),
      glowGeo: this.own(new THREE.PlaneGeometry(0.5, 0.5)),
    };
    for (const [i, lane] of SOURCE_LANES.entries())
      this.officeBuilding(lane, i, unit, treeGeo, windows);
  }

  /**
   * Intake office: same footprint and lobby opening as the old box, so packages still come
   * out of the +x face onto the lane. Windows are one InstancedMesh per building.
   */
  private officeBuilding(
    lane: (typeof SOURCE_LANES)[number],
    index: number,
    unit: THREE.BufferGeometry,
    tree: { trunk: THREE.BufferGeometry; canopy: THREE.BufferGeometry },
    windows: {
      pane: THREE.MeshBasicMaterial;
      glow: THREE.MeshBasicMaterial;
      glowGeo: THREE.BufferGeometry;
    },
  ): void {
    const { z } = lane;
    const cx = -21;
    const slab = 0.06;
    const lobby = 0.85;
    const floorH = 0.32;
    const floors = 4;
    const bodyH = lobby + floorH * floors;
    const bodyMat = this.mat('officeBody', 0x3b4a72, { m: 0.25, r: 0.55 });
    const trimMat = this.mat('officeTrim', 0x4d5d8a, { m: 0.25, r: 0.5 });

    this.box(
      2.4,
      slab,
      2.7,
      this.mat('officePlaza', 0x151d33, { r: 0.9 }),
      -21.4,
      slab / 2,
      z + 0.1,
    );
    const body = this.box(1.6, bodyH, 1.9, bodyMat, cx, slab + bodyH / 2, z);
    this.hit(body, 'incoming');

    const top = slab + bodyH;
    this.box(1.7, 0.08, 2.0, trimMat, cx, top + 0.04, z);
    const rim = 0.06;
    const rimY = top + 0.08 + 0.04;
    this.box(1.7, 0.08, rim, trimMat, cx, rimY, z + 1 - rim / 2, undefined, false);
    this.box(1.7, 0.08, rim, trimMat, cx, rimY, z - 1 + rim / 2, undefined, false);
    this.box(rim, 0.08, 2 - rim * 2, trimMat, cx - 0.85 + rim / 2, rimY, z, undefined, false);
    this.box(rim, 0.08, 2 - rim * 2, trimMat, cx + 0.85 - rim / 2, rimY, z, undefined, false);

    this.box(
      0.06,
      0.7,
      1.3,
      this.mat('hole', 0x05070d, { r: 1 }),
      -20.2,
      slab + 0.37,
      z,
      undefined,
      false,
    );
    this.box(
      0.2,
      0.05,
      1.5,
      this.mat(`strip-${lane.source}`, lane.color, { e: lane.color, ei: 1.2 }),
      -20.1,
      slab + 0.82,
      z,
      undefined,
      false,
    );

    const frontCols = 6;
    const sideCols = 7;
    const count = floors * (frontCols + sideCols);
    const panes = new THREE.InstancedMesh(unit, windows.pane, count);
    const lit: THREE.Matrix4[] = [];
    const litColor = new THREE.Color(lane.color).lerp(new THREE.Color(0xffffff), 0.4);
    const dimColor = new THREE.Color(lane.color).multiplyScalar(0.14);
    const darkColor = new THREE.Color(0x060a14);
    let seed = 7919 * (index + 1);
    const rand = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const m = new THREE.Matrix4();
    const glowM = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const qSide = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.PI / 2);
    const sc = new THREE.Vector3();
    const one = new THREE.Vector3(1, 1, 1);
    let n = 0;
    const place = (pos: THREE.Vector3, size: THREE.Vector3, side: boolean): void => {
      m.compose(pos, q, size);
      panes.setMatrixAt(n, m);
      const roll = rand();
      const state = roll < 0.3 ? 'lit' : roll < 0.9 ? 'dim' : 'dark';
      panes.setColorAt(n, state === 'lit' ? litColor : state === 'dim' ? dimColor : darkColor);
      if (state === 'lit') {
        const offset = side ? new THREE.Vector3(0.02, 0, 0) : new THREE.Vector3(0, 0, 0.02);
        glowM.compose(pos.clone().add(offset), side ? qSide : q, one);
        lit.push(glowM.clone());
      }
      n++;
    };
    for (let f = 0; f < floors; f++) {
      const y = slab + lobby + floorH * (f + 0.5);
      for (let c = 0; c < frontCols; c++)
        place(
          new THREE.Vector3(cx + (c - (frontCols - 1) / 2) * 0.25, y, z + 0.95 + 0.004),
          sc.set(0.2, 0.2, 0.012),
          false,
        );
      for (let c = 0; c < sideCols; c++)
        place(
          new THREE.Vector3(-20.2 + 0.004, y, z + (c - (sideCols - 1) / 2) * 0.25),
          sc.set(0.012, 0.2, 0.2),
          true,
        );
    }
    this.base.add(this.own(panes));
    if (lit.length > 0) {
      const glow = new THREE.InstancedMesh(windows.glowGeo, windows.glow, lit.length);
      for (const [i, matrix] of lit.entries()) {
        glow.setMatrixAt(i, matrix);
        glow.setColorAt(i, litColor);
      }
      this.base.add(this.own(glow));
    }

    const trunkMat = this.mat('treeTrunk', 0x4a3b2c, { r: 1 });
    const leafMat = this.mat('treeLeaf', 0x2f4a3c, { r: 0.9 });
    for (const [tx, tz, r] of [
      [-22.2, 0.7, 0.2],
      [-21.75, 1.22, 0.15],
      [-22.25, -0.35, 0.17],
    ] as const) {
      const trunk = new THREE.Mesh(tree.trunk, trunkMat);
      trunk.position.set(tx, slab + 0.07, z + tz);
      const canopy = new THREE.Mesh(tree.canopy, leafMat);
      canopy.scale.set(r, r * 1.25, r);
      canopy.position.set(tx, slab + 0.14 + r * 1.1, z + tz);
      this.base.add(trunk, canopy);
    }

    this.logoSign(lane, z);
  }

  /** Logo sign on the lobby level of the face the camera sees (+z), clear of the windows. */
  private logoSign(lane: (typeof SOURCE_LANES)[number], laneZ: number): void {
    const src = lane.logo;
    const size = 512;
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    const g = canvas.getContext('2d');
    if (!g) return;
    g.fillStyle = '#3a4a73';
    g.beginPath();
    g.roundRect(0, 0, size, size, 56);
    g.fill();

    const tex = this.own(new THREE.CanvasTexture(canvas));
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 8;
    if (src === null) {
      const mark = lane.mark ?? { text: lane.label, ink: '#A5B4FC' };
      const ink = mark.ink;
      g.strokeStyle = ink;
      g.fillStyle = ink;
      g.lineWidth = 22;
      g.lineJoin = 'round';
      g.beginPath();
      g.roundRect(136, 120, 240, 170, 28);
      g.stroke();
      g.beginPath();
      g.roundRect(204, 72, 104, 48, 18);
      g.stroke();
      g.beginPath();
      g.moveTo(136, 205);
      g.lineTo(376, 205);
      g.stroke();
      g.font = "800 128px 'Geist','Helvetica Neue',Arial,sans-serif";
      g.textAlign = 'center';
      g.textBaseline = 'alphabetic';
      g.fillStyle = '#E6EAF2';
      g.fillText(mark.text, size / 2, 440);
    } else {
      const img = new Image();
      img.onload = () => {
        const inner = size * 0.72;
        const scale = Math.min(inner / img.naturalWidth, inner / img.naturalHeight);
        const w = img.naturalWidth * scale;
        const h = img.naturalHeight * scale;
        g.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
        tex.needsUpdate = true;
      };
      img.src = src;
    }

    const mat = this.own(new THREE.MeshBasicMaterial({ map: tex, toneMapped: false }));
    const sign = new THREE.Mesh(this.own(new THREE.PlaneGeometry(0.72, 0.72)), mat);
    sign.position.set(-21, 0.5, laneZ + 0.955);
    this.base.add(sign);
  }

  /**
   * Queue and incoming cards rest on shelves level with the belt beside them, two layers
   * high, so a package slides on and off the belt instead of being carried through the air.
   */
  private buildQueue(): void {
    this.pad(-1.9, 0, 5.4, 4.2, 0x131a2b, 0x94a3b8, 0.45);
    const shelf = this.mat('shelf', 0x26304b, { m: 0.3, r: 0.6 });
    for (const z of [-1.25, 1.25])
      this.hit(this.box(4.9, 0.38, 0.95, shelf, -1.9, 0.19, z), 'queue');
    for (let l = 0; l < 2; l++)
      for (const z of [-1.25, 1.25])
        for (let c = 0; c < 5; c++)
          this.queueCells.push({ x: -3.8 + c * 0.95, y: PK_Y + l * 0.68, z, taken: null });
    for (const x of [-16.25, -13.75])
      for (const z of [-2.35, 2.35]) this.box(0.95, 0.38, 2.85, shelf, x, 0.19, z);
    for (let l = 0; l < 2; l++)
      for (const x of [-16.25, -13.75])
        for (const z of [-3.3, -2.35, -1.4, 1.4, 2.35, 3.3])
          this.incomingCells.push({ x, y: PK_Y + l * 0.68, z, taken: null });
  }
  private buildAnalysis(): void {
    const g = new THREE.Group();
    g.position.set(ANALYSIS_X, 0, 0);
    this.root.add(g);
    const metal = this.mat('station', 0x44517a, { m: 0.35, r: 0.45 });
    const dark = this.mat('stationDark', 0x2f3a5a, { m: 0.4, r: 0.4 });
    const back = this.box(3.4, 2.5, 0.3, metal, 0, 1.25, -1.1, g);
    this.box(3.4, 0.35, 2.5, metal, 0, 2.6, 0, g);
    const glassMat = this.own(
      new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        transparent: true,
        opacity: 0.12,
        roughness: 0.1,
        metalness: 0.1,
        emissive: 0x0c4a6e,
        emissiveIntensity: 0.4,
        depthWrite: false,
      }),
    );
    const glass = this.box(3.4, 2.2, 0.08, glassMat, 0, 1.1, 1.1, g, false);
    for (const x of [-1.75, 1.75]) {
      this.box(0.3, 2.8, 0.36, dark, x, 1.4, -1.1, g);
      this.box(0.3, 2.8, 0.3, dark, x, 1.4, 1.1, g);
    }
    const led = this.own(
      new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        emissive: 0x38bdf8,
        emissiveIntensity: 0.6,
      }),
    );
    this.box(3.3, 0.06, 0.06, led, 0, 2.42, 1.16, g, false);
    this.box(3.3, 0.06, 0.06, led, 0, 2.42, -0.92, g, false);
    const beamMat = this.own(
      new THREE.MeshBasicMaterial({
        color: 0x67e8f9,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
      }),
    );
    const beam = this.box(0.05, 1.9, 2.0, beamMat, 0, 1.3, 0, g, false) as THREE.Mesh<
      THREE.BoxGeometry,
      THREE.MeshBasicMaterial
    >;
    this.cyl(0.35, 0.45, 0.3, dark, 0.8, 2.93, 0, g);
    const arm = new THREE.Group();
    arm.position.set(0.8, 3.05, 0);
    g.add(arm);
    const a1 = this.box(
      0.18,
      0.9,
      0.18,
      this.mat('arm', 0xcbd5e1, { m: 0.5, r: 0.35 }),
      0,
      0.45,
      0,
      arm,
    );
    a1.rotation.z = 0.5;
    const lamp = new THREE.Mesh(
      this.own(new THREE.SphereGeometry(0.12, 16, 12)),
      this.own(
        new THREE.MeshStandardMaterial({
          color: 0x38bdf8,
          emissive: 0x38bdf8,
          emissiveIntensity: 1.2,
        }),
      ),
    );
    lamp.position.set(-0.45, 0.82, 0);
    arm.add(lamp);
    const n = 90;
    const pos = new Float32Array(n * 3);
    const speeds: number[] = [];
    for (let i = 0; i < n; i++) {
      const a = Math.random() * 6.28;
      const r = rnd(0.5, 1.6);
      pos[i * 3] = Math.cos(a) * r * 1.1;
      pos[i * 3 + 1] = rnd(0.4, 2.4);
      pos[i * 3 + 2] = Math.sin(a) * r * 0.7;
      speeds.push(rnd(0.3, 0.9));
    }
    const pg = this.own(new THREE.BufferGeometry());
    pg.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    const pts = new THREE.Points(
      pg,
      this.own(
        new THREE.PointsMaterial({
          color: 0x7dd3fc,
          size: 0.08,
          transparent: true,
          opacity: 0.15,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }),
      ),
    );
    g.add(pts);
    this.hit(back, 'analysis');
    this.hit(glass, 'analysis');
    this.analysis = { led, beam, arm, lamp, pts, speeds };
  }

  /** Replaces the scoring belts and machines; the caller moves packages and pickables across. */
  setScoringMachines(count: number): ScoringMachine[] {
    for (const part of this.scoringParts) this.root.remove(part.g);
    for (const d of this.scoringOwned) d.dispose();
    this.scoringParts = [];
    this.scoringOwned = [];
    this.sink = this.scoringOwned;
    const spots = scoringLayout(count);
    this.scoringParts.push({ g: this.beltNetwork(beltPieces(spots)) });
    this.scoringMachines = spots.map((spot) => this.buildScoring(spot));
    for (const m of this.scoringMachines) this.scoringParts.push({ g: m.g });
    this.sink = this.disposables;
    return this.scoringMachines;
  }
  /**
   * One continuous conveyor: every piece's frame, rails and chevron surface are ribbons
   * along its filleted centre line, merged into three meshes. Where pieces overlap (a
   * branch bending into a belt, a belt splitting at the router), rails and edge walls are
   * left out wherever they would sit inside another piece's surface, so side rails open
   * for the branch instead of cutting across the flow.
   */
  private beltNetwork(pieces: BeltPiece[]): THREE.Group {
    const FRAME_HALF = 0.775;
    const FRAME_TOP = 0.3;
    const SURF_HALF = 0.625;
    const SURF_TOP = 0.38;
    const RAIL_MID = 0.76;
    const RAIL_HALF = 0.03;
    const RAIL_TOP = 0.33;
    const ZERO: number[][] = [
      [0, 0],
      [0, 0],
      [0, 0],
      [0, 0],
    ];

    type Buf = { p: number[]; uv: number[]; i: number[] };
    const frame: Buf = { p: [], uv: [], i: [] };
    const rails: Buf = { p: [], uv: [], i: [] };
    const surf: Buf = { p: [], uv: [], i: [] };

    const dense = pieces.map((piece) => {
      const path = densify(piece.path);
      return { piece, path, cum: pathMetrics(path).cum };
    });
    type Dense = (typeof dense)[number];

    /** Offset curve of a densified path, mitred so ribbons keep their thickness on bends. */
    const offsetAt = (path: Pt3[], i: number, off: number): [number, number] => {
      const a = path[Math.max(0, i - 1)] as Pt3;
      const b = path[i] as Pt3;
      const c = path[Math.min(path.length - 1, i + 1)] as Pt3;
      const t1 = Math.hypot(b[0] - a[0], b[2] - a[2]) || 1;
      const t2 = Math.hypot(c[0] - b[0], c[2] - b[2]) || 1;
      let tx = (b[0] - a[0]) / t1 + (c[0] - b[0]) / t2;
      let tz = (b[2] - a[2]) / t1 + (c[2] - b[2]) / t2;
      const tl = Math.hypot(tx, tz) || 1;
      tx /= tl;
      tz /= tl;
      const inx = i > 0 ? (b[0] - a[0]) / t1 : tx;
      const inz = i > 0 ? (b[2] - a[2]) / t1 : tz;
      const cos = Math.max(0.5, tx * inx + tz * inz);
      return [b[0] + (-tz * off) / cos, b[2] + (tx * off) / cos];
    };

    const hiddenBy = (self: number, x: number, z: number, reach: number): boolean =>
      dense.some(
        (d, j) => j !== self && nearestOnPath(d.path, d.cum, x, z).dist < reach * d.piece.width,
      );

    const quad = (b: Buf, v: number[][], uv: number[][]): void => {
      const base = b.p.length / 3;
      for (const [k, q] of v.entries()) {
        b.p.push(q[0] ?? 0, q[1] ?? 0, q[2] ?? 0);
        b.uv.push(uv[k]?.[0] ?? 0, uv[k]?.[1] ?? 0);
      }
      b.i.push(base, base + 1, base + 2, base + 1, base + 3, base + 2);
    };

    const top = (
      b: Buf,
      d: Dense,
      lift: number,
      lo: number,
      hi: number,
      y: number,
      from: number,
      to: number,
      textured = false,
    ): void => {
      const w = d.piece.width;
      for (let i = from; i < to; i++) {
        const v: number[][] = [];
        const uv: number[][] = [];
        for (const k of [i, i + 1]) {
          const [lx, lz] = offsetAt(d.path, k, lo * w);
          const [hx, hz] = offsetAt(d.path, k, hi * w);
          const u = (d.piece.u0 + (d.cum[k] ?? 0)) / CHEVRON_PITCH;
          v.push([lx, y + lift, lz], [hx, y + lift, hz]);
          uv.push(textured ? [u, 0] : [0, 0], textured ? [u, 1] : [0, 0]);
        }
        quad(b, v, uv);
      }
    };

    /** Vertical wall at one offset between two heights, facing away from the centre line. */
    const wall = (
      b: Buf,
      d: Dense,
      lift: number,
      off: number,
      y0: number,
      y1: number,
      from: number,
      to: number,
    ): void => {
      const w = d.piece.width;
      for (let i = from; i < to; i++) {
        const [ax, az] = offsetAt(d.path, i, off * w);
        const [bx, bz] = offsetAt(d.path, i + 1, off * w);
        const a0 = [ax, y0 + lift, az];
        const b0 = [bx, y0 + lift, bz];
        const a1 = [ax, y1 + lift, az];
        const b1 = [bx, y1 + lift, bz];
        quad(b, off > 0 ? [a0, b0, a1, b1] : [b0, a0, b1, a1], ZERO);
      }
    };

    /** Runs of consecutive intervals whose midpoints sit outside every other piece. */
    const runs = (idx: number, off: number, reach: number): [number, number][] => {
      const d = dense[idx];
      if (!d) return [];
      const out: [number, number][] = [];
      let start = -1;
      const last = d.path.length - 1;
      for (let i = 0; i < last; i++) {
        const [ax, az] = offsetAt(d.path, i, off * d.piece.width);
        const [bx, bz] = offsetAt(d.path, i + 1, off * d.piece.width);
        const hidden = hiddenBy(idx, (ax + bx) / 2, (az + bz) / 2, reach);
        if (!hidden && start < 0) start = i;
        if (hidden && start >= 0) {
          out.push([start, i]);
          start = -1;
        }
      }
      if (start >= 0) out.push([start, last]);
      return out;
    };

    for (const [idx, d] of dense.entries()) {
      const lift = idx * 0.0008;
      const last = d.path.length - 1;
      top(frame, d, lift, -FRAME_HALF, FRAME_HALF, FRAME_TOP, 0, last);
      top(surf, d, lift, -SURF_HALF, SURF_HALF, SURF_TOP, 0, last, true);
      for (const sign of [-1, 1]) {
        wall(frame, d, lift, sign * FRAME_HALF, 0, FRAME_TOP, 0, last);
        for (const [from, to] of runs(idx, sign * SURF_HALF, 0.6))
          wall(frame, d, lift, sign * SURF_HALF, FRAME_TOP, SURF_TOP, from, to);
        for (const [from, to] of runs(idx, sign * RAIL_MID, 0.74)) {
          const inner = sign * (RAIL_MID - RAIL_HALF);
          const outer = sign * (RAIL_MID + RAIL_HALF);
          top(rails, d, lift, inner, outer, RAIL_TOP, from, to);
          wall(rails, d, lift, inner, FRAME_TOP, RAIL_TOP, from, to);
          wall(rails, d, lift, outer, FRAME_TOP, RAIL_TOP, from, to);
        }
      }
      for (const [at, on] of [
        [0, d.piece.capStart],
        [last, d.piece.capEnd],
      ] as const) {
        if (!on) continue;
        const [lx, lz] = offsetAt(d.path, at, -FRAME_HALF * d.piece.width);
        const [hx, hz] = offsetAt(d.path, at, FRAME_HALF * d.piece.width);
        quad(
          frame,
          [
            [lx, lift, lz],
            [hx, lift, hz],
            [lx, FRAME_TOP + lift, lz],
            [hx, FRAME_TOP + lift, hz],
          ],
          ZERO,
        );
      }
    }

    const group = new THREE.Group();
    const build = (b: Buf, mat: THREE.Material, cast: boolean): void => {
      if (b.i.length === 0) return;
      const geo = this.own(new THREE.BufferGeometry());
      geo.setAttribute('position', new THREE.Float32BufferAttribute(b.p, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(b.uv, 2));
      geo.setIndex(b.i);
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = cast;
      mesh.receiveShadow = true;
      group.add(mesh);
    };
    const solid = (color: number, emissive = 0, emissiveIntensity = 0) =>
      this.own(
        new THREE.MeshStandardMaterial({
          color,
          emissive,
          emissiveIntensity,
          metalness: 0.3,
          roughness: 0.55,
          side: THREE.DoubleSide,
        }),
      );
    build(frame, solid(0x2e3a58), true);
    build(rails, solid(0x3b4a6e, 0x38bdf8, 0.12), false);
    build(
      surf,
      this.own(
        new THREE.MeshStandardMaterial({ map: this.beltTex, roughness: 0.85, metalness: 0.1 }),
      ),
      false,
    );
    this.root.add(group);
    return group;
  }
  private buildScoring(spot: MachineSpot): ScoringMachine {
    const hits: THREE.Object3D[] = [];
    const hit = (mesh: THREE.Object3D) => {
      mesh.userData.station = 'scoring' satisfies FactoryStation;
      hits.push(mesh);
    };
    const g = new THREE.Group();
    g.position.set(spot.x, 0, spot.z);
    g.scale.setScalar(spot.scale);
    this.root.add(g);
    const dark = this.mat('stationDark');
    for (const z of [-1.2, 1.2]) hit(this.cyl(0.22, 0.28, 3.2, dark, 0, 1.6, z * 1.05, g));
    this.box(0.5, 0.3, 2.9, this.mat('scoringBeam', 0x26304b), 0, 3.25, 0, g);
    hit(
      this.cyl(
        1.35,
        1.45,
        0.12,
        this.mat('ringBase', 0x2a2150, { e: 0x7c3aed, ei: 0.25 }),
        0,
        0.06,
        0,
        g,
        40,
      ),
    );
    const rc = COLORS.scoring;
    const ringMat = this.own(
      new THREE.MeshStandardMaterial({
        color: rc,
        emissive: rc,
        emissiveIntensity: 1.1,
        metalness: 0.3,
        roughness: 0.3,
      }),
    );
    const ring = new THREE.Mesh(this.own(new THREE.TorusGeometry(1.15, 0.07, 12, 64)), ringMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 2.55;
    g.add(ring);
    const ring2 = new THREE.Mesh(this.own(new THREE.TorusGeometry(0.85, 0.04, 10, 48)), ringMat);
    ring2.rotation.x = Math.PI / 2;
    ring2.position.y = 2.9;
    g.add(ring2);
    const cone = new THREE.Mesh(
      this.own(new THREE.CylinderGeometry(1.1, 0.55, 1.7, 40, 1, true)),
      this.own(
        new THREE.MeshBasicMaterial({
          color: rc,
          transparent: true,
          opacity: 0.08,
          blending: THREE.AdditiveBlending,
          side: THREE.DoubleSide,
          depthWrite: false,
        }),
      ),
    );
    cone.position.y = 1.65;
    g.add(cone);
    const pg = this.own(new THREE.BufferGeometry());
    pg.setAttribute('position', new THREE.BufferAttribute(new Float32Array(40 * 3), 3));
    const pts = new THREE.Points(
      pg,
      this.own(
        new THREE.PointsMaterial({
          color: 0xc4b5fd,
          size: 0.09,
          transparent: true,
          opacity: 0.5,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }),
      ),
    );
    g.add(pts);
    return { ...spot, g, ring, ring2, ringMat, cone, pts, hits };
  }

  private buildRouter(): void {
    const g = new THREE.Group();
    g.position.set(ROUTER_X, 0, 0);
    this.root.add(g);
    const dark = this.mat('stationDark');
    this.hit(
      this.cyl(
        1.05,
        1.1,
        0.36,
        this.mat('routerDisc', 0x2a3553, { m: 0.4, r: 0.4 }),
        0,
        0.2,
        0,
        g,
        40,
      ),
      'router',
    );
    const ringM = this.own(
      new THREE.MeshStandardMaterial({
        color: 0x94a3b8,
        emissive: 0x94a3b8,
        emissiveIntensity: 0.6,
      }),
    );
    const r = new THREE.Mesh(this.own(new THREE.TorusGeometry(1.08, 0.035, 8, 48)), ringM);
    r.rotation.x = Math.PI / 2;
    r.position.y = 0.39;
    g.add(r);
    const gate = new THREE.Group();
    gate.position.set(0.72, 0, 0);
    g.add(gate);
    this.box(0.12, 0.55, 1.5, this.mat('gate', 0xe2e8f0, { m: 0.5, r: 0.3 }), 0, 0.62, 0, gate);
    this.cyl(0.1, 0.1, 0.8, dark, 0, 0.6, 0, gate, 12);
    this.cyl(0.07, 0.09, 2.2, dark, -1.4, 1.1, -1.4, g, 10);
    const beaconM = this.own(
      new THREE.MeshStandardMaterial({
        color: 0x94a3b8,
        emissive: 0x94a3b8,
        emissiveIntensity: 1.4,
      }),
    );
    const beacon = new THREE.Mesh(this.own(new THREE.SphereGeometry(0.2, 16, 12)), beaconM);
    beacon.position.set(-1.4, 2.3, -1.4);
    g.add(beacon);
    const halo = this.glowSprite(0x94a3b8, 1.6, 0.7);
    halo.position.copy(beacon.position);
    g.add(halo);
    const arm = new THREE.Group();
    arm.position.set(1.7, 0, 1.6);
    g.add(arm);
    this.cyl(0.32, 0.4, 0.3, dark, 0, 0.15, 0, arm);
    const j1 = new THREE.Group();
    j1.position.y = 0.3;
    arm.add(j1);
    const l1 = new THREE.Group();
    j1.add(l1);
    l1.rotation.z = 0.35;
    this.box(0.2, 1.3, 0.2, this.mat('arm'), 0, 0.65, 0, l1);
    const l2 = new THREE.Group();
    l2.position.y = 1.3;
    l1.add(l2);
    l2.rotation.z = -1.5;
    this.box(0.16, 1.0, 0.16, this.mat('arm'), 0, 0.5, 0, l2);
    this.box(
      0.3,
      0.12,
      0.3,
      this.mat('armTip', 0xf5b84b, { e: 0xf5b84b, ei: 0.3 }),
      0,
      1.02,
      0,
      l2,
    );
    this.router = { gate, ringM, beaconM, halo, arm: j1 };
  }

  private buildGood(): void {
    const metal = this.mat('rack', 0x55648a, { m: 0.5, r: 0.35 });
    const strip = this.mat('goodStrip', COLORS.good, { e: COLORS.good, ei: 0.7 });
    for (const z of [-8.3, -3.2]) {
      for (const x of [9.05, 12.2, 15.35])
        this.hit(this.box(0.12, 2.1, 1.0, metal, x, 1.05, z), 'good');
      for (const y of [0.1, 1.02]) {
        this.hit(this.box(6.4, 0.06, 1.0, metal, 12.2, y, z), 'good');
        this.box(
          6.4,
          0.05,
          0.04,
          strip,
          12.2,
          y + 0.02,
          z + (z > -5 ? 0.51 : -0.51),
          undefined,
          false,
        );
      }
      this.box(6.4, 0.06, 1.0, metal, 12.2, 2.08, z);
      for (let lv = 0; lv < 2; lv++)
        for (let i = 0; i < 6; i++)
          this.goodSlots.push({
            x: EAST + 9.65 + i * 1.05,
            y: (lv ? 1.05 : 0.13) + 0.33,
            z,
            taken: null,
          });
    }
  }

  private buildStorage(): void {
    const width = 3.5;
    const height = 2.3;
    const depth = 3.8;
    const x = ROUTER_X - EAST;
    const z = STORAGE_DOOR_Z - depth / 2;
    const wall = this.mat('officeBody', 0x3b4a72, { m: 0.25, r: 0.55 });
    const trim = this.mat('officeTrim', 0x4d5d8a, { m: 0.25, r: 0.5 });
    const strip = this.mat('goodStrip');
    this.hit(this.box(width, height, depth, wall, x, height / 2, z), 'good');
    this.box(width + 0.16, 0.12, depth + 0.16, trim, x, height + 0.06, z);
    for (let k = 0; k < 7; k++) {
      const rib = z - depth / 2 + 0.35 + (k * (depth - 0.7)) / 6;
      this.box(0.06, height - 0.2, 0.16, trim, x - width / 2 - 0.02, height / 2, rib);
      this.box(0.06, height - 0.2, 0.16, trim, x + width / 2 + 0.02, height / 2, rib);
      this.box(width - 0.3, 0.06, 0.16, trim, x, height + 0.14, rib, undefined, false);
    }
    const door = STORAGE_DOOR_Z + 0.01;
    this.box(1.3, 1.35, 0.04, this.mat('hole', 0x05070d, { r: 1 }), x, 0.72, door);
    for (const side of [-0.7, 0.7]) this.box(0.1, 1.5, 0.12, trim, x + side, 0.75, door);
    this.box(1.6, 0.28, 0.16, trim, x, 1.5, door);
    this.box(1.5, 0.05, 0.06, strip, x, 1.34, door + 0.08, undefined, false);
    this.box(width - 0.4, 0.06, 0.06, strip, x, height - 0.25, door + 0.02, undefined, false);
  }

  /** Furnace at the end of the burn belt; the mouth faces the incoming belt (-x). */
  private buildIncinerator(): void {
    const slab = 0.06;
    const cx = BURN_MOUTH_X + 1.3;
    const bodyH = 1.5;
    const bodyMat = this.mat('officeBody', 0x3b4a72, { m: 0.25, r: 0.55 });
    const trimMat = this.mat('officeTrim', 0x4d5d8a, { m: 0.25, r: 0.5 });
    this.box(
      3.5,
      slab,
      3.1,
      this.mat('officePlaza', 0x151d33, { r: 0.9 }),
      cx - 0.1,
      slab / 2,
      BURN_Z,
    );
    this.hit(this.box(2.6, bodyH, 2.2, bodyMat, cx, slab + bodyH / 2, BURN_Z), 'incinerator');
    const top = slab + bodyH;
    this.box(2.76, 0.1, 2.36, trimMat, cx, top + 0.05, BURN_Z);
    this.box(1.3, 0.45, 1.7, trimMat, cx - 0.55, top + 0.32, BURN_Z, undefined, false);

    const chimney = new THREE.Vector3(cx + 0.7, top + 0.1 + 0.9, BURN_Z - 0.55);
    this.cyl(0.3, 0.38, 1.8, this.mat('stationDark'), chimney.x, chimney.y, chimney.z);
    const ring = this.mat('furnaceRing', 0x3a2418, { e: 0xfb923c, ei: 0.5, r: 0.6 });
    this.cyl(0.4, 0.4, 0.1, ring, chimney.x, chimney.y + 0.9, chimney.z);
    chimney.y += 1.0;

    const mouthX = BURN_MOUTH_X;
    this.box(
      0.12,
      0.95,
      1.4,
      this.mat('hole', 0x05070d, { r: 1 }),
      mouthX,
      slab + 0.56,
      BURN_Z,
      undefined,
      false,
    );
    const ember = this.own(
      new THREE.MeshStandardMaterial({
        color: 0x1a0a05,
        emissive: 0xff5a1f,
        emissiveIntensity: 0.7,
        roughness: 0.8,
      }),
    );
    const fire = new THREE.Mesh(this.own(new THREE.PlaneGeometry(1.15, 0.7)), ember);
    fire.rotation.y = -Math.PI / 2;
    fire.position.set(mouthX + 0.08, slab + 0.42, BURN_Z);
    this.base.add(fire);
    this.box(
      0.2,
      0.05,
      1.6,
      this.mat('strip-furnace', 0xfb923c, { e: 0xfb923c, ei: 1.2 }),
      mouthX - 0.1,
      slab + 1.1,
      BURN_Z,
      undefined,
      false,
    );

    const glow = new THREE.Sprite(
      this.own(
        new THREE.SpriteMaterial({
          map: this.glowTex,
          color: 0xff6a2a,
          transparent: true,
          opacity: 0.3,
          blending: THREE.AdditiveBlending,
          depthWrite: false,
        }),
      ),
    );
    glow.scale.set(2.6, 2.6, 1);
    glow.position.set(mouthX - 0.25, slab + 0.5, BURN_Z);
    this.base.add(glow);

    const smoke = Array.from({ length: 6 }, () => {
      const sprite = new THREE.Sprite(
        this.own(
          new THREE.SpriteMaterial({
            map: this.glowTex,
            color: 0x8b93a7,
            transparent: true,
            opacity: 0,
            depthWrite: false,
          }),
        ),
      );
      sprite.visible = false;
      this.base.add(sprite);
      return { sprite, age: -1 };
    });
    this.incinerator = { ember, glow, smoke, chimney };
  }

  private buildRejected(): void {
    const m = this.mat('bin', 0x3a4358, { m: 0.3, r: 0.55 });
    const dark = this.mat('binIn', 0x161a24, { r: 0.9 });
    const lip = this.mat('binLip', 0x64748b, { e: 0xf87171, ei: 0.08 });
    for (const x of [10.1, 12.4, 14.7]) {
      const z = 7.9;
      const w = 2.1;
      const h = 1.0;
      const t = 0.1;
      const fl = this.box(w, 0.1, w, dark, x, 0.05, z);
      this.box(w, h, t, m, x, h / 2, z - w / 2);
      this.box(w, h, t, m, x, h / 2, z + w / 2);
      this.box(t, h, w, m, x - w / 2, h / 2, z);
      this.box(t, h, w, m, x + w / 2, h / 2, z);
      this.box(w + 0.04, 0.05, 0.08, lip, x, h, z + w / 2, undefined, false);
      this.hit(fl, 'rejected');
      for (let l = 0; l < 3; l++)
        for (let c = 0; c < 4; c++)
          this.rejectedCells.push({
            x: EAST + x + (c % 2 ? 0.47 : -0.47),
            y: 0.43 + l * 0.66,
            z: z + (c < 2 ? -0.47 : 0.47),
            taken: null,
          });
    }
  }

  private buildApps(): void {
    for (let l = 0; l < 3; l++)
      for (const [x, z] of [
        [20.3, -6.45],
        [21.4, -6.45],
        [20.3, -5.05],
        [21.4, -5.05],
      ] as const)
        this.dockCells.push({ x: x + EAST, y: 0.45 + l * 0.68, z, taken: null });
    const pm = this.own(
      new THREE.MeshStandardMaterial({
        color: 0x16233a,
        emissive: 0x38bdf8,
        emissiveIntensity: 0.04,
        roughness: 0.7,
      }),
    );
    this.hit(this.box(2.6, 0.12, 2.9, pm, 20.85, 0.06, -5.75), 'applications');
    const dl = this.own(
      new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        emissive: 0x38bdf8,
        emissiveIntensity: 0.9,
      }),
    );
    this.box(2.6, 0.03, 0.05, dl, 20.85, 0.14, -7.2, undefined, false);
    this.box(2.6, 0.03, 0.05, dl, 20.85, 0.14, -4.3, undefined, false);
    this.dockLight = dl;
  }

  dispose(): void {
    for (const d of this.scoringOwned) d.dispose();
    for (const m of this.mats.values()) m.dispose();
    for (const d of this.disposables) d.dispose();
  }
}
