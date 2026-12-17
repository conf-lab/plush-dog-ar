import type { Clip, Motion, Side } from '../herongi';
import { Flight } from './flight';

/**
 * 헤롱이의 행동 판단(설계 17~19·23~25절). 화면과 상관없는 순수 계산이라 단위 시험을 한다.
 * 위치·방향은 Actor 부모 그룹(현실 = 월드, 공룡 시대 = 배경 그룹)의 로컬 좌표, 수평면(x, z)만 다룬다.
 * three.js에서 몸 앞은 +Z이고, 방향 yaw는 rotation.y(앞 = (sin yaw, cos yaw)).
 */
export interface Vec2 {
  x: number;
  z: number;
}

export type Travel = 'orbit' | 'approach' | 'stationary';

export type Behavior =
  | { kind: 'normal' }
  | { kind: 'pet'; phase: 'landing' | 'reacting'; resume: Motion; t: number; lastTouch: number }
  | {
      kind: 'hand';
      phase: 'landing' | 'approach' | 'orbitToNear' | 'settle' | 'paw';
      side: Side;
      /** 다가갈 때 걸음: 먼 길(몸길이 2배 넘게)은 뛰어서 온다(8초 안에 닿게) */
      gait: 'walk' | 'run';
      /** 공룡 시대 원 위를 도는 방향(가까운 쪽으로, 설계 25.2의 dir) */
      dir: 1 | -1;
      /** settle 중 다시 누른 손(앉은 뒤 이 손으로) */
      pending: Side | null;
      /** 단계 안에서 흐른 시간(유효 dt만 쌓음). approach·orbitToNear는 다가가기 시작부터 */
      t: number;
      target: Vec2 | null;
      targetAngle: number;
    };

/** 매 프레임 Stage가 알려 주는 것 */
export interface Context {
  /** 보는 사람의 수평 위치(로컬) */
  viewer: Vec2;
  mode: 'real' | 'era';
  /** 현실 모드에서 손을 내밀 때 보는 사람과의 거리(m) */
  handDist: number;
  /** 공룡 시대 시작 원점(로컬) */
  origin: Vec2;
}

export interface Orbit {
  center: Vec2;
  radius: number;
  angle: number;
  /** 출발 방향. 크기를 바꿔 길이 바뀌어도 출발점부터 간 만큼은 지킨다. */
  start: number;
}

/** 지금 자리를 지나는 새 길. null이면 지금 길을 그대로 쓴다(공룡 시대). */
export type Reroute = (pos: Vec2) => { center: Vec2; radius: number; angle: number } | null;

const DEG = Math.PI / 180;
export const TURN_RATE = 360 * DEG;
export const DEADZONE = 8 * DEG;
export const MOVE_GATE = 30 * DEG;
export const ALIGN = 5 * DEG;
export const PET_MIN = 2;
export const PET_AFTER = 1.5;
export const HAND_MAX = 8;
export const SETTLE_MIN = 0.35;
export const SETTLE_MAX = 1.0;
export const NEAR_SEP = 0.1;
/** 다가갈 길이 몸길이의 이 배수보다 길면 뛰어서 온다 */
export const RUN_LENGTHS = 2;

