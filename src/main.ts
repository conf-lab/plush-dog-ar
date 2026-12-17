import '@google/model-viewer';
import type { ModelViewerElement } from '@google/model-viewer';
import './style.css';
import { arSupported, runAR } from './ar/session';
import { HERONGI, MOTIONS, modelUrl, type Clip, type Motion, type Side } from './herongi';

const $ = <T extends Element>(selector: string): T => {
  const el = document.querySelector<T>(selector);
  if (!el) throw new Error(`화면 요소가 없습니다: ${selector}`);
  return el;
};

const message = $<HTMLElement>('#message');
const retry = $<HTMLButtonElement>('#retry');
const viewer = $<ModelViewerElement>('#viewer');
const arButton = $<HTMLButtonElement>('#ar');
const arNote = $<HTMLElement>('#ar-note');
const arSimple = $<HTMLElement>('#ar-simple');
const moves = $<HTMLFieldSetElement>('#moves');
const handButton = $<HTMLButtonElement>('#move-hand');

const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

let loading = false;
let busyAR = false;
let webxr = false;
let checked = false;
let failures = 0;
let noteTimer = 0;
/** 고른 동작(단발 클립이 끝나면 돌아갈 곳) */
let chosen: Motion = 'idle';
/** 요청마다 오르는 번호. 늦게 온 finished·updateComplete를 버리는 데 쓴다(설계 24.5·25.1). */
let token = 0;
/** 지금 틀고 있는 단발 클립과 그것을 시작한 번호 */
let once: { clip: Clip; token: number } | null = null;
let sides: Side[] = [];

/** AR 지원 검사는 비동기라 모델을 다 불러온 뒤에도 바뀔 수 있다. */
function refreshAR() {
  const can = webxr || viewer.canActivateAR;
  arButton.hidden = !can || !viewer.loaded || loading;
  arNote.hidden = can || !viewer.loaded || !checked;
  // 간단한 AR(Scene Viewer·Quick Look)은 첫 동작(쉬기)이나 정지 모델만 보여 준다(설계 9절).
  arSimple.hidden = webxr || !can || !viewer.loaded || !checked;
}

function setMotion(next: Motion) {
  token++;
  once = null;
  chosen = next;
  for (const m of MOTIONS) $(`#move-${m}`).setAttribute('aria-pressed', String(m === next));
  viewer.animationName = next;
}

/** 단발 클립(쓰다듬기·손)을 처음부터 한 번 틀고, 끝나면 고른 동작으로 돌아간다. */
async function playOnce(clip: Clip) {
  const mine = ++token;
  once = { clip, token: mine };
  viewer.pause();
  viewer.animationName = clip;
  await viewer.updateComplete;
  if (mine !== token) return; // 그사이 다른 요청이 왔다
  viewer.currentTime = 0;
  viewer.play({ repetitions: 1, pingpong: false });
}

/** 같은 손 세 번 연속은 피한다(설계 19). */
function pickSide(): Side {
  const [a, b] = sides.slice(-2);
  let side: Side = Math.random() < 0.5 ? 'L' : 'R';
  if (a && a === b && side === a) side = a === 'L' ? 'R' : 'L';
  sides = [...sides.slice(-1), side];
  return side;
}

/** 움직임을 줄이도록 설정했으면 저절로 다시 움직이지 않는다. */
function resume() {
  if (!viewer.loaded || busyAR) return;
  if (reducedMotion.matches) viewer.pause();
  // 단발 동작(손·쓰다듬기) 중이면 한 번만 트는 설정을 지킨다(그냥 play()는 무한 반복으로 바꾼다).
  else if (once && once.token === token) viewer.play({ repetitions: 1, pingpong: false });
  else viewer.play();
}

function load() {
  // model-viewer는 실패한 주소도 캐시하므로, 실패한 뒤에는 주소를 바꿔 새로 받는다.
  const base = modelUrl();
  const url = failures ? `${base}?retry=${failures}` : base;
  loading = true;
  token++;
  once = null;
  moves.disabled = true;
  retry.hidden = true;
  arButton.hidden = true;
  message.textContent = '헤롱이를 불러오는 중…';
  viewer.autoplay = false;
  viewer.animationName = 'idle';
  viewer.setAttribute('src', url);
}

for (const m of MOTIONS) {
  $(`#move-${m}`).addEventListener('click', () => {
    setMotion(m);
    viewer.play();
  });
}

handButton.addEventListener('click', () => {
  if (!viewer.loaded) return;
  void playOnce(pickSide() === 'L' ? 'pawL' : 'pawR');
});

