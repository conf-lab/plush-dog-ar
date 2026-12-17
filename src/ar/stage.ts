import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { ERA_SIT, FLY_ERA, FLY_REAL, HERONGI, type Motion } from '../herongi';
import { Actor } from './actor';
import type { Context, Vec2 } from './brain';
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

/**
 * 현실 모드에서 지켜야 할 여유(m). 네 크기 모두 같은 값이어야 같은 자리를 눌렀을 때 화면 속 크기 순서가 지켜진다(설계 23.1).
 * 현실 모드의 여유는 가상 몸이 카메라를 뚫고 보이지 않게 하는 "보기" 문제라, 증명 상한 Rmax 대신 실측 수평 돌출 reachH를 쓴다(설계 16).
 */
export const REAL_MARGIN = 0.2;

/** 현실 모드 최소 거리: 보는 사람~놓은 자리 수평 거리가 이보다 작으면 이만큼 민다(놓기·크기 변경 때만, 설계 25.4). */
export const realNearest = (scale: number) => HERONGI.reachH * scale + REAL_MARGIN;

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

/** 현실 모드 걷는 원 반경: 몸길이 × 0.5 × 배율(설계 16) */
export const realRadius = (scale: number) => HERONGI.standLength * scale * 0.5;

/** 지금 자리 p를 지나고 보는 사람 반대쪽으로 도는 원(최소 거리 보정 없음). */
export function circleThrough(p: Vec2, viewer: Vec2, radius: number) {
  let ax = p.x - viewer.x;
  let az = p.z - viewer.z;
  const len = Math.hypot(ax, az);
  if (len < 0.05) {
    ax = 0;
    az = -1;
  } else {
    ax /= len;
    az /= len;
  }
  return { center: { x: p.x + ax * radius, z: p.z + az * radius }, radius, angle: Math.atan2(-az, -ax) };
}

/**
 * 현실 모드에서 헤롱이가 도는 길. 고른 자리(anchor)에서 출발해 보는 사람에게서 먼 쪽으로 돈다.
 * 보는 사람과 겹치지 않도록 필요하면 자리를 앞으로 민다(최소 거리 realNearest). 높이는 누른 면 그대로(설계 23.1).
 */
export function realPath(anchor: THREE.Vector3, camera: THREE.Vector3, sit: number) {
  const scale = scaleFor(sit);
  const away = new THREE.Vector3(anchor.x - camera.x, 0, anchor.z - camera.z);
  const distance = away.length();
  if (distance < 0.05) away.set(0, 0, -1);
  else away.divideScalar(distance);
  const nearest = realNearest(scale);
  const d = Math.max(distance, nearest);
  const radius = realRadius(scale);
  const center = new THREE.Vector3(camera.x, anchor.y, camera.z).addScaledVector(away, d + radius);
  return { center, radius, scale, nearest, distance: d, start: Math.atan2(-away.z, -away.x), hmax: sit * FLY_REAL };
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

  /** 손·쓰다듬기가 끝나 길을 다시 잡을 때(설계 23.2·24.3·24.6): 현실은 지금 자리를 지나는 새 원 + 기준점 확정, 공룡 시대는 그대로. */
  private reroute = (pos: Vec2) => {
    if (this.place === 'era') return null;
    const scale = scaleFor(this.realSit);
    const viewer = this.cameraKnown ? this.camera : this.viewer;
    this.anchor.set(pos.x, this.anchor.y, pos.z);
    this.viewer.copy(viewer);
    return circleThrough(pos, { x: viewer.x, z: viewer.z }, realRadius(scale));
  };

  async load() {
    const actor = await Actor.load();
    if (this.disposed) return actor.dispose();
    this.actor = actor;
    actor.reroute = this.reroute;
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
    // 손·쓰다듬기를 끝내고 쉬기로(다가가던 중이면 지금 자리가 새 기준점, 설계 24.6).
    if (this.place === 'real' && this.placed) this.actor?.settle();
    this.sizeIndex = (this.sizeIndex + 1) % SIZES.length;
    if (this.place === 'real' && this.placed) {
      if (this.cameraKnown) this.viewer.copy(this.camera);
      const p = realPath(this.anchor, this.viewer, this.realSit);
      this.actor?.resize(p.center, p.scale, p.radius, p.start);
    }
  }

  /** 현실 모드: 바닥이나 책상의 한 점에 놓는다. */
  putAt(point: THREE.Vector3, camera: THREE.Vector3) {
    this.anchor.copy(point);
    this.viewer.copy(camera);
    this.setViewer(camera);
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
      actor.place(p.center, p.scale, p.radius, Math.PI / 2 - 0.45, p.hmax, 'walk', null);
    } else {
      const p = realPath(this.anchor, this.viewer, this.realSit);
      this.realGroup.add(actor.group);
      actor.group.visible = this.placed;
      // 놓을 때는 처음부터 보는 사람을 보고 앉아 있다(설계 17).
      actor.place(p.center, p.scale, p.radius, p.start, p.hmax, 'idle', { x: this.viewer.x, z: this.viewer.z });
    }
  }

  /** 헤롱이가 보이고 반응할 수 있는가 */
  get active() {
    return !!this.actor && (this.place === 'era' || this.placed);
  }

  play(motion: Motion) {
    this.actor?.play(motion);
  }

  /** "손" 버튼(설계 19·23.3). camera는 지금 카메라 월드 위치. */
  hand(camera: THREE.Vector3) {
    if (this.active) this.actor!.hand(this.context(camera));
  }

  /** 쓰다듬기 한 번 */
  touch() {
    if (this.active) this.actor!.touch();
  }

  /** 광선이 헤롱이에 닿는지(update 뒤, 이번 프레임 자세로) */
  hit(ray: THREE.Ray) {
    return this.active && this.actor!.hit(ray);
  }

  /** Brain에 줄 이번 프레임 정보: 좌표는 모두 헤롱이 부모 그룹 기준(설계 23.3) */
  private context(camera: THREE.Vector3): Context {
    if (this.place === 'era') {
      const local = this.eraGroup.worldToLocal(camera.clone());
      return { viewer: { x: local.x, z: local.z }, mode: 'era', handDist: 0, origin: { x: 0, z: 0 } };
    }
    return { viewer: { x: camera.x, z: camera.z }, mode: 'real', handDist: realNearest(scaleFor(this.realSit)), origin: { x: 0, z: 0 } };
  }

  update(dt: number, camera: THREE.Vector3) {
    if (this.place === 'era') this.era?.update(camera);
    if (this.active) {
      this.eraGroup.updateMatrixWorld();
      this.actor!.update(dt, this.context(camera));
    }
  }

  dispose() {
    this.disposed = true;
    this.actor?.dispose();
    this.era?.dispose();
    this.environment.dispose();
  }
}
