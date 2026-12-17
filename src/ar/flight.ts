import type { Motion } from '../herongi';

/**
 * 이륙·비행·착륙 상태(설계 9·10절). 화면과 상관없는 순수 계산이라 단위 시험을 한다.
 * - requested: 사용자가 마지막으로 고른 동작
 * - visible: 지금 보여 주는 동작. 착륙하는 동안은 fly로 남아 있다가, 높이가 앉은 키의 5% 아래로 내려오면 requested로 바뀐다.
 * - h: 지금 높이, H: 목표 높이(날기면 hmax, 아니면 0). h는 초속 hmax로 H를 향해 움직인다(오르내림 약 1초).
 */
export class Flight {
  requested: Motion = 'idle';
  visible: Motion = 'idle';
  h = 0;
  H = 0;

  constructor(
    /** 날 때 높이(m) */
    public hmax: number,
    /** 지금 배율의 앉은 키(m). 착륙 판정에 쓴다. */
    public sit: number,
  ) {}

  private get landed() {
    return this.h < 0.05 * this.sit;
  }

  /** 완전히 땅에 있음(보이는 동작이 땅 동작이고 높이·목표가 정확히 0). 손·쓰다듬기는 이때 시작한다(설계 24.4). */
  get grounded() {
    return this.visible !== 'fly' && this.h === 0 && this.H === 0;
  }

  request(m: Motion) {
    this.requested = m;
    if (m === 'fly') {
      this.visible = 'fly';
      this.H = this.hmax;
    } else {
      this.H = 0;
      if (this.visible !== 'fly' || this.landed) this.visible = m;
    }
  }

  step(dt: number) {
    if (dt <= 0) return;
    const rate = this.hmax / 1.0;
    if (this.h < this.H) this.h = Math.min(this.H, this.h + rate * dt);
    else if (this.h > this.H) this.h = Math.max(this.H, this.h - rate * dt);
    if (this.visible === 'fly' && this.requested !== 'fly' && this.landed) this.visible = this.requested;
  }

  /** 크기 변경: 상태는 그대로, 높이만 새 배율로 비례 조정 */
  rescale(k: number) {
    this.h *= k;
    this.H *= k;
    this.hmax *= k;
    this.sit *= k;
  }

  /** 다시 놓기·현실 복귀·공룡 시대 진입·위치 재설정: 땅에서 m으로 바로 시작 */
  reset(m: Motion, hmax = this.hmax, sit = this.sit) {
    this.hmax = hmax;
    this.sit = sit;
    this.h = this.H = 0;
    this.requested = this.visible = m;
  }
}
