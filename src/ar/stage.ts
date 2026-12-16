import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { ERA_SIT, FLY_ERA, FLY_REAL, HERONGI, type Motion } from '../herongi';
import { Actor } from './actor';
import { Era, FOG_COLOR, type EraPath } from './era';

export type Place = 'real' | 'era';

/** 현실 모드에서 고를 수 있는 크기(앉은 키, m). null은 실제 크기 */
export const SIZES: { label: string; sit: number | null }[] = [
  { label: '30cm', sit: 0.3 },
  { label: '1m', sit: 1 },
  { label: '실제 크기', sit: null },
  { label: '15cm', sit: 0.15 },
];

/** 앉은 키 → 모델 배율(실제 크기 = 1) */
export const scaleFor = (sit: number) => sit / HERONGI.sitHeight;

/** 보는 사람과 몸 사이 여유(m). D는 보는 사람~원 위 원점의 최근접 수평 거리(설계 14절). */
export const clearance = (D: number, scale: number) => D - HERONGI.rMax * scale;

/** 가장 가까울 때 몸 위끝을 올려다보는 각도(도) */
export const elevation = (D: number, scale: number, h: number) =>
  (Math.atan2(h + HERONGI.rMax * scale, D - HERONGI.rMax * scale) * 180) / Math.PI;

/** 현실 모드에서 지켜야 할 여유: 실제 크기·1m는 0.5m, 그보다 작으면 0.15m */
export const realMargin = (sit: number) => (sit >= HERONGI.sitHeight - 1e-6 ? 0.5 : 0.15);

export const ERA_MARGIN = 3;
export const ERA_MAX_ANGLE = 40;
/** 공룡 시대에서 시작 자리에서 이만큼 벗어나면 현실로 돌려보낸다(m). 이 안에서 어디로 움직여도 여유·고도각을 지킨다. */
export const SAFE_DISTANCE = 1.2;

/**
 * 공룡 시대에서 헤롱이가 도는 길. 보는 사람이 원점, -Z가 앞.
 * 보는 사람이 허용 범위(SAFE_DISTANCE) 끝까지 다가와도 여유 3m 이상, 고도각 40도 이하가 되게 거리를 정한다.
 */
export function eraPath(): EraPath & { scale: number; hmax: number; nearest: number } {
  const scale = scaleFor(ERA_SIT);
  const L = HERONGI.standLength * scale;
  const R = HERONGI.rMax * scale;
  const clear = L * 0.6;
  const radius = L * 0.55 + 3;
  const tan = Math.tan((ERA_MAX_ANGLE * Math.PI) / 180);
  const nearest = Math.max(R + ERA_MARGIN, R + (FLY_ERA + R) / tan) + SAFE_DISTANCE + 0.3;
  return { center: new THREE.Vector3(0, 0, -(radius + nearest)), radius, clear, flies: false, scale, hmax: FLY_ERA, nearest };
}

/**
 * 현실 모드에서 헤롱이가 도는 길. 고른 자리(anchor)에서 옆모습으로 출발해 보는 사람에게서 먼 쪽으로 돈다.
 * 보는 사람과 겹치지 않도록(여유 realMargin) 필요하면 자리를 앞으로 민다.
 */
export function realPath(anchor: THREE.Vector3, camera: THREE.Vector3, sit: number, floorY: number | null) {
  const scale = scaleFor(sit);
  const away = new THREE.Vector3(anchor.x - camera.x, 0, anchor.z - camera.z);
  const distance = away.length();
  if (distance < 0.05) away.set(0, 0, -1);
  else away.divideScalar(distance);
  const nearest = HERONGI.rMax * scale + realMargin(sit);
  const d = Math.max(distance, nearest);
  const radius = HERONGI.standLength * scale * 0.7;
  // 실제 크기 이상은 책상 높이가 아니라 바닥에 세운다.
  const y = sit >= HERONGI.sitHeight - 1e-6 && floorY !== null ? Math.min(anchor.y, floorY) : anchor.y;
  const center = new THREE.Vector3(camera.x, y, camera.z).addScaledVector(away, d + radius);
  return { center, radius, scale, nearest: d, start: Math.atan2(-away.z, -away.x), hmax: sit * FLY_REAL };
}

/** AR 세션과 상관없는 3D 장면 */
export class Stage {
  readonly scene = new THREE.Scene();
  place: Place = 'real';
  actor: Actor | null = null;
  placed = false;
  private era: Era | null = null;
  private eraLoading: Promise<void> | null = null;
  private eraGroup = new THREE.Group();
  private realGroup = new THREE.Group();
  private anchor = new THREE.Vector3();
  private viewer = new THREE.Vector3();
  /** 위치를 제대로 추적한 마지막 카메라 자리. 크기 변경·현실 복귀 때 이 자리 기준으로 여유를 다시 맞춘다. */
  private camera = new THREE.Vector3();
  private cameraKnown = false;
  private floorY: number | null = null;
  private sizeIndex = 0;
  private disposed = false;
  private environment: THREE.WebGLRenderTarget;