viewer.addEventListener('finished', () => {
  const o = once;
  if (!o || o.token !== token || viewer.animationName !== o.clip) return;
  if (viewer.currentTime < HERONGI.seconds[o.clip] - 0.05) return;
  setMotion(chosen);
  resume();
});

// 모델을 톡 누르면 쓰다듬기(회전 드래그와 구분: 6px 이하, 0.5초 이내, 설계 23.6).
let press: { id: number; x: number; y: number; t: number; dev: number } | null = null;
viewer.addEventListener('pointerdown', (e) => {
  if (!press) press = { id: e.pointerId, x: e.clientX, y: e.clientY, t: e.timeStamp, dev: 0 };
});
viewer.addEventListener('pointermove', (e) => {
  if (press && e.pointerId === press.id) press.dev = Math.max(press.dev, Math.hypot(e.clientX - press.x, e.clientY - press.y));
});
viewer.addEventListener('pointercancel', (e) => {
  if (press && e.pointerId === press.id) press = null;
});
viewer.addEventListener('pointerup', (e) => {
  const p = press;
  if (!p || e.pointerId !== p.id) return;
  press = null;
  const dev = Math.max(p.dev, Math.hypot(e.clientX - p.x, e.clientY - p.y));
  if (!viewer.loaded || loading || busyAR || dev > 6 || e.timeStamp - p.t > 500) return;
  if (!viewer.positionAndNormalFromPoint(e.clientX, e.clientY)) return;
  void playOnce('pet');
});

retry.addEventListener('click', () => !loading && load());

viewer.addEventListener('load', () => {
  loading = false;
  moves.disabled = false;
  message.textContent = '';
  setMotion('idle');
  resume();
  refreshAR();
  clearInterval(noteTimer);
  noteTimer = window.setInterval(refreshAR, 1500);
});

viewer.addEventListener('error', (e: Event) => {
  // 렌더링 오류 등도 이 이벤트로 오므로, 모델 로드 실패만 처리한다.
  const detail = (e as CustomEvent<{ type?: string }>).detail;
  if (detail?.type !== 'loadfailure') return;
  loading = false;
  failures++;
  moves.disabled = true;
  arButton.hidden = true;
  viewer.removeAttribute('src');
  message.textContent = '헤롱이를 불러오지 못했어요. 인터넷 연결을 확인하고 다시 불러와 주세요.';
  retry.hidden = false;
});

reducedMotion.addEventListener('change', resume);

arButton.addEventListener('click', async () => {
  if (busyAR || !viewer.loaded) return;
  if (!webxr) {
    // 간단한 AR(Scene Viewer·Quick Look). 아이폰은 여는 동안 모델을 변환하므로 연타를 막는다.
    busyAR = true;
    arButton.disabled = true;
    message.textContent = '';
    viewer.pause();
    try {
      await viewer.activateAR();
    } catch (e) {
      console.error(e);
      message.textContent = 'AR을 열지 못했어요. 잠시 뒤 다시 시도해 주세요.';
    } finally {
      busyAR = false;
      arButton.disabled = false;
      // 외부 AR로 넘어갔으면 돌아올 때 visibilitychange에서 다시 움직인다.
      if (document.visibilityState === 'visible') resume();
    }
    return;
  }
  busyAR = true;
  arButton.disabled = true;
  viewer.pause(); // AR 중에는 3D 보기를 멈춘다(폰 성능).
  try {
    await runAR();
    message.textContent = '';
  } catch (e) {
    console.error(e);
    const denied = e instanceof DOMException && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
    const fallback = !denied && viewer.canActivateAR;
    if (fallback) webxr = false;
    if (denied) message.textContent = 'AR을 시작하지 못했어요. 카메라 권한을 허용해 주세요.';
    else if (fallback) message.textContent = '이 기기에서는 버튼이 있는 AR을 쓸 수 없어요. 다시 누르면 간단한 AR로 열어요.';
    else message.textContent = 'AR을 시작하지 못했어요. 기기의 AR 지원(ARCore)을 확인해 주세요.';
    refreshAR();
  } finally {
    busyAR = false;
    arButton.disabled = false;
    resume();
  }
});

document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') resume();
  else if (!busyAR && viewer.loaded) viewer.pause();
});

viewer.addEventListener('ar-status', (e: Event) => {
  const s = (e as CustomEvent<{ status: string }>).detail.status;
  if (s === 'failed' || s === 'not-presenting') resume();
  if (s === 'failed' && viewer.hasAttribute('src') && !webxr && !loading) {
    message.textContent = 'AR을 시작하지 못했어요. 카메라 권한과 기기의 AR 지원(ARCore)을 확인해 주세요.';
  }
});

void arSupported().then((ok) => {
  webxr = ok;
  checked = true;
  refreshAR();
});

load();
