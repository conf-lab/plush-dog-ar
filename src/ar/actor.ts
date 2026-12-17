import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { CLIPS, HERONGI, modelUrl, type Clip, type Motion } from '../herongi';
import { Brain, type Context, type Reroute, type Vec2 } from './brain';

/** 한 클립에서 다른 클립으로 넘어가는 시간(초) */
const BLEND = 0.35;
/** 한 번만 트는 클립(손) */
const ONCE: Clip[] = ['pawL', 'pawR'];

function shadowTexture(): THREE.Texture {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const grad = g.createRadialGradient(64, 64, 4, 64, 64, 64);
  grad.addColorStop(0, 'rgba(0,0,0,0.5)');
  grad.addColorStop(0.5, 'rgba(0,0,0,0.25)');
  grad.addColorStop(1, 'rgba(0,0,0,0)');
  g.fillStyle = grad;
  g.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(c);
}

interface TouchCapsule {
  bone: number;
  a: THREE.Vector3;
  b: THREE.Vector3;
  r: number;
}

/**
 * 헤롱이 한 마리. 판단은 Brain이 하고, 여기서는 클립 섞기·위치·방향·그림자·터치 판정을 맡는다.
 * 길이 단위는 화면 속 미터, 배율 1 = 실제 크기(앉은 키 0.55m).
 */
export class Actor {
  readonly group = new THREE.Group();
  readonly brain: Brain;
  private body = new THREE.Group();
  private shadow: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private actions = new Map<Clip, THREE.AnimationAction>();
  private weights = new Map<Clip, number>();
  private mixer: THREE.AnimationMixer;
  private mesh: THREE.SkinnedMesh | null = null;
  private capsules: TouchCapsule[] = [];
  /** 믹서가 지금 올리고 있는 클립과, 그 클립을 시작한 Brain의 startId */
  private showing: Clip = 'idle';
  private shownStart = 0;
  private y = 0;
  private scale = 1;

