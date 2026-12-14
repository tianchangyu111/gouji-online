// 只在独立特效层播放，不改手牌，也不触发牌桌重绘。
const pranks = (() => {
  const $ = id => document.getElementById(id);
  const layer = $('reaction-layer');
  const box = $('prank-box');
  const reflect = $('btn-reflect');
  const veil = $('hand-veil');
  const obscured = new Set();
  const enabled = $('prank-enabled');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const items = {
    tomato: ['扔番茄', '请你吃个西红柿！', '#ff5e3f'],
    scallion: ['敲大葱', '给你醒醒脑！', '#a0ed51'],
    flower: ['送朵花', '这手牌，漂亮！', '#ff7ca5'],
    tea: ['敬杯茶', '大佬，喝茶！', '#ffcf79'],
  };
  const icon = kind => `<svg aria-hidden="true" viewBox="0 0 64 64"><use href="/assets/props.svg#${kind}"/></svg>`;
  let target = -1, round = null, readyAt = 0, latest = null, menuTimer, reflectTimer, demoTimer, veilTimer;
  try { enabled.checked = localStorage.getItem('gouji.pranks') !== 'off'; } catch {}
  enabled.onchange = () => {
    try { localStorage.setItem('gouji.pranks', enabled.checked ? 'on' : 'off'); } catch {}
    if (!enabled.checked) cancelEffects();
  };

  $('prank-items').innerHTML = Object.entries(items).map(([key, [label]]) =>
    `<button data-prank="${key}">${icon(key)}${label}</button>`).join('');
  function close() {
    clearInterval(menuTimer);
    box.hidden = true;
    $('btn-pranks').setAttribute('aria-expanded', 'false');
  }
  function clearReflect() {
    clearInterval(reflectTimer);
    latest = null;
    reflect.hidden = true;
  }
  function cancelEffects() {
    close();
    clearReflect();
    clearTimeout(demoTimer);
    clearTimeout(veilTimer);
    veil.replaceChildren();
    layer.replaceChildren();
  }
  function reset() {
    cancelEffects();
    obscured.clear();
    round = null;
    target = -1;
    readyAt = 0;
  }
  function available(seat) {
    return currentState?.players.some(p => p.seat === seat && !p.offline && seat !== mySeat);
  }
  function fillPlayers() {
    const players = currentState.players.filter(p => p.seat !== mySeat);
    if (!available(target)) target = players.find(p => !p.offline)?.seat ?? -1;
    $('prank-players').replaceChildren(...players.map(p => {
      const b = document.createElement('button');
      b.disabled = !!p.offline;
      b.dataset.target = p.seat;
      b.setAttribute('aria-pressed', String(target === p.seat));
      b.innerHTML = `<span class="mini-face face-${p.seat}"></span><span></span>`;
      b.lastChild.textContent = p.offline ? '掉线' : p.name;
      b.title = p.name;
      return b;
    }));
    tickMenu();
  }
  function tickMenu() {
    const left = Math.ceil((readyAt - performance.now()) / 1000);
    for (const b of $('prank-items').children) b.disabled = left > 0 || target < 0;
    $('prank-hint').textContent = left > 0 ? `还有 ${left} 秒就能再送` : target < 0
      ? '等朋友重连后再来吧' : obscured.has(target) || currentState.finished[target]
      ? '本局不再挡住对方手牌 · 只播动画' : '番茄或大葱首次命中挡牌 2.5 秒 · 可反弹';
  }
  function open(seat) {
    if (!currentState || currentState.ended) return;
    closePanels();
    if (!enabled.checked) return toast('整活已关闭，可在设置里开启');
    target = seat;
    fillPlayers();
    box.hidden = false;
    $('btn-pranks').setAttribute('aria-expanded', 'true');
    menuTimer = setInterval(tickMenu, 250);
  }
  $('player-labels').addEventListener('click', e => {
    const avatar = e.target.closest('.seat-avatar:not(:disabled)');
    if (avatar) open(Number(avatar.dataset.seat));
  });
  $('btn-pranks').onclick = () => box.hidden ? open((mySeat + 3) % 6) : close();
  $('close-pranks').onclick = close;
  $('prank-players').onclick = e => {
    const b = e.target.closest('button');
    if (!b || b.disabled) return;
    target = Number(b.dataset.target);
    fillPlayers();
  };
  $('prank-items').onclick = e => {
    const b = e.target.closest('button');
    if (!b || b.disabled || !available(target)) return;
    const kind = b.dataset.prank;
    close();
    if (preview) {
      const event = {kind, from:mySeat, target, roundNumber:round};
      receive(event);
      if (kind === 'tomato' || kind === 'scallion') {
        obscured.add(event.target);
        demoTimer = setTimeout(() => receive({...event, from:event.target, target:mySeat,
          reflected:true, obscure:!obscured.has(mySeat)}), 1500);
      }
    } else if (socket.connected) {
      socket.emit('table_prank', {kind, target});
    } else toast('正在重连，请稍后再试');
  };
  reflect.onclick = () => {
    if (latest && socket?.connected) socket.emit('prank_reflect', {id:latest.id});
    clearReflect();
  };

  function point(seat) {
    const rect = layer.getBoundingClientRect();
    const avatar = document.querySelector(`.seat-avatar[data-seat="${seat}"]`)?.getBoundingClientRect();
    if (!avatar) return {x:rect.width / 2,y:rect.height / 2};
    return {x: avatar.left - rect.left + avatar.width/2, y: avatar.top - rect.top + avatar.height/2};
  }

  function piece(cls, pos) {
    const el = document.createElement('div');
    el.className = cls;
    el.style.left = pos.x + 'px';
    el.style.top = pos.y + 'px';
    layer.appendChild(el);
    return el;
  }

  function animate(el, frames, duration, done) {
    const end = () => {
      if (!el.isConnected) return;
      el.remove();
      done?.();
    };
    if (!el.animate || reduced.matches) return setTimeout(end, 1000);
    const animation = el.animate(frames, {duration, easing:'linear', fill:'forwards'});
    animation.onfinish = end;
  }

  function bubble(text, pos, color) {
    const x = Math.max(75, Math.min(layer.clientWidth - 75, pos.x));
    const y = pos.y < layer.clientHeight / 2 ? pos.y + 45 : pos.y - 45;
    const el = piece('reaction-bubble', {x,y});
    el.textContent = text;
    el.style.borderColor = color;
    animate(el, [{opacity:0,scale:'.6'}, {opacity:1,scale:'1.08',offset:.12},
      {scale:'1',opacity:1,offset:.8}, {opacity:0,translate:'0 -10px'}],1400);
  }

  function fly(from, to, art, done) {
    if (reduced.matches) return done();
    const el = piece('flying-prop', from);
    el.innerHTML = art;
    // 抛物线的高度随座位调整，避免靠上两家互扔时飞出桌外。
    const arc = Math.min(130, layer.clientHeight * .3, (from.y + to.y) * .4);
    const frames = Array.from({length: 19}, (_,i) => {
      const t = i/18, lift = 4*t*(1-t);
      const x = (to.x-from.x)*t, y = (to.y-from.y)*t - arc*lift;
      return {transform:`translate(${x}px,${y}px) rotate(${(to.x > from.x ? 1 : -1)*360*t}deg) scale(${.62+.63*lift})`};
    });
    animate(el, frames, 580, done);
  }

  function impact(kind, pos, reflected) {
    const [, text, color] = items[kind];
    const mark = piece('prop-mark ' + kind, pos);
    if (kind !== 'tomato') mark.innerHTML = icon(kind);
    animate(mark,[{scale:'.65'}, {scale:'1.25',offset:.18},{scale:'1',opacity:1,offset:.75},{opacity:0}],870);
    if (!reduced.matches) for (let j=0; j<10; j++) {
      const bit = piece('prop-bit', pos);
      bit.style.background = j%3 ? color : '#ffdf82';
      const theta = 2*Math.PI*j/10, r = 26 + 25*Math.random();
      animate(bit,[{opacity:1},{opacity:0,transform:`translate(${r*Math.sin(theta)}px,${r*Math.cos(theta)+8}px) scale(.3)`}],510);
    }
    bubble(reflected ? '原路奉还！' : text, pos, color);
    if (kind === 'flower' || kind === 'tea') playToneSequence([tone(587,0,.12),tone(880,.1,.25)],.11);
    else playToneSequence([tone(340,0,.16,'triangle',85)],.2);
  }

  function obscureHand(kind) {
    if (!currentState?.myHand.length || currentState.ended || !enabled.checked) return;
    const mark = document.createElement('div');
    mark.className = 'hand-hit ' + kind;
    mark.innerHTML = kind === 'tomato'
      ? '<svg viewBox="0 0 300 120" preserveAspectRatio="none"><use href="/assets/props.svg#splat"/></svg>'
      : icon('scallion') + icon('scallion');
    veil.replaceChildren(mark);
    clearTimeout(veilTimer);
    veilTimer = setTimeout(() => mark.remove(), 2500);
  }

  function receive(event) {
    const {from,target:to,kind,reflected,roundNumber} = event;
    if (!currentState || roundNumber !== round || !Object.hasOwn(items,kind)) return;
    if (event.obscure) obscured.add(to);
    if (!enabled.checked) return;
    if (from === mySeat && !reflected) readyAt = performance.now() + (preview ? 1500 : 5000);
    if (to === mySeat) {
      clearReflect();
      if (!reflected && (kind === 'tomato' || kind === 'scallion')) {
        latest = event;
        const until = performance.now() + 4000;
        const tick = () => {
          const left = Math.ceil((until - performance.now())/1000);
          if (left <= 0) return clearReflect();
          reflect.textContent = `↩ 反弹给${getPlayerName(currentState,from)} · ${left}s`;
          reflect.hidden = false;
        };
        tick();
        reflectTimer = setInterval(tick, 100);
      }
    }
    fly(point(from), point(to), icon(kind), () => {
      impact(kind, point(to), reflected);
      if (to === mySeat && event.obscure) obscureHand(kind);
    });
  }

  function skill(data) {
    if (!enabled.checked || !currentState || currentState.ended || data?.from == null) return;
    const pos = point(data.from);
    if (['naoji','caught','throw2'].includes(data.type)) {
      const pool = point(data.source);
      const discard = data.type === 'throw2';
      fly(discard ? pos : pool, discard ? pool : pos, '<i class="stolen-card">♠</i>', () => {});
    }
    const line = { naoji:'嘿嘿，顺一张！', caught:'当场逮住！', peek:'让我瞅一眼', throw2:'少了两组？', strike:'就你了！' }[data.type];
    if (line) bubble(line, pos, '#ffd266');
  }
  function sync(state) {
    if (round !== state.roundNumber) reset();
    round = state.roundNumber;
    for (const seat of state.obscuredSeats || []) obscured.add(seat);
    if (latest && !available(latest.from)) clearReflect();
    if (!box.hidden) fillPlayers();
  }
  return {close, reset, cancelEffects, sync, skill, receive};
})();
