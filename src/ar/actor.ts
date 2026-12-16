import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { HERONGI, MOTIONS, modelUrl, type Motion } from '../herongi';
import { Flight } from './flight';

/** 한 동작에서 다른 동작으로 넘어가는 시간(초) */
const BLEND = 0.35;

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

/** 원을 그리며 움직이는 헤롱이. 길이 단위는 화면 속 미터, 배율 1 = 실제 크기(앉은 키 0.55m). */
export class Actor {
  readonly group = new THREE.Group();
  readonly flight = new Flight(0, HERONGI.sitHeight);
  private body = new THREE.Group();
  private shadow: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private actions = new Map<Motion, THREE.AnimationAction>();
  private weights = new Map<Motion, number>();
  private mixer: THREE.AnimationMixer;
  private center = new THREE.Vector3();
  private angle = 0;
  /** 출발 방향. 크기를 바꿔 길이 돌아가도 출발점부터 간 만큼은 지킨다. */
  private startAngle = 0;
  private speed = 0;
  private scale = 1;
  private radius = 1;

  private constructor(scene: THREE.Group, clips: THREE.AnimationClip[]) {
    this.body.add(scene);
    scene.traverse((o) => {
      const mesh = o as THREE.SkinnedMesh;
      if (!mesh.isMesh) return;
      // 움직이면 처음 계산한 경계 밖으로 나가 사라질 수 있다.
      mesh.frustumCulled = false;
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
    for (const name of MOTIONS) {
      const clip = THREE.AnimationClip.findByName(clips, name);
      if (!clip) throw new Error(`동작이 없습니다: ${name}`);
      this.actions.set(name, this.mixer.clipAction(clip));
      this.weights.set(name, name === 'idle' ? 1 : 0);
    }
    this.actions.get('idle')!.play();
  }

  static async load(): Promise<Actor> {
    const gltf = await new GLTFLoader().loadAsync(modelUrl());
    return new Actor(gltf.scene, gltf.animations);
  }

  /** 보이는 동작(착륙 중이면 fly) */
  get motion(): Motion {
    return this.flight.visible;
  }

  /**
   * center를 중심으로 도는 길에 놓고 motion으로 땅에서 새로 시작한다(다시 놓기·현실 복귀·공룡 시대 진입·위치 재설정).
   * start는 중심에서 시작점을 향하는 방향(라디안).
   */
  place(center: THREE.Vector3, scale: number, radius: number, start: number, hmax: number, motion: Motion) {
    this.angle = this.startAngle = start;
    this.center.copy(center);
    this.scale = scale;
    this.radius = radius;
    this.body.scale.setScalar(scale);
    this.flight.reset(motion, hmax, HERONGI.sitHeight * scale);
    // 섞기 비중도 바로 정리한다(날던 자세가 남지 않게).
    for (const [m, action] of this.actions) {
      const on = m === motion;
      this.weights.set(m, on ? 1 : 0);
      if (on) {
        action.reset();
        action.play();
      } else action.stop();
    }
    this.update(0);
  }

  /**
   * 크기 변경: 동작·이륙/착륙 상태와 출발점부터 간 만큼을 지키고, 높이만 비례 조정한다.
   * 보는 사람이 옆으로 옮겨 길의 출발 방향(start)이 바뀌면 그만큼 돌려, 쉬던 헤롱이가 엉뚱한 자리로 튀지 않게 한다.
   */
  resize(center: THREE.Vector3, scale: number, radius: number, start: number) {
    const k = scale / this.scale;
    this.angle += start - this.startAngle;
    this.startAngle = start;
    this.center.copy(center);
    this.scale = scale;
    this.radius = radius;
    this.body.scale.setScalar(scale);
    this.flight.rescale(k);
    this.update(0);
  }

  play(next: Motion) {
    const before = this.flight.visible;
    this.flight.request(next);
    if (this.flight.visible !== before) this.start(this.flight.visible);
  }

  private start(m: Motion) {
    const action = this.actions.get(m)!;
    // 아직 섞이는 중인 동작은 지금 비중에서 이어 가고, 멈춘 동작만 처음부터 튼다.
    if (!action.isRunning()) action.reset();
    action.paused = false;
    action.play();
  }

  private blend(dt: number) {
    let total = 0;
    const now = this.flight.visible;
    for (const [m, w] of this.weights) {
      const next = m === now ? Math.min(1, w + dt / BLEND) : Math.max(0, w - dt / BLEND);
      this.weights.set(m, next);
      total += next;
    }
    for (const [m, w] of this.weights) {
      const action = this.actions.get(m)!;
      action.setEffectiveWeight(total > 0 ? w / total : m === now ? 1 : 0);
      if (w === 0 && m !== now && action.isRunning()) action.stop();
    }
  }

  /** 날기 클립이 띄워 둔 높이를 상쇄하는 데 쓰는, 믹서에서 실제로 쓰이는 날기 비중 */
  get flyWeight(): number {
    const a = this.actions.get('fly')!;
    return a.isRunning() ? a.getEffectiveWeight() : 0;
  }

  update(dt: number) {
    const before = this.flight.visible;
    this.flight.step(dt);
    if (this.flight.visible !== before) this.start(this.flight.visible);
    this.blend(dt);
    this.mixer.update(dt);
    // 이동 속도는 믹서가 실제로 쓰는 동작 비중대로 섞는다(동작 전환과 속도 전환이 함께 끝나 발이 미끄러지지 않게).
    let speed = 0;
    for (const [m, action] of this.actions) if (action.isRunning()) speed += HERONGI.speed[m] * action.getEffectiveWeight();
    this.speed = speed * this.scale;
    this.angle += (this.speed / this.radius) * dt;
    const [c, s] = [Math.cos(this.angle), Math.sin(this.angle)];
    this.group.position.set(this.center.x + this.radius * c, this.center.y, this.center.z + this.radius * s);
    this.group.rotation.y = Math.atan2(-s, c); // 앞이 나아가는 쪽을 보게
    const { h, hmax } = this.flight;
    this.body.position.y = h - this.flyWeight * HERONGI.flyLift * this.scale;
    const up = hmax > 0 ? Math.min(1, h / hmax) : 0;
    const size = HERONGI.standLength * this.scale;
    this.shadow.position.y = 0.002 * Math.max(1, size);
    this.shadow.scale.set(size * 0.55 * (1 - 0.5 * up), 1, size * 0.9 * (1 - 0.5 * up));
    this.shadow.material.opacity = 1 - 0.6 * up;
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
