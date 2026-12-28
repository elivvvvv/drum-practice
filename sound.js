// 반복 재생과 메트로놈이 함께 쓰는 소리 장치.
let context;
let live = false; // 이 장치의 시계가 가는 것을 본 적이 있는지
let stale = false; // 다음에 누를 때 새로 만들지
let deadline = 0; // 장치를 기다리는 끝 시각. 겹쳐 기다리면 마지막 누름을 따른다.
let masterVolume = 1;
const outputs = new WeakMap();

export const getMasterVolume = () => masterVolume;

export function setMasterVolume(value) {
  masterVolume = value;
  outputs.get(context)?.gain.setTargetAtTime(value, context.currentTime, 0.01);
}

// 함께 듣기의 음악/클릭 비율을 먼저 맞추고, 마지막에 전체 음량을 적용한다.
export function audioOutput(device) {
  if (!outputs.has(device)) {
    const output = device.createGain();
    output.gain.value = masterVolume;
    output.connect(device.destination);
    outputs.set(device, output);
  }
  return outputs.get(device);
}

// 화면을 나갔다 오면 iOS가 장치를 멈춘 채 돌려주기도 한다. 되살리지 않고 새로 만든다.
globalThis.document?.addEventListener('visibilitychange', () => { if (document.hidden) stale = true; });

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

// 지금부터 이만큼 뒤에 첫 소리를 낸다. 이 안에 날 소리는 이미 난 것으로 보고 바꾸지 않는다.
// 화면 쪽이 읽는 시계는 출력 버퍼(baseLatency)만큼 늦을 수 있어, 버퍼가 큰 기기에서는 함께 늘린다.
export const leadOf = (context) => Math.max(0.02, (context.baseLatency || 0) + 0.01);

export const awake = () => live && !stale && context.state === 'running';

// 소리 장치가 정말 움직일 때까지 기다린다. 멈춰 있으면 reject하고, 다음에 누를 때 새로 만든다.
export async function wake() {
  const mine = audio();
  if (awake()) return;
  const from = mine.currentTime;
  void mine.resume().catch(() => {});
  deadline = performance.now() + 2000;
  while (performance.now() < deadline) {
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