  private constructor(scene: THREE.Group, clips: THREE.AnimationClip[]) {
    this.body.add(scene);
    scene.traverse((o) => {
      const mesh = o as THREE.SkinnedMesh;
      if (!mesh.isMesh) return;
      // 움직이면 처음 계산한 경계 밖으로 나가 사라질 수 있다.
      mesh.frustumCulled = false;
      if (mesh.isSkinnedMesh && !this.mesh) this.mesh = mesh;
      for (const m of [mesh.material].flat() as THREE.MeshStandardMaterial[]) {
        m.metalness = 0;
        m.fog = true;
      }
    });
    this.shadow = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ map: shadowTexture(), transparent: true, depthWrite: false, fog: false }),
    );
    this.shadow.renderOrder = -1;
    this.group.add(this.body, this.shadow);
    this.mixer = new THREE.AnimationMixer(scene);
    for (const name of CLIPS) {
      const clip = THREE.AnimationClip.findByName(clips, name);
      if (!clip) throw new Error(`동작이 없습니다: ${name}`);
      this.actions.set(name, this.mixer.clipAction(clip));
      this.weights.set(name, name === 'idle' ? 1 : 0);
    }
    this.actions.get('idle')!.play();
    this.brain = new Brain(0, HERONGI.sitHeight, HERONGI.seconds.pawL, HERONGI.standLength);
    // 터치용 캡슐: 뼈 이름(three.js가 정리한 이름)으로 스켈레톤 인덱스를 찾는다.
    const bones = this.mesh?.skeleton.bones ?? [];
    for (const c of HERONGI.touch) {
      const i = bones.findIndex((b) => b.name === c.bone);
      if (i < 0) throw new Error(`터치 뼈가 없습니다: ${c.bone}`);
      this.capsules.push({ bone: i, a: new THREE.Vector3(...c.a), b: new THREE.Vector3(...c.b), r: c.r });
    }
  }

  static async load(): Promise<Actor> {
    const gltf = await new GLTFLoader().loadAsync(modelUrl());
    return new Actor(gltf.scene, gltf.animations);
  }

  /** 손·쓰다듬기가 끝나 지금 자리로 길을 다시 잡을 때 부른다(현실: 새 원, 공룡 시대: null = 그대로). */
  set reroute(fn: Reroute) {
    this.brain.reroute = fn;
  }

  /** 보이는 동작 */
  get motion(): Motion {
    return this.brain.flight.visible;
  }

  /** Brain이 고른 클립 */
  get clip(): Clip {
    return this.brain.clip;
  }

  /**
   * center를 중심으로 도는 길에 놓고 motion으로 땅에서 새로 시작한다(다시 놓기·현실 복귀·공룡 시대 진입·위치 재설정).
   * start는 중심에서 시작점을 향하는 방향(라디안). viewer는 처음 정면을 볼 보는 사람 자리(로컬).
   */
  place(center: THREE.Vector3, scale: number, radius: number, start: number, hmax: number, motion: Motion, viewer: Vec2 | null) {
    this.y = center.y;
    this.scale = scale;
    this.body.scale.setScalar(scale);
    this.brain.bodyLength = HERONGI.standLength * scale;
    this.brain.place({ x: center.x, z: center.z }, radius, start, motion, hmax, HERONGI.sitHeight * scale, viewer);
    // 섞기 비중도 바로 정리한다(날던 자세가 남지 않게).
    for (const [m, action] of this.actions) {
      const on = m === motion;
      this.weights.set(m, on ? 1 : 0);
      if (on) this.begin(m, true);
      else action.stop();
    }
    this.showing = motion;
    this.shownStart = this.brain.startId;
    this.sync();
  }

  /** 크기 변경 전: 손·쓰다듬기를 끝내고 쉬기로(다가가던 중이면 지금 자리가 새 기준점이 된다). */
  settle() {
    this.brain.settle();
  }

  /** 크기 변경: 동작·이륙/착륙 상태와 출발점부터 간 만큼을 지키고, 높이만 비례 조정한다. */
  resize(center: THREE.Vector3, scale: number, radius: number, start: number) {
    const k = scale / this.scale;
    this.y = center.y;
    this.scale = scale;
    this.body.scale.setScalar(scale);
    this.brain.resize({ x: center.x, z: center.z }, radius, start, k);
    this.sync();
  }

  play(next: Motion) {
    this.brain.request(next);
  }

  hand(ctx: Context) {
    this.brain.hand(ctx);
  }

  touch() {
    this.brain.touch();
  }

  /** 클립 시작. 손은 매번 처음부터 한 번만, fresh면 처음부터, 아니면 섞이는 중인 것을 이어 간다. */
  private begin(m: Clip, fresh: boolean) {
    const action = this.actions.get(m)!;
    if (ONCE.includes(m)) {
      action.reset();
      action.setLoop(THREE.LoopOnce, 1);
      action.clampWhenFinished = true;
      action.setEffectiveTimeScale(1);
    } else if (fresh || !action.isRunning()) action.reset();
    action.paused = false;
    action.play();
  }

  private blend(dt: number) {
    const now = this.brain.clip;
    const restart = this.brain.startId !== this.shownStart;
    if (now !== this.showing || restart) {
      // 쓰다듬기·손은 새로 시작할 때 처음부터, 동작은 섞이는 중이면 이어 간다.
      this.begin(now, restart && (now === 'pet' || ONCE.includes(now)));
      this.showing = now;
      this.shownStart = this.brain.startId;
    }
    let total = 0;
    for (const [m, w] of this.weights) {
      const next = m === now ? Math.min(1, w + dt / BLEND) : Math.max(0, w - dt / BLEND);
      this.weights.set(m, next);
      total += next;
    }
    for (const [m, w] of this.weights) {
      const action = this.actions.get(m)!;
      action.setEffectiveWeight(total > 0 ? w / total : m === now ? 1 : 0);
      // 다 사라진 클립만 멈춘다(바로 멈추면 자세가 튄다).
      if (w === 0 && m !== now && action.isRunning()) action.stop();
    }
  }

  /** 날기 클립이 띄워 둔 높이를 상쇄하는 데 쓰는, 믹서에서 실제로 쓰이는 날기 비중 */
  get flyWeight(): number {
    const a = this.actions.get('fly')!;
    return a.isRunning() ? a.getEffectiveWeight() : 0;
  }

  update(dt: number, ctx: Context) {
    // 이동 속도는 믹서가 실제로 쓰는 클립 비중대로 섞는다(동작 전환과 속도 전환이 함께 끝나 발이 미끄러지지 않게).
    let speed = 0;
    for (const [m, action] of this.actions) if (action.isRunning()) speed += HERONGI.speed[m] * action.getEffectiveWeight();
    this.brain.step(dt, speed * this.scale, ctx);
    this.blend(dt);
    this.mixer.update(dt);
    this.sync();
  }

  private sync() {
    const { pos, yaw, flight } = this.brain;
    this.group.position.set(pos.x, this.y, pos.z);
    this.group.rotation.y = yaw;
    const { h, hmax } = flight;
    this.body.position.y = h - this.flyWeight * HERONGI.flyLift * this.scale;
    const up = hmax > 0 ? Math.min(1, h / hmax) : 0;
    const size = HERONGI.standLength * this.scale;
    this.shadow.position.y = 0.002 * Math.max(1, size);
    this.shadow.scale.set(size * 0.55 * (1 - 0.5 * up), 1, size * 0.9 * (1 - 0.5 * up));
    this.shadow.material.opacity = 1 - 0.6 * up;
  }

  /**
   * 광선이 헤롱이에 닿는지(터치용 캡슐, 지금 자세). 뼈 월드 행렬이 이번 프레임으로 갱신된 뒤 부른다.
   * 정점과 같은 스키닝 식: 월드 = 메시 월드 × bindMatrixInverse × 뼈 월드 × boneInverse × bindMatrix × 점
   */
  hit(ray: THREE.Ray): boolean {
    const mesh = this.mesh;
    if (!mesh || !this.group.visible) return false;
    const { bones, boneInverses } = mesh.skeleton;
    const m = new THREE.Matrix4();
    const a = new THREE.Vector3();
    const b = new THREE.Vector3();
    const worldScale = new THREE.Vector3();
    mesh.matrixWorld.decompose(new THREE.Vector3(), new THREE.Quaternion(), worldScale);
    const k = Math.max(worldScale.x, worldScale.y, worldScale.z);
    for (const c of this.capsules) {
      m.multiplyMatrices(mesh.matrixWorld, mesh.bindMatrixInverse)
        .multiply(bones[c.bone]!.matrixWorld)
        .multiply(boneInverses[c.bone]!)
        .multiply(mesh.bindMatrix);
      a.copy(c.a).applyMatrix4(m);
      b.copy(c.b).applyMatrix4(m);
      const r = c.r * k;
      // 길이가 거의 0인 캡슐은 구로 검사한다.
      const d2 = a.distanceToSquared(b) < 1e-6 ? ray.distanceSqToPoint(a) : ray.distanceSqToSegment(a, b);
      if (d2 <= r * r) return true;
    }
    return false;
  }

  dispose() {
    this.mixer.stopAllAction();
    this.group.removeFromParent();
    const skeletons = new Set<THREE.Skeleton>();
    this.group.traverse((o) => {
      const mesh = o as THREE.SkinnedMesh;
      if (!mesh.isMesh) return;
      if (mesh.isSkinnedMesh) skeletons.add(mesh.skeleton);
      mesh.geometry.dispose();
      for (const m of [mesh.material].flat() as THREE.MeshStandardMaterial[]) {
        for (const t of [m.map, m.normalMap, m.roughnessMap, m.metalnessMap]) t?.dispose();
        m.dispose();
      }
    });
    for (const s of skeletons) s.dispose();
  }
}
