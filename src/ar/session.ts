import * as THREE from 'three';
import { HERONGI, LABELS, MOTIONS, type Motion } from '../herongi';
import { Gestures, type GestureKind } from './gesture';
import { LostTimer } from './lost';
import { SAFE_DISTANCE, Stage } from './stage';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const LOST_SECONDS = 1.5;
/** 바닥 높이를 모르는 기기에서 가정하는 눈높이(m) */
const EYE_HEIGHT = 1.3;
/** 하트: 한 번에 최대 3개, 0.3초에 하나(설계 23.5) */
const HEART_MAX = 3;
const HEART_GAP = 300;
const HEART_LIFE = 900;

export async function arSupported(): Promise<boolean> {
  try {
    return (await navigator.xr?.isSessionSupported('immersive-ar')) ?? false;
  } catch {
    return false;
  }
}

let active = false;

/**
 * 버튼을 누른 자리에서 바로 불러야 한다(브라우저가 사용자 동작을 요구).
 * 사용자가 끝내면 정상 종료하고, 시작하지 못하면 원래 오류를 던진다.
 */
export async function runAR(): Promise<void> {
  if (active) return;
  active = true;
  try {
    const ui = $('ar-ui');
    const session = await navigator.xr!.requestSession('immersive-ar', {
      requiredFeatures: ['dom-overlay'],
      optionalFeatures: ['hit-test', 'local-floor'],
      domOverlay: { root: ui },
    });
    let run: Run;
    try {
      run = new Run(session, ui);
    } catch (e) {
      ui.hidden = true;
      await session.end().catch(() => {});
      throw e;
    }
    await run.done;
  } finally {
    active = false;
  }
}

/** 세션이 끝난 뒤에는 취소가 오류를 던질 수 있다. */
function cancel(source: { cancel(): void }) {
  try {
    source.cancel();
  } catch {
    // 이미 정리된 소스
  }
}

class Run {
  readonly done: Promise<void>;
  private renderer: THREE.WebGLRenderer;
  private stage: Stage;
  private camera = new THREE.PerspectiveCamera(60, 1, 0.03, 200);
  private reticle: THREE.Mesh;
  private hitSources: XRHitTestSource[] = [];
  private tapSource: XRTransientInputHitTestSource | null = null;
  private floorSpace: XRReferenceSpace | null = null;
  /** 폰이 어림한 바닥 높이. 모르면 null */
  private floorY: number | null = null;
  private forward = new THREE.Vector3(0, 0, -1);
  /** 방금 누른 곳에서 찾은 평면 */
  private tapPoint = new THREE.Vector3();
  private tapAt = -Infinity;
  private searching = 0;
  private abort = new AbortController();
  private cameraPos = new THREE.Vector3();
  private eraOrigin = new THREE.Vector3();
  private lost = new LostTimer(LOST_SECONDS);
  private last = 0;
  private ending = false;
  private ended = false;
  private entering = false;
  /** 위치까지 제대로 추적하고 있는가. 안전 판단에 쓴다. */
  private tracking = false;
  private messageTimer = 0;
  private modelReady = false;
  private modelFailed = false;
  private failure: unknown = null;
  /** 화면이 가려졌다가 돌아온 첫 프레임인가(그 프레임도 멈춤) */
  private resumed = false;
  /** 쓰다듬기 입력(설계 24.2·25.3) */
  private gestures = new Gestures();
  private raycaster = new THREE.Raycaster();
  private hearts = 0;
  private heartAt = -Infinity;
  private shownPressed: Motion | null | undefined = undefined;
  /** 공룡 시대 진입 요청 번호. 늦게 끝난 예전 요청을 버린다(위치 재설정 뒤 다시 누른 경우 등). */
  private eraToken = 0;

