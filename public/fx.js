// 横屏外壳、牌面、提示音、特效横幅。在 index.html 主脚本之后加载。
'use strict';

// ============ 强制横屏 ============
// 手机浏览器多数不允许网页锁方向，所以触屏设备上把整个游戏放进 iframe，竖着拿时旋转 90°。
// iframe 有自己的横屏视口，样式和触摸坐标都按横屏算；转动手机只改尺寸，不会重新加载。
function mountLandscapeShell() {
  if (window.top !== window.self || !matchMedia('(pointer: coarse)').matches) return false;
  document.documentElement.classList.add('shell');
  const probe = '<div id="safe-probe"></div>';
  document.body.innerHTML = probe + '<iframe id="shell-frame" allow="autoplay; fullscreen; screen-wake-lock" allowfullscreen></iframe>';
  const frame = document.getElementById('shell-frame');
  const layout = () => {
    const inset = getComputedStyle(document.getElementById('safe-probe'));
    const top = parseFloat(inset.paddingTop) || 0, bottom = parseFloat(inset.paddingBottom) || 0;
    const w = window.innerWidth, h = window.innerHeight;
    if (h > w) {
      Object.assign(frame.style, { width: `${h - top - bottom}px`, height: `${w}px`, left: `${w}px`, top: `${top}px`, transform: 'rotate(90deg)' });
    } else {
      Object.assign(frame.style, { width: `${w}px`, height: `${h}px`, left: '0px', top: '0px', transform: 'none' });
    }
  };
  layout();
  addEventListener('resize', layout);
  addEventListener('orientationchange', () => setTimeout(layout, 250));
  frame.src = location.href;
  return true;
}

// ============ 牌面 ============
const PIP_LAYOUT = {
  2: [[2,1],[2,7]], 3: [[2,1],[2,4],[2,7]],
  4: [[1,1],[3,1],[1,7],[3,7]], 5: [[1,1],[3,1],[2,4],[1,7],[3,7]],
  6: [[1,1],[3,1],[1,4],[3,4],[1,7],[3,7]], 7: [[1,1],[3,1],[2,2],[1,4],[3,4],[1,7],[3,7]],
  8: [[1,1],[3,1],[2,2],[1,4],[3,4],[2,6],[1,7],[3,7]],
  9: [[1,1],[3,1],[1,3],[3,3],[2,4],[1,5],[3,5],[1,7],[3,7]],
  10: [[1,1],[3,1],[2,2],[1,3],[3,3],[1,5],[3,5],[2,6],[1,7],[3,7]],
};
const COURT_ART = {
  11: '<path d="M20 4 34 9v12c0 9-7 14-14 17C13 35 6 30 6 21V9z"/><path class="cut" d="M20 11v19M13 18h14"/>',
  12: '<path d="M20 6c6 0 6 9 0 12 9-6 17 3 9 9-6 4-9-3-9-6 0 3-3 10-9 6-8-6 0-15 9-9-6-3-6-12 0-12z"/><path d="M10 34h20v4H10z"/>',
  13: '<path d="M5 12l8 8 7-13 7 13 8-8-3 20H8z"/><path d="M8 34h24v4H8z"/>',
};

function faceHTML(card) {
  const suit = SUIT_SYMBOLS[card.suit];
  if (COURT_ART[card.rank]) {
    return `<span class="face court"><svg viewBox="0 0 40 42" aria-hidden="true">${COURT_ART[card.rank]}</svg><i>${suit}</i></span>`;
  }
  if (card.rank === 14) return `<span class="face ace"><i>${suit}</i></span>`;
  const count = card.rank === 15 ? 2 : card.rank;
  const pips = (PIP_LAYOUT[count] || []).map(([col, row]) => `<i style="grid-area:${row}/${col}">${suit}</i>`).join('');
  return `<span class="face pips n${count}">${pips}</span>`;
}

// ============ 提示音（全部现场合成，不依赖音频文件） ============
let noiseBuffer = null;