  constructor(renderer: THREE.WebGLRenderer) {
    const pmrem = new THREE.PMREMGenerator(renderer);
    const room = new RoomEnvironment();
    this.environment = pmrem.fromScene(room, 0.04);
    room.dispose();
    pmrem.dispose();
    this.scene.environment = this.environment.texture;
    this.scene.environmentIntensity = 0.45;
    const sun = new THREE.DirectionalLight('#fff3dc', 1.9);
    sun.position.set(-3, 6, 2);
    this.scene.add(new THREE.HemisphereLight('#e9f3ff', '#8d8a6a', 1.1), sun, this.eraGroup, this.realGroup);
    this.eraGroup.visible = false;
  }

  async load() {
    const actor = await Actor.load();
    if (this.disposed) return actor.dispose();
    this.actor = actor;
    actor.group.visible = false;
    this.apply();
  }

  get sizeLabel() {
    return SIZES[this.sizeIndex]!.label;
  }

  get realSit() {
    return SIZES[this.sizeIndex]!.sit ?? HERONGI.sitHeight;
  }

  /** 위치를 제대로 추적하는 프레임마다 카메라 자리를 알려 준다. */
  setViewer(camera: THREE.Vector3) {
    this.camera.copy(camera);
    this.cameraKnown = true;
  }

  /** 크기 변경은 다시 시작이 아니다: 동작과 날기 상태를 지키고 길과 높이만 새 크기로 맞춘다(지금 보는 사람 자리 기준). */
  nextSize() {
    this.sizeIndex = (this.sizeIndex + 1) % SIZES.length;
    if (this.place === 'real' && this.placed) {
      if (this.cameraKnown) this.viewer.copy(this.camera);
      const p = realPath(this.anchor, this.viewer, this.realSit, this.floorY);
      this.actor?.resize(p.center, p.scale, p.radius, p.start);
    }
  }

  /** 현실 모드: 바닥이나 책상의 한 점에 놓는다. */
  putAt(point: THREE.Vector3, camera: THREE.Vector3, floorY: number | null = null) {
    this.anchor.copy(point);
    this.viewer.copy(camera);
    this.setViewer(camera);
    this.floorY = floorY;
    this.placed = true;
    this.apply();
  }

  unplace() {
    this.placed = false;
    this.apply();
  }

  async loadEra(): Promise<void> {
    if (this.era) return;
    this.eraLoading ??= Era.load(eraPath()).then(
      (era) => {
        if (this.disposed) return era.dispose();
        this.era = era;
        this.eraGroup.add(era.group);
      },
      (e) => {
        this.eraLoading = null; // 다음에 다시 시도할 수 있게
        throw e;
      },
    );
    await this.eraLoading;
  }

  /** 공룡 시대: 지금 보는 쪽을 앞으로 삼아 바닥 높이에 배경을 깐다. loadEra가 끝난 뒤에 부른다. */
  enterEra(camera: THREE.Vector3, yaw: number, floorY: number) {
    this.place = 'era';
    this.eraGroup.position.set(camera.x, floorY, camera.z);
    this.eraGroup.rotation.y = yaw;
    this.apply();
  }

  /** 현실로 돌아오면 놓았던 자리에서 다시 시작하되, 그사이 움직였을 수 있으니 지금 보는 사람 자리 기준으로 여유를 맞춘다. */
  leaveEra() {
    this.place = 'real';
    if (this.cameraKnown) this.viewer.copy(this.camera);
    this.apply();
  }

  /** 놓을 때마다 땅에서 새로 시작한다(현실은 쉬기, 공룡 시대는 걷기). */
  private apply() {
    const inEra = this.place === 'era';
    this.eraGroup.visible = inEra;
    this.scene.fog = inEra ? new THREE.Fog(FOG_COLOR, 22, 100) : null;
    const actor = this.actor;
    if (!actor) return;
    if (inEra) {
      const p = eraPath();
      this.eraGroup.add(actor.group);
      actor.group.visible = true;
      // 오른쪽 앞에서 왼쪽으로 지나가며 시작한다.
      actor.place(p.center, p.scale, p.radius, Math.PI / 2 - 0.45, p.hmax, 'walk');
    } else {
      const p = realPath(this.anchor, this.viewer, this.realSit, this.floorY);
      this.realGroup.add(actor.group);
      actor.group.visible = this.placed;
      actor.place(p.center, p.scale, p.radius, p.start, p.hmax, 'idle');
    }
  }

  play(motion: Motion) {
    this.actor?.play(motion);
  }

  update(dt: number, camera: THREE.Vector3) {
    if (this.place === 'era') this.era?.update(camera);
    if (this.place === 'era' || this.placed) this.actor?.update(dt);
  }

  dispose() {
    this.disposed = true;
    this.actor?.dispose();
    this.era?.dispose();
    this.environment.dispose();
  }
}
