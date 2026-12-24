// 반복 재생과 메트로놈이 함께 쓰는 소리 장치.
let context;
let live = false; // 이 장치의 시계가 가는 것을 본 적이 있는지
let stale = false; // 다음에 누를 때 새로 만들지

// 화면을 나갔다 오면 iOS가 장치를 멈춘 채 돌려주기도 한다. 되살리지 않고 새로 만든다.
globalThis.document?.addEventListener('visibilitychange', () => { if (document.hidden) stale = true; });

// 재생이나 시작을 누를 때 부른다. iOS는 블루투스로 바뀐 뒤 켜져 있다고 하면서 소리를 안 내기도 해서, 누를 때마다 새로 만든다.
export const renew = () => { stale = true; };

// 처음 부를 때는 누르는 동작 안에서 불러야 Safari가 소리를 낸다.
export function audio() {
  if (context && (stale || (live && context.state !== 'running'))) {
    void context.close().catch(() => {});
    context = undefined;
  }
  if (!context) {
    live = stale = false;
    // 무음 모드에서도 음악 앱처럼 소리를 낸다.
    if (navigator.audioSession) navigator.audioSession.type = 'playback';
    context = new AudioContext({ latencyHint: 'interactive' });
  }
  if (context.state !== 'running') void context.resume().catch(() => {});
  return context;
}

export const awake = () => live && !stale && context.state === 'running';

// 소리 장치가 정말 움직일 때까지 기다린다. 멈춰 있으면 reject하고, 다음에 누를 때 새로 만든다.
export async function wake() {
  const mine = audio();
  const from = mine.currentTime;
  void mine.resume().catch(() => {});
  for (const until = performance.now() + 2000; performance.now() < until;) {
    await new Promise((resolve) => { setTimeout(resolve, 10); });
    if (mine !== context) return wake();
    if (mine.state === 'running' && mine.currentTime > from) {
      live = true;
      return;
    }
  }
  stale = true;
  throw new Error('소리 장치가 멈춰 있습니다.');
}

// 지금 귀에 들리는 소리의 context 시각. 화면은 이 시각에 맞춘다.
export const heardAt = () => context ? context.currentTime - (context.outputLatency || context.baseLatency || 0) : 0;