  constructor(
    private session: XRSession,
    private ui: HTMLElement,
  ) {
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true });
    this.renderer.setPixelRatio(1);
    this.renderer.xr.enabled = true;
    this.renderer.xr.setFramebufferScaleFactor(1);
    try {
      this.stage = new Stage(this.renderer);
    } catch (e) {
      this.renderer.dispose();
      throw e;
    }
    this.reticle = new THREE.Mesh(
      new THREE.RingGeometry(0.06, 0.08, 40).rotateX(-Math.PI / 2),
      new THREE.MeshBasicMaterial({ color: '#ffd24a', depthTest: false, side: THREE.DoubleSide }),
    );
    this.reticle.renderOrder = 10;
    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.012, 12, 8), this.reticle.material);
    dot.renderOrder = 10;
    this.reticle.add(dot);
    this.reticle.visible = false;
    this.stage.scene.add(this.reticle);
    this.done = new Promise((resolve, reject) =>
      session.addEventListener(
        'end',
        () => {
          try {
            this.finish();
          } catch (e) {
            console.warn(e); // 정리하다 난 오류 때문에 다시 못 여는 일이 없게
          }
          if (this.failure) reject(this.failure);
          else resolve();
        },
        { once: true },
      ),
    );
    this.setupUI();
    this.start().catch((e) => {
      // 시작하는 도중에 사용자가 나간 것은 오류가 아니다.
      if (!this.ending && !this.ended) this.failure = e;
      this.end();
    });
    this.stage.load().then(
      () => {
        if (this.ended) return;
        this.modelReady = true;
        this.refresh();
      },
      () => {
        this.modelFailed = true;
        if (!this.ended) this.refresh();
      },
    );
  }

  private async start() {
    // 바닥 높이 어림값은 도중에 바뀔 수 있어, 놓은 헤롱이가 따라 움직이지 않도록 기준은 늘 local로 쓴다.
    try {
      this.floorSpace = await this.session.requestReferenceSpace('local-floor');
    } catch {
      // 바닥 높이를 모르면 눈높이에서 어림한다.
    }
    if (this.ended) return;
    this.renderer.xr.setReferenceSpaceType('local');
    // 세션을 넘기기 전에 걸어야 한다. 뒤에 걸면 일반 화면용 갱신까지 함께 돈다.
    this.renderer.setAnimationLoop(this.frame);
    await this.renderer.xr.setSession(this.session);
    this.renderer.xr.getReferenceSpace()?.addEventListener('reset', this.onReset, { signal: this.abort.signal });
    // 가려진 동안에는 프레임이 아예 오지 않을 수 있다. 가려졌다는 사실을 기억했다가 돌아온 첫 프레임을 멈추고,
    // 새 프레임으로 위치를 다시 확인하기 전까지는 예전 위치·조준점·누른 자리를 쓰지 않는다.
    this.session.addEventListener(
      'visibilitychange',
      () => {
        this.resumed = true;
        this.tracking = false;
        // 가려진 동안은 프레임이 없을 수 있어, 위치를 잃은 시간을 지금부터 잰다(공룡 시대 안전 장치).
        if (this.session.visibilityState !== 'visible') this.lost.hide(performance.now());
        this.reticle.visible = false;
        this.tapAt = -Infinity;
        this.gestures.clear();
      },
      { signal: this.abort.signal },
    );
    this.session.addEventListener('select', this.onSelect);
    // 앞서 누른 자리를 이번 누르기에 쓰지 않는다.
    this.session.addEventListener('selectstart', () => (this.tapAt = -Infinity), { signal: this.abort.signal });
    // 평면 찾기가 안 되는 기기에서도 "바로 앞에 놓기"로 쓸 수 있어야 하므로 실패해도 계속한다.
    const viewer = await this.session.requestReferenceSpace('viewer');
    const down = (angle: number) => {
      const y = -Math.tan((angle * Math.PI) / 180);
      return new XRRay(new DOMPointReadOnly(0, 0, 0, 1), { x: 0, y, z: -1, w: 0 });
    };
    const requests: (() => Promise<XRHitTestSource> | undefined)[] = [
      () => this.session.requestHitTestSource?.({ space: viewer }),
      () => this.session.requestHitTestSource?.({ space: viewer, offsetRay: down(20) }),
      () => this.session.requestHitTestSource?.({ space: viewer, entityTypes: ['plane', 'point'] }),
    ];
    for (const request of requests) {
      const source = await this.attempt(request);
      if (source) this.keep(source);
    }
    const tap = await this.attempt(() => this.session.requestHitTestSourceForTransientInput?.({ profile: 'generic-touchscreen' }));
    if (tap && this.ended) cancel(tap);
    else if (tap) this.tapSource = tap;
  }

  private async attempt<T>(request: () => Promise<T> | undefined): Promise<T | null> {
    try {
      return (await request()) ?? null;
    } catch (e) {
      console.warn('평면 찾기 기능 일부를 쓸 수 없습니다.', e);
      return null;
    }
  }

  private keep(source: XRHitTestSource) {
    if (this.ended) cancel(source);
    else this.hitSources.push(source);
  }

  private end() {
    this.ending = true;
    this.entering = false;
    void this.session.end().catch(() => {});
  }

  private on(el: HTMLElement, fn: () => void) {
    el.addEventListener('click', () => !this.ending && fn(), { signal: this.abort.signal });
  }

  private setupUI() {
    this.ui.hidden = false;
    this.closeSafety();
    $('ar-name').textContent = HERONGI.name;
    // 버튼을 누른 것이 "그 자리에 놓기"로도 처리되지 않게 막는다.
    for (const bar of this.ui.querySelectorAll('.ar-bar')) {
      bar.addEventListener('beforexrselect', (e) => e.preventDefault(), { signal: this.abort.signal });
    }
    for (const m of MOTIONS) {
      const b = $<HTMLButtonElement>(`ar-${m}`);
      b.textContent = LABELS[m];
      this.on(b, () => {
        if (!this.canMove) return;
        this.stage.play(m);
        this.pressed();
      });
    }
    // "손": 보는 사람 앞으로 와서 앞발을 내민다(설계 19). 위치를 모르면 어디로 올지 정할 수 없다.
    this.on($('ar-hand'), () => {
      if (!this.canMove) return;
      if (!this.tracking) {
        this.say('위치를 찾는 중이에요. 폰을 천천히 움직인 뒤 다시 눌러 주세요.', 4);
        return;
      }
      this.stage.hand(this.cameraPos);
      this.pressed();
    });
    this.setupPointers();
    this.on($('ar-exit'), () => this.end());
    this.on($('ar-here'), () => this.placeAhead());
    // 일부 기기는 덮개 위를 눌러도 select를 보내지 않으므로 화면 누르기도 함께 받는다.
    this.ui.addEventListener(
      'click',
      (e) => {
        if (!(e.target as Element).closest('.ar-bar')) this.onSelect();
      },
      { signal: this.abort.signal },
    );
    this.on($('ar-size'), () => {
      // 크기에 맞춰 길을 지금 보는 사람 자리 기준으로 다시 잡으므로, 위치를 모를 때는 바꾸지 않는다.
      if (!this.tracking) {
        this.say('위치를 찾은 뒤 크기를 바꿔 주세요. 폰을 천천히 움직여 보세요.', 4);
        return;
      }
      this.stage.nextSize();
      this.refresh();
    });
    this.on($('ar-again'), () => {
      this.gestures.clear();
      this.stage.unplace();
      this.refresh();
    });
    this.on($('ar-place'), () => {
      if (this.stage.place === 'era') this.leaveEra();
      else this.openSafety();
    });
    this.on($('ar-safety-no'), () => this.closeSafety(true));
    this.on($('ar-safety-yes'), () => {
      this.closeSafety();
      // 가는 동안 전환 버튼은 꺼지므로 초점을 나가기에 두었다가 돌려준다.
      $('ar-exit').focus();
      void this.enterEra();
    });
    this.refresh();
  }

  /** 누른 동작 버튼 표시(착륙 중에도 사용자가 고른 동작을, 손 중에는 아무것도 눌리지 않은 것으로) */
  private pressed() {
    const actor = this.stage.actor;
    const want = actor ? actor.brain.pressed : 'idle';
    if (want === this.shownPressed) return;
    this.shownPressed = want;
    for (const m of MOTIONS) $(`ar-${m}`).setAttribute('aria-pressed', String(m === want));
  }

  /**
   * 덮개 위 포인터를 쓰다듬기 대기열에 쌓는다. 버튼 줄과 안전 창에서 시작한 포인터는 받지 않는다.
   * 판정은 다음 XR 프레임에서 그 프레임의 카메라·자세로 한다(설계 24.2).
   */
  private setupPointers() {
    const opts = { signal: this.abort.signal };
    const push = (kind: GestureKind) => (e: PointerEvent) => {
      // 버튼 줄·안전 창에서 시작한 누르기와, 아직 쓰다듬을 수 없을 때(놓기 전 등) 시작한 누르기는 받지 않는다(설계 23.5).
      if (kind === 'down' && ((e.target as Element).closest('.ar-bar') || !this.canPet)) return;
      const took = this.gestures.push({ kind, id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp });
      if (took && kind === 'down') {
        try {
          this.ui.setPointerCapture(e.pointerId);
        } catch {
          // 캡처를 못 해도 이벤트는 덮개로 온다.
        }
      }
    };
    this.ui.addEventListener('pointerdown', push('down'), opts);
    this.ui.addEventListener('pointermove', push('move'), opts);
    this.ui.addEventListener('pointerup', push('up'), opts);
    this.ui.addEventListener('pointercancel', push('cancel'), opts);
    // 정상적으로 뗀 뒤의 lostpointercapture는 Gestures가 무시한다(이미 끝난 제스처).
    this.ui.addEventListener('lostpointercapture', push('cancel'), opts);
  }

  /** 지금 쓰다듬을 수 있는가: 헤롱이가 있고, 위치를 알고, 안전 창·진입 중이 아님 */
  private get canPet() {
    return this.modelReady && this.stage.active && this.tracking && !this.entering && !this.ending && $('ar-safety').hidden;
  }

  /** 렌더 직후(이번 프레임 카메라·뼈 자세) 쌓인 포인터를 처리한다. */
  private petCheck(time: number) {
    if (!this.gestures.pending) return;
    if (!this.canPet) {
      this.gestures.clear();
      return;
    }
    const cam = this.renderer.xr.getCamera().cameras[0];
    if (!cam) {
      this.gestures.clear();
      return;
    }
    cam.projectionMatrixInverse.copy(cam.projectionMatrix).invert();
    const rect = this.ui.getBoundingClientRect();
    const ndc = new THREE.Vector2();
    const hit = (x: number, y: number) => {
      if (rect.width <= 0 || rect.height <= 0) return false;
      ndc.set(((x - rect.left) / rect.width) * 2 - 1, -((y - rect.top) / rect.height) * 2 + 1);
      this.raycaster.setFromCamera(ndc, cam);
      return this.stage.hit(this.raycaster.ray);
    };
    for (const pet of this.gestures.process(hit)) {
      this.stage.touch();
      this.heart(pet.x - rect.left, pet.y - rect.top, time);
    }
    this.pressed();
  }

  /** 쓰다듬은 자리에 하트가 잠깐 떠오른다(누르기를 막지 않음). */
  private heart(x: number, y: number, time: number) {
    if (this.hearts >= HEART_MAX || time - this.heartAt < HEART_GAP) return;
    this.heartAt = time;
    this.hearts++;
    const el = document.createElement('span');
    el.className = 'ar-heart';
    el.textContent = '💛';
    el.setAttribute('aria-hidden', 'true');
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
    this.ui.append(el);
    window.setTimeout(() => {
      el.remove();
      this.hearts--;
    }, HEART_LIFE);
  }

  private get bars() {
    return this.ui.querySelectorAll<HTMLElement>('.ar-top, .ar-bottom');
  }

  private openSafety() {
    this.gestures.clear();
    for (const b of this.bars) b.inert = true;
    $('ar-safety').hidden = false;
    $('ar-safety-no').focus();
  }

  private closeSafety(focus = false) {
    $('ar-safety').hidden = true;
    for (const b of this.bars) b.inert = false;
    if (focus) $('ar-place').focus();
  }

  private get canMove() {
    return this.modelReady && (this.stage.place === 'era' || this.stage.placed);
  }

  private refresh() {
    const era = this.stage.place === 'era';
    $('ar-place').textContent = era ? '현실로 돌아가기' : '공룡 시대로 가기';
    $<HTMLButtonElement>('ar-place').disabled = !this.modelReady || this.entering;
    $('ar-tools').hidden = era || !this.stage.placed;
    $<HTMLButtonElement>('ar-again').disabled = this.entering;
    $('ar-moves').hidden = !this.canMove;
    $('ar-here').hidden = era || this.stage.placed || !this.modelReady;
    $<HTMLButtonElement>('ar-here').disabled = this.entering;
    $('ar-size').textContent = `크기: ${this.stage.sizeLabel}`;
    this.pressed();
    if (this.modelFailed) this.say('헤롱이를 불러오지 못했어요. 나가기를 누르고 다시 시도해 주세요.');
    else if (!this.modelReady) this.say('헤롱이를 불러오는 중…');
    else if (this.entering) this.say('공룡 시대로 가는 중…');
    else if (!this.canMove) this.say('책상이나 바닥을 천천히 비추고, 동그라미가 보이면 화면을 톡 누르세요. 안 보이면 "바로 앞에 놓기"를 누르세요.');
    else this.say('');
  }

  private say(text: string, seconds = 0) {
    clearTimeout(this.messageTimer);
    $('ar-message').textContent = text;
    if (seconds) this.messageTimer = window.setTimeout(() => !this.ended && this.refresh(), seconds * 1000);
  }

  private async enterEra() {
    if (this.entering || this.stage.place === 'era') return;
    this.entering = true;
    const mine = ++this.eraToken;
    this.gestures.clear();
    this.refresh();
    let ok = true;
    try {
      await this.stage.loadEra();
    } catch {
      ok = false;
    }
    if (this.ended || this.ending || !this.entering || mine !== this.eraToken) return;
    this.entering = false;
    this.refresh();
    if (document.activeElement === $('ar-exit')) $('ar-place').focus();
    if (!ok) {
      this.say('배경을 불러오지 못했어요. 인터넷 연결을 확인해 주세요.', 4);
      return;
    }
    if (!this.tracking) {
      this.say('위치를 찾는 중이에요. 폰을 천천히 움직인 뒤 다시 눌러 주세요.', 4);
      return;
    }
    const dir = new THREE.Vector3();
    this.renderer.xr.getCamera().getWorldDirection(dir);
    this.eraOrigin.copy(this.cameraPos);
    this.lost.reset();
    const floor = this.floorY ?? this.cameraPos.y - EYE_HEIGHT;
    this.gestures.clear();
    this.stage.enterEra(this.cameraPos, Math.atan2(-dir.x, -dir.z), floor);
    this.refresh();
    this.say('제자리에서 폰을 돌려 둘러보세요. 걸어 다니지 마세요!', 5);
  }

  private leaveEra(reason = '', lostTrack = false) {
    // 위치를 놓친 채(또는 오래 놓쳤다가) 돌아오면 예전 자리 기준으로 헤롱이를 다시 세울 수 없으니, 다시 놓게 한다.
    if (lostTrack || !this.tracking) this.stage.unplace();
    this.gestures.clear();
    this.stage.leaveEra();
    this.refresh();
    if (reason) this.say(reason, 5);
  }

  /** 기기가 좌표 기준을 다시 잡으면 전에 놓은 자리와 시작 자리를 믿을 수 없다. */
  private onReset = () => {
    if (this.ended) return;
    // 진행 중인 전환과 이전 좌표를 모두 버리고 새 프레임을 기다린다.
    this.eraToken++;
    this.entering = false;
    this.tracking = false;
    this.reticle.visible = false;
    this.tapAt = -Infinity;
    this.gestures.clear();
    // 예전 좌표의 바닥 높이·시간 기준도 버린다.
    this.floorY = null;
    this.searching = 0;
    this.last = 0;
    this.lost.reset();
    this.closeSafety();
    if (this.stage.place === 'era') this.stage.leaveEra();
    this.stage.unplace();
    this.refresh();
    this.say('위치를 다시 잡았어요. 헤롱이를 다시 놓아 주세요.', 5);
  };

  private onSelect = () => {
    if (this.ending || this.entering || !this.modelReady || !$('ar-safety').hidden) return;
    if (this.stage.place !== 'real' || this.stage.placed) return;
    if (!this.tracking) {
      this.say('위치를 찾는 중이에요. 폰을 천천히 움직인 뒤 다시 눌러 주세요.', 4);
      return;
    }
    const tapped = this.last - this.tapAt < 400;
    if (tapped) this.put(this.tapPoint);
    else if (this.reticle.visible) this.put(this.reticle.position);
    else this.say('아직 평면을 못 찾았어요. 책상이나 바닥을 천천히 비추거나 "바로 앞에 놓기"를 누르세요.', 4);
  };

  private put(point: THREE.Vector3) {
    this.stage.putAt(point, this.cameraPos);
    this.reticle.visible = false;
    this.tapAt = -Infinity;
    this.refresh();
  }

  /** 평면을 못 찾아도 보고 있는 쪽 앞에 놓는다. */
  private placeAhead() {
    if (this.entering || this.stage.place !== 'real' || this.stage.placed || !this.modelReady) return;
    if (!this.tracking) {
      this.say('위치를 찾는 중이에요. 폰을 천천히 움직인 뒤 다시 눌러 주세요.', 4);
      return;
    }
    if (this.reticle.visible) {
      this.put(this.reticle.position);
      return;
    }
    const dir = new THREE.Vector3(this.forward.x, 0, this.forward.z);
    if (dir.lengthSq() < 1e-4) dir.set(0, 0, -1);
    dir.normalize();
    // 아래를 보고 있으면 시선을 따라, 아니면 조금 아래에 놓는다.
    const drop = Math.min(0.6, Math.max(0.25, 0.7 * Math.max(0, -this.forward.y)));
    this.put(this.cameraPos.clone().addScaledVector(dir, 0.7).add(new THREE.Vector3(0, -drop, 0)));
  }

  private frame = (time: number, frame?: XRFrame) => {
    if (!frame || this.ended) return;
    const elapsed = this.last ? Math.max(0, (time - this.last) / 1000) : 0;
    this.last = time;
    const space = this.renderer.xr.getReferenceSpace();
    const pose = space ? frame.getViewerPose(space) : undefined;
    const visible = (this.session.visibilityState ?? 'visible') === 'visible';
    this.tracking = visible && !!pose && !pose.emulatedPosition;
    if (pose) {
      const p = pose.transform.position;
      this.cameraPos.set(p.x, p.y, p.z);
      const o = pose.transform.orientation;
      this.forward.set(0, 0, -1).applyQuaternion(new THREE.Quaternion(o.x, o.y, o.z, o.w));
    }
    const floor = this.floorSpace && space ? frame.getPose(this.floorSpace, space) : undefined;
    if (floor) this.floorY = floor.transform.position.y;
    this.reticle.visible = false;
    // 위치를 제대로 모를 때는 놓을 자리를 찾지 않고, 앞서 누른 자리도 버린다.
    if (this.tracking) this.stage.setViewer(this.cameraPos);
    else {
      this.tapAt = -Infinity;
      this.gestures.clear();
    }
    if (this.stage.place === 'era') {
      const tooLong = this.lost.frame(time, this.tracking);
      const moved = Math.hypot(this.cameraPos.x - this.eraOrigin.x, this.cameraPos.z - this.eraOrigin.z);
      if (tooLong) this.leaveEra('위치를 놓쳐서 현실로 돌아왔어요.', true);
      else if (this.tracking && moved > SAFE_DISTANCE) this.leaveEra('너무 많이 움직여서 현실로 돌아왔어요. 주변을 확인하세요!');
    } else if (!this.stage.placed && space && this.tracking) {
      // 가려졌다 돌아온 첫 프레임의 긴 간격은 평면을 찾은 시간으로 치지 않는다.
      if (!this.resumed) this.searching += Math.min(elapsed, 0.1);
      this.aim(frame, space);
    }
    if (this.stage.placed) this.searching = 0;
    // 오래 멈췄다 돌아와도 동작이 한꺼번에 튀지 않게 애니메이션에만 상한을 둔다.
    // 위치 추적이 안 되거나 화면이 가려진 동안, 그리고 돌아온 첫 프레임에는 이동·높이·동작을 멈춘다(설계 10·11절).
    const dt = !visible || this.resumed || !this.tracking ? 0 : Math.min(0.1, elapsed);
    this.resumed = !visible;
    this.stage.update(dt, this.cameraPos);
    this.renderer.render(this.stage.scene, this.camera);
    this.petCheck(time);
    // 쓰다듬기·손이 끝나 이전 동작으로 돌아가면 버튼 표시도 바꾼다.
    this.pressed();
  };

  /** 결과의 위쪽 축이 하늘을 향하는 면(책상, 바닥)을 고른다. 오래 못 찾으면 눈보다 아래의 점도 받는다. */
  private surface(results: readonly XRHitTestResult[], space: XRReferenceSpace): THREE.Vector3 | null {
    let loose: THREE.Vector3 | null = null;
    for (const hit of results) {
      const t = hit.getPose(space)?.transform;
      if (!t) continue;
      const p = new THREE.Vector3(t.position.x, t.position.y, t.position.z);
      const up = t.matrix[5] ?? 0;
      if (up >= 0.85) return p;
      // 벽(위쪽 축이 거의 누움)과 천장은 끝까지 받지 않는다.
      if (!loose && up >= 0.4 && this.searching > 3 && p.y < this.cameraPos.y - 0.2 && p.distanceTo(this.cameraPos) < 3) loose = p;
    }
    return loose;
  }

  private aim(frame: XRFrame, space: XRReferenceSpace) {
    if (this.tapSource) {
      for (const tap of frame.getHitTestResultsForTransientInput(this.tapSource)) {
        const p = this.surface(tap.results, space);
        if (!p) continue;
        this.tapPoint.copy(p);
        this.tapAt = this.last;
      }
    }
    for (const source of this.hitSources) {
      const p = this.surface(frame.getHitTestResults(source), space);
      if (!p) continue;
      this.reticle.position.copy(p);
      this.reticle.scale.setScalar(Math.max(1, p.distanceTo(this.cameraPos)));
      this.reticle.visible = true;
      return;
    }
  }

  private finish() {
    this.ended = true;
    this.entering = false;
    // 화면과 버튼부터 되돌려, 뒤의 정리가 실패해도 다시 쓸 수 있게 한다.
    clearTimeout(this.messageTimer);
    this.abort.abort();
    this.gestures.clear();
    for (const h of this.ui.querySelectorAll('.ar-heart')) h.remove();
    this.closeSafety();
    this.ui.hidden = true;
    this.session.removeEventListener('select', this.onSelect);
    this.renderer.setAnimationLoop(null);
    for (const source of this.hitSources) cancel(source);
    if (this.tapSource) cancel(this.tapSource);
    this.stage.dispose();
    for (const o of [this.reticle, ...this.reticle.children]) (o as THREE.Mesh).geometry.dispose();
    (this.reticle.material as THREE.Material).dispose();
    this.renderer.dispose();
  }
}