/** -π~π로 */
export const wrap = (a: number) => {
  const t = (((a + Math.PI) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  return t - Math.PI;
};
const mod2pi = (a: number) => ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
const yawTo = (from: Vec2, to: Vec2) => Math.atan2(to.x - from.x, to.z - from.z);
const dist = (a: Vec2, b: Vec2) => Math.hypot(a.x - b.x, a.z - b.z);

/**
 * 공룡 시대 최근접점까지 원을 따라 가는 한 걸음(설계 25.2).
 * 반환: 새 각도와 멈췄는지.
 */
export function orbitToward(angle: number, target: number, step: number, dir = 1): { angle: number; stop: boolean } {
  const remaining = mod2pi(dir * (target - angle));
  const separation = Math.min(remaining, 2 * Math.PI - remaining);
  if (separation <= NEAR_SEP) return { angle, stop: true };
  if (step >= remaining) return { angle: target, stop: true };
  return { angle: angle + dir * step, stop: false };
}

export class Brain {
  readonly flight: Flight;
  behavior: Behavior = { kind: 'normal' };
  pos: Vec2 = { x: 0, z: 0 };
  yaw = 0;
  orbit: Orbit = { center: { x: 0, z: 0 }, radius: 1, angle: 0, start: 0 };
  /** 클립을 처음부터 다시 틀어야 할 때마다 1씩 오른다(같은 손을 다시 내밀기 등). */
  startId = 0;
  /** 정면 돌기 중인가(데드존 안에서 떨지 않게) */
  private turning = false;
  private sides: Side[] = [];
  /** 지금 프레임의 이동 방식(시험·화면용) */
  travel: Travel = 'stationary';
  reroute: Reroute = () => null;

  constructor(
    hmax: number,
    sit: number,
    /** 손 클립 길이(초) */
    private pawSeconds: number,
    /** 지금 배율의 선 자세 몸길이(m). 다가갈 걸음을 고를 때 쓴다. */
    public bodyLength: number,
    private random: () => number = Math.random,
  ) {
    this.flight = new Flight(hmax, sit);
  }

  /** 보여 줄 클립 */
  get clip(): Clip {
    const b = this.behavior;
    if (b.kind === 'pet' && b.phase === 'reacting') return 'pet';
    if (b.kind === 'hand') {
      if (b.phase === 'approach' || b.phase === 'orbitToNear') return b.gait;
      if (b.phase === 'paw') return b.side === 'L' ? 'pawL' : 'pawR';
      if (b.phase === 'settle') return 'idle';
    }
    return this.flight.visible;
  }

  /** 눌린 것으로 보여 줄 동작 버튼 */
  get pressed(): Motion | null {
    const b = this.behavior;
    if (b.kind === 'pet') return b.resume;
    if (b.kind === 'hand') return null;
    return this.flight.requested;
  }

  private setOrbitPos() {
    const { center, radius, angle } = this.orbit;
    this.pos = { x: center.x + radius * Math.cos(angle), z: center.z + radius * Math.sin(angle) };
  }

  private tangent() {
    return Math.atan2(-Math.sin(this.orbit.angle), Math.cos(this.orbit.angle));
  }

  /** 다시 놓기·현실 복귀·공룡 시대 진입·위치 재설정: 행동을 버리고 땅에서 motion으로 새로 시작 */
  place(center: Vec2, radius: number, angle: number, motion: Motion, hmax: number, sit: number, viewer: Vec2 | null) {
    this.orbit = { center: { ...center }, radius, angle, start: angle };
    this.setOrbitPos();
    this.behavior = { kind: 'normal' };
    this.flight.reset(motion, hmax, sit);
    this.turning = false;
    // 쉬기로 놓으면 처음부터 보는 사람을 보고 앉아 있다(설계 17).
    this.yaw = motion === 'idle' && viewer && dist(viewer, this.pos) > 0.05 ? yawTo(this.pos, viewer) : this.tangent();
    this.startId++;
  }

  /** 손·쓰다듬기를 끝내고 쉬기로(크기 변경 전에 부른다). 다가가던 중이면 지금 자리로 길을 다시 잡는다. */
  settle() {
    const b = this.behavior;
    if (b.kind === 'normal') return;
    if (b.kind === 'hand' && b.phase === 'approach') this.rerouteHere();
    this.behavior = { kind: 'normal' };
    this.flight.request('idle');
  }

  /** 크기 변경: 상태는 그대로(settle 뒤), 길과 높이만 새 배율로. 출발점부터 간 만큼은 지킨다. */
  resize(center: Vec2, radius: number, start: number, k: number) {
    this.bodyLength *= k;
    this.orbit.angle += start - this.orbit.start;
    this.orbit.start = start;
    this.orbit.center = { ...center };
    this.orbit.radius = radius;
    this.setOrbitPos();
    this.flight.rescale(k);
  }

  private rerouteHere() {
    const r = this.reroute(this.pos);
    if (!r) return;
    this.orbit = { center: { ...r.center }, radius: r.radius, angle: r.angle, start: r.angle };
    this.setOrbitPos();
  }

  /** 동작 버튼 */
  request(m: Motion) {
    const b = this.behavior;
    if (b.kind === 'hand') {
      if (b.phase === 'approach') this.rerouteHere();
      this.behavior = { kind: 'normal' };
    } else if (b.kind === 'pet') {
      // 그사이 보는 사람이 움직였을 수 있어 지금 자리에서 길을 다시 잡는다(설계 23.4).
      if (b.phase === 'reacting') this.rerouteHere();
      this.behavior = { kind: 'normal' };
    }
    this.flight.request(m);
  }

  /** 내밀 손을 고른다(기록은 실제로 내밀 때). */
  private pickSide(): Side {
    return this.noTriple(this.random() < 0.5 ? 'L' : 'R');
  }

  /** 최근에 실제로 내민 두 손과 같으면 반대 손으로(같은 손 세 번 연속 금지, 설계 19) */
  private noTriple(side: Side): Side {
    const [a, b] = this.sides.slice(-2);
    return a && a === b && side === a ? (a === 'L' ? 'R' : 'L') : side;
  }

  /** 앞발을 실제로 내미는 순간 손을 확정하고 기록한다. */
  private commitSide(b: Extract<Behavior, { kind: 'hand' }>, side: Side) {
    b.side = this.noTriple(side);
    this.sides = [...this.sides.slice(-1), b.side];
  }

  /** "손" 버튼 */
  hand(ctx: Context) {
    const b = this.behavior;
    if (b.kind === 'hand') {
      if (b.phase === 'settle') b.pending = b.side === 'L' ? 'R' : 'L';
      else if (b.phase === 'paw') {
        // 지금 손은 이미 기록됐다. 반대 손을 새로 기록한다.
        this.commitSide(b, b.side === 'L' ? 'R' : 'L');
        b.t = 0;
        this.startId++;
      }
      return; // landing·approach·orbitToNear 중에는 무시
    }
    this.behavior = { kind: 'hand', phase: 'landing', side: this.pickSide(), gait: 'walk', dir: 1, pending: null, t: 0, target: null, targetAngle: 0 };
    this.flight.request('idle');
    if (this.flight.grounded) this.beginApproach(ctx);
  }

  /** 땅에 닿은 뒤 다가가기 시작(목표는 이 순간 한 번만 정함) */
  private beginApproach(ctx: Context) {
    const b = this.behavior;
    if (b.kind !== 'hand') return;
    b.t = 0;
    if (ctx.mode === 'era') {
      const { center } = this.orbit;
      b.targetAngle = Math.atan2(ctx.origin.z - center.z, ctx.origin.x - center.x);
      // 가까운 쪽으로 돈다(최대 반 바퀴). 남은 호의 길이로 걸음을 고른다.
      const ahead = mod2pi(b.targetAngle - this.orbit.angle);
      b.dir = ahead <= Math.PI ? 1 : -1;
      const sep = Math.min(ahead, 2 * Math.PI - ahead);
      b.gait = sep * this.orbit.radius > RUN_LENGTHS * this.bodyLength ? 'run' : 'walk';
      b.phase = sep <= NEAR_SEP ? 'settle' : 'orbitToNear';
      return;
    }
    const d = dist(this.pos, ctx.viewer);
    if (d <= ctx.handDist + 0.1 || d < 1e-6) {
      b.phase = 'settle';
      return;
    }
    const k = ctx.handDist / d;
    b.target = { x: ctx.viewer.x + (this.pos.x - ctx.viewer.x) * k, z: ctx.viewer.z + (this.pos.z - ctx.viewer.z) * k };
    b.gait = d - ctx.handDist > RUN_LENGTHS * this.bodyLength ? 'run' : 'walk';
    b.phase = 'approach';
  }

  /** 헤롱이를 쓰다듬음(터치 한 번) */
  touch() {
    const b = this.behavior;
    if (b.kind === 'pet') {
      b.lastTouch = b.t; // 클립·최소 시간은 다시 시작하지 않는다
      return;
    }
    let resume: Motion = this.flight.requested;
    if (b.kind === 'hand') {
      resume = 'idle';
      if (b.phase === 'approach') this.rerouteHere();
    }
    const grounded = this.flight.grounded;
    this.flight.request('idle');
    this.behavior = { kind: 'pet', phase: grounded ? 'reacting' : 'landing', resume, t: 0, lastTouch: 0 };
    if (grounded) this.startId++;
  }

  /** dt: 유효 시간(추적 상실·숨김 중 0), speed: 믹서 비중대로 섞은 이동 속도(m/s, 배율 포함) */
  step(dt: number, speed: number, ctx: Context) {
    this.flight.step(dt);
    const b = this.behavior;
    // 착륙을 기다리던 행동
    if (b.kind === 'hand' && b.phase === 'landing' && this.flight.grounded) this.beginApproach(ctx);
    if (b.kind === 'pet' && b.phase === 'landing' && this.flight.grounded) {
      b.phase = 'reacting';
      b.t = 0;
      b.lastTouch = 0;
      this.startId++;
    }
    let desired = this.yaw;
    let facing = false;
    let travel: Travel = this.flight.visible === 'idle' ? 'stationary' : 'orbit';
    const cur = this.behavior;
    if (cur.kind === 'pet' && cur.phase === 'reacting') travel = 'stationary';
    if (cur.kind === 'hand') {
      if (cur.phase === 'approach' && cur.target) {
        travel = 'approach';
        desired = yawTo(this.pos, cur.target);
      } else if (cur.phase === 'orbitToNear') travel = 'orbit';
      else if (cur.phase === 'settle' || cur.phase === 'paw') travel = 'stationary';
    }
    if (travel === 'orbit') {
      // 손으로 가까운 점까지 거꾸로 돌 때는 반대쪽을 보고 걷는다.
      const back = cur.kind === 'hand' && cur.phase === 'orbitToNear' && cur.dir < 0;
      desired = back ? wrap(this.tangent() + Math.PI) : this.tangent();
    }
    if (travel === 'stationary') {
      facing = true;
      if (dist(ctx.viewer, this.pos) > 0.05) desired = yawTo(this.pos, ctx.viewer);
    }
    // 방향 돌리기
    const diff = wrap(desired - this.yaw);
    if (facing) {
      if (Math.abs(diff) > DEADZONE) this.turning = true;
      if (Math.abs(diff) < 0.5 * DEG) this.turning = false;
    } else this.turning = true;
    if (this.turning && dt > 0) {
      const turn = Math.sign(diff) * Math.min(Math.abs(diff), TURN_RATE * dt);
      this.yaw = wrap(this.yaw + turn);
    }
    // 이동(방향 차가 크면 먼저 제자리에서 돈다)
    const gate = Math.abs(wrap(desired - this.yaw)) > MOVE_GATE ? 0 : 1;
    const move = speed * gate * dt;
    this.travel = travel;
    if (travel === 'orbit' && move > 0) {
      const step = move / this.orbit.radius;
      if (cur.kind === 'hand' && cur.phase === 'orbitToNear') {
        const r = orbitToward(this.orbit.angle, cur.targetAngle, step, cur.dir);
        this.orbit.angle = r.angle;
        if (r.stop) this.toSettle(cur);
      } else this.orbit.angle += step;
      this.setOrbitPos();
    } else if (travel === 'approach' && cur.kind === 'hand' && cur.target) {
      const d = dist(this.pos, cur.target);
      const s = Math.min(d, move);
      if (d > 1e-9) this.pos = { x: this.pos.x + ((cur.target.x - this.pos.x) * s) / d, z: this.pos.z + ((cur.target.z - this.pos.z) * s) / d };
      if (d - s < 1e-4) {
        this.rerouteHere();
        this.toSettle(cur);
      }
    }
    // 시간
    const now = this.behavior;
    if (now.kind === 'hand') {
      now.t += dt;
      if ((now.phase === 'approach' || now.phase === 'orbitToNear') && now.t >= HAND_MAX) {
        if (now.phase === 'approach') this.rerouteHere();
        this.toSettle(now);
      } else if (now.phase === 'settle') {
        const aligned = Math.abs(wrap(desired - this.yaw)) <= ALIGN;
        if ((now.t >= SETTLE_MIN && aligned) || now.t >= SETTLE_MAX) {
          this.commitSide(now, now.pending ?? now.side);
          now.pending = null;
          now.phase = 'paw';
          now.t = 0;
          this.startId++;
        }
      } else if (now.phase === 'paw' && now.t >= this.pawSeconds) {
        this.behavior = { kind: 'normal' };
        this.rerouteHere();
      }
    } else if (now.kind === 'pet' && now.phase === 'reacting') {
      now.t += dt;
      if (now.t >= PET_MIN && now.t - now.lastTouch >= PET_AFTER) {
        const resume = now.resume;
        this.behavior = { kind: 'normal' };
        this.rerouteHere();
        this.flight.request(resume);
      }
    }
  }

  private toSettle(b: Extract<Behavior, { kind: 'hand' }>) {
    b.phase = 'settle';
    b.t = 0;
    b.target = null;
  }
}