function playNoise(parts) {
  if (soundMuted || soundVolume === 0 || !audioCtx || audioCtx.state !== 'running') return;
  const ctx = audioCtx;
  if (!noiseBuffer || noiseBuffer.sampleRate !== ctx.sampleRate) {
    noiseBuffer = ctx.createBuffer(1, ctx.sampleRate * 1.5, ctx.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }
  const start = ctx.currentTime + 0.012;
  parts.forEach(({ at = 0, dur, gain = 0.3, type = 'bandpass', freq, endFreq, q = 1, attack = 0.005 }) => {
    const src = ctx.createBufferSource(), filter = ctx.createBiquadFilter(), env = ctx.createGain();
    src.buffer = noiseBuffer;
    filter.type = type;
    filter.Q.value = q;
    filter.frequency.setValueAtTime(freq, start + at);
    if (endFreq) filter.frequency.exponentialRampToValueAtTime(endFreq, start + at + dur);
    env.gain.setValueAtTime(0.0001, start + at);
    env.gain.exponentialRampToValueAtTime(gain, start + at + attack);
    env.gain.exponentialRampToValueAtTime(0.0001, start + at + dur);
    src.connect(filter); filter.connect(env); env.connect(audioMaster);
    src.start(start + at);
    src.stop(start + at + dur + 0.02);
    src.onended = () => { src.disconnect(); filter.disconnect(); env.disconnect(); };
  });
}

const tone = (freq, at, dur, type = 'triangle', endFreq) => ({ freq, at, dur, type, endFreq });
const slap = at => {
  playNoise([{ at, dur: 0.07, gain: 0.55, freq: 2600, q: 0.8 }]);
  playToneSequence([tone(190, at, 0.09, 'sine', 70)], 0.3);
};

const SOUNDS = {
  play: () => slap(0),
  pass: () => playToneSequence([tone(330, 0, 0.05, 'square', 250), tone(300, 0.13, 0.06, 'square', 220)], 0.22),
  yield: () => playToneSequence([tone(660, 0, 0.16, 'sine'), tone(494, 0.14, 0.26, 'sine')], 0.16),
  normal4: () => { slap(0); slap(0.14); },
  gouji: () => { // 鼓点 + 铜管
    playToneSequence([tone(150, 0, 0.22, 'sine', 50)], 0.4);
    playToneSequence([tone(392, 0.08, 0.16, 'sawtooth'), tone(523, 0.2, 0.16, 'sawtooth'), tone(659, 0.32, 0.4, 'sawtooth'), tone(784, 0.32, 0.4, 'sawtooth')], 0.07);
  },
  kaidian: () => { // 锣 + 上行琶音
    playNoise([{ dur: 0.5, gain: 0.2, freq: 1800, q: 0.6 }]);
    playToneSequence([tone(220, 0, 1.3, 'sine', 214), tone(557, 0, 1.0, 'sine', 548), tone(911, 0, 0.7, 'sine')], 0.13);
    playToneSequence([523, 659, 784, 1046].map((f, i) => tone(f, 0.25 + i * 0.09, 0.22)), 0.13);
  },
  burn: () => { // 呼地一声起火 + 噼啪
    playNoise([{ dur: 0.75, gain: 0.5, type: 'lowpass', freq: 250, endFreq: 3200, attack: 0.28 }]);
    playNoise([0.25, 0.33, 0.37, 0.48, 0.55, 0.68, 0.74].map(at => ({ at, dur: 0.035, gain: 0.45, type: 'highpass', freq: 2500 })));
  },
  fanshao: () => {
    SOUNDS.burn();
    playToneSequence([tone(440, 0.1, 0.14, 'sawtooth'), tone(622, 0.25, 0.14, 'sawtooth'), tone(880, 0.4, 0.4, 'sawtooth')], 0.1);
  },
  jieshao: () => { // 泼水 + 铃声下行
    playNoise([{ dur: 0.6, gain: 0.45, type: 'highpass', freq: 5000, endFreq: 900 }]);
    playToneSequence([tone(1318, 0.2, 0.3, 'sine'), tone(988, 0.36, 0.3, 'sine'), tone(784, 0.52, 0.45, 'sine')], 0.14);
  },
  burnfail: () => playToneSequence([tone(311, 0, 0.28, 'sawtooth'), tone(293, 0.3, 0.28, 'sawtooth'), tone(277, 0.6, 0.6, 'sawtooth', 190)], 0.24),
  finish: () => playToneSequence([tone(784, 0, 0.1), tone(988, 0.1, 0.1), tone(1175, 0.2, 0.1), tone(1568, 0.3, 0.45)], 0.16),
  caught: () => playToneSequence([0, 1, 2].flatMap(i => [tone(932, i * 0.2, 0.09, 'square'), tone(622, i * 0.2 + 0.1, 0.09, 'square')]), 0.2),
  naoji: () => playToneSequence([tone(300, 0, 0.3, 'sine', 1500), tone(1500, 0.32, 0.14, 'sine', 900)], 0.18),
  peek: () => playToneSequence([tone(1760, 0, 0.12, 'sine'), tone(1760, 0.22, 0.3, 'sine')], 0.12),
  throw2: () => { playNoise([{ dur: 0.3, gain: 0.45, freq: 3000, endFreq: 300, q: 3, attack: 0.08 }]); slap(0.3); },
  strike: () => playToneSequence([tone(1800, 0, 0.14, 'sawtooth', 100), tone(1200, 0.12, 0.2, 'square', 80)], 0.11),
  tribute: () => playToneSequence([0, 0.09, 0.2].flatMap(at => [tone(2093, at, 0.12, 'sine'), tone(2794, at + 0.02, 0.1, 'sine')]), 0.09),
  secret: () => playToneSequence([tone(660, 0, 0.13), tone(990, 0.12, 0.2)], 0.15),
};

// 重要事件：横幅 + 人声播报（浏览器没有中文语音时只有音效）。
const CALLOUTS = {
  gouji: { text: '够级', kind: 'gold', named: true }, kaidian: { text: '开点', kind: 'green' },
  burn: { text: '烧牌', kind: 'fire', named: true }, fanshao: { text: '反烧', kind: 'fire', named: true },
  jieshao: { text: '解烧', kind: 'water', named: true }, burnfail: { text: '烧牌失败', kind: 'grey' },
  finish: { text: '走了', kind: 'gold' }, caught: { text: '抓到了', kind: 'fire' }, strike: { text: '突袭', kind: 'fire' },
};

let voiceOn = true;
try { voiceOn = localStorage.getItem('gouji.sound.voice') !== 'false'; } catch (_) {}

function say(text) {
  if (!voiceOn || soundMuted || soundVolume === 0 || !window.speechSynthesis) return;
  const utterance = new SpeechSynthesisUtterance(text);
  utterance.lang = 'zh-CN';
  utterance.rate = 1.15;
  utterance.volume = soundVolume;
  speechSynthesis.cancel();
  speechSynthesis.speak(utterance);
}

let bannerTimer = null;
function showCallout(type, who) {
  const info = CALLOUTS[type];
  const arena = document.getElementById('arena');
  if (!info || !arena) return;
  let el = document.getElementById('callout');
  if (!el) { el = document.createElement('div'); el.id = 'callout'; arena.appendChild(el); }
  // 横幅和播报稍等一下，让随后到达的牌局状态带来出牌人的名字。
  setTimeout(() => {
    const player = info.named && currentState?.tablePlay ? getPlayerName(currentState, currentState.tablePlay.player) : '';
    const name = who || player;
    el.className = '';
    el.innerHTML = `<strong></strong><span></span>`;
    el.firstChild.textContent = info.text;
    el.lastChild.textContent = name;
    void el.offsetWidth; // 重新触发动画
    el.className = `show ${info.kind}`;
    clearTimeout(bannerTimer);
    bannerTimer = setTimeout(() => { el.className = ''; }, 1500);
    say(who ? `${who}${info.text}` : info.text);
  }, 90);
}

playSoundCue = function (type, who) {
  (SOUNDS[type] || SOUNDS.secret)();
  showCallout(type, who);
};
playGoujiSound = () => SOUNDS.gouji();
playCaughtSound = () => playToneSequence([tone(490, 0, 0.13), tone(245, 0.15, 0.24)], 0.13); // 操作被拒绝

// “走了”和“烧牌失败”没有服务端事件，从前后两次牌局状态的差别里认出来。
let seenState = null;
const baseShowGame = showGame;
showGame = function (state) {
  const prev = seenState;
  seenState = state;
  baseShowGame(state);
  if (!prev || prev === state || prev.roundNumber !== state.roundNumber) return;
  for (let seat = 0; seat < 6; seat++) {
    const burnFailed = state.playerActions[seat]?.type === 'burn_fail' && prev.playerActions[seat]?.type !== 'burn_fail';
    if (burnFailed) playSoundCue('burnfail', getPlayerName(state, seat));
    else if (state.finished[seat] && !prev.finished[seat]) setTimeout(() => playSoundCue('finish', getPlayerName(state, seat)), 700);
  }
};

const baseShowTribute = showTributeOverlay;
showTributeOverlay = function (...args) {
  baseShowTribute(...args);
  SOUNDS.tribute();
};

function syncVoiceButton() {
  const button = document.getElementById('btn-voice');
  if (!button) return;
  button.textContent = voiceOn ? '🗣 播报' : '🗣 关';
  button.setAttribute('aria-pressed', String(voiceOn));
}
function toggleVoice() {
  voiceOn = !voiceOn;
  try { localStorage.setItem('gouji.sound.voice', String(voiceOn)); } catch (_) {}
  syncVoiceButton();
  if (voiceOn) say('语音播报已开启');
}
syncVoiceButton();
// iOS 要求第一次语音播报发生在用户操作里，先用一句空话激活。
addEventListener('pointerdown', () => window.speechSynthesis?.speak(new SpeechSynthesisUtterance('')), { once: true, capture: true });
