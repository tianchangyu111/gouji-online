const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const repo = process.env.GOUJI_TEST_REPO || path.resolve(__dirname, '..');

function harness() {
  const realRequire = createRequire(path.join(repo, 'server.js'));
  const events = [], timers = new Map();
  const sockets = new Map();
  let onConnection, clock = 100000, timerId = 0;
  let seed=123456789;
  const seededMath=Object.create(Math);
  seededMath.random=()=>{ seed=(Math.imul(seed,1664525)+1013904223)>>>0; return seed/4294967296; };
  class Clock extends Date { static now() { return clock; } }
  class SocketServer {
    sockets = { sockets };
    on(name, fn) { if (name === 'connection') onConnection = fn; }
    to(id) { return { emit(name, data) { events.push({ id, name, data: JSON.parse(JSON.stringify(data)) }); } }; }
  }
  const ctx = vm.createContext({
    __dirname: repo, console: { ...console, error: (event, err) => { throw err; } }, Date: Clock, Math: seededMath,
    require: name => name === 'socket.io' ? { Server: SocketServer } : realRequire(name),
    setTimeout: (fn, delay) => { timers.set(++timerId, { fn, delay }); return timerId; },
    clearTimeout: id => timers.delete(id),
  });
  const source = fs.readFileSync(path.join(repo, 'server.js'), 'utf8');
  vm.runInContext(source.slice(0, source.indexOf('const PORT =')), ctx);
  const run = code => vm.runInContext(code, ctx);
  run(`let idSeq = 1000;
    function cards(ranks) { return ranks.map(rank => ({rank, suit: rank >= 16 ? -1 : 0, id: idSeq++})); }
    function fresh(ranks = [], seat = 0) {
      const room = rooms[createRoom('p0', '玩家0')];
      room.players = Array.from({length:6}, (_, seat) => ({id:'p'+seat, name:'玩家'+seat, seat}));
      room.game = createGameState(Array.from({length:6}, (_, i) => cards(ranks[i] || [8,4,3])), seat, 1, [], [], room.players);
      room.state = 'playing';
      return room;
    }
    let r;
  `);
  return {
    run, events, timers,
    json(code) { return JSON.parse(JSON.stringify(run(code))); },
    advance(ms) { clock += ms; },
    fire(id) { const timer = timers.get(id); assert.ok(timer, 'timer exists'); timers.delete(id); clock += timer.delay; timer.fn(); },
    socket(id) {
      const handlers = new Map();
      const joined = new Set();
      const socket = {id, on: (event, fn) => handlers.set(event, fn), join: code => joined.add(code),
        leave: code => joined.delete(code), emit: (name, data) => events.push({id,name,data})};
      sockets.set(id, socket);
      onConnection(socket);
      return { joined, emit: (event, data) => handlers.get(event)(data), last: event => events.findLast(e => e.id === id && e.name === event)?.data };
    },
  };
}

test('two 2s require two strictly higher specials, independent of order', () => {
  const h = harness();
  for (const ranks of [[16,15], [15,16], [17,15], [15,15]]) assert.equal(h.run(`canBeat(cards(${JSON.stringify(ranks)}), cards([15,15]))`), false);
  for (const ranks of [[16,16], [17,16], [17,17]]) assert.equal(h.run(`canBeat(cards(${JSON.stringify(ranks)}), cards([15,15]))`), true);
  assert.equal(h.run('canBeat(cards([17,17]), cards([17]))'), true);
  assert.equal(h.run('canBeat(cards([16]), cards([15]))'), true);
});

test('2 fills an ordinary rank without increasing its strength or creating pure kaidian', () => {
  const h = harness();
  assert.equal(h.run('analyzePlay(cards([5,5,5,5,5,15])).coreCount'), 6);
  assert.equal(h.run('canBeat(cards([5,5,5,5,5,15]),cards([5,5,5,5,5,5]))'), false);
  assert.equal(h.run('canBeat(cards([6,6,6,6,6,15]),cards([5,5,5,5,5,15]))'), true);
  assert.equal(h.run('isGoujiPlay(cards([13,15]))'), true);
  assert.equal(h.run('isPureGoujiPlay(cards([13,15]))'), false);
  h.run('r=fresh([[5,5,5,5,5,15,3]]);');
  assert.equal(h.run('processPlay(r,0,r.game.hands[0].filter(c=>c.rank!==3).map(c=>c.id)).ok'), true);
});

test('every standard, lucky and good deal has 54 unique cards and exactly one 3 per seat', () => {
  const h = harness();
  h.run(`for(let i=0;i<120;i++) {
    const hands = deal(i%3 === 0 ? i%6 : -1, i%3 === 1 ? i%6 : -1, (i+1)%6);
    if(hands.some(hand=>hand.length!==54 || hand.filter(c=>c.rank===3).length!==1)) throw Error('Bad deal '+i);
    if(new Set(hands.flat().map(c=>c.id)).size!==324) throw Error('Duplicate cards');
  }`);
});

test('tributes, returns and point tribute draws preserve the reserved 3', () => {
  const h = harness();
  h.run('r=fresh(); r.pendingTribute=[{from:1,to:0,count:2,type:"落贡"}]; startRound(Object.assign(r,{state:"waiting"}));');
  h.run('while(getCurrentReturnTask(r.game)) { const t=getCurrentReturnTask(r.game); finalizeReturnTask(r,t,getLowestCards(r.game.hands[t.owedBy],t.count),true); }');
  assert.equal(h.run('r.game.hands.every(hand=>hand.filter(c=>c.rank===3).length===1)'), true);
  assert.equal(h.run('getRandomCardsExcludingTribute(cards([3,5,6]),3).some(c=>c.rank===3)'), false);
});

test('20 second turns retain their deadline across off-turn updates, including banwei', () => {
  const h = harness();
  h.run('r=fresh(); r.playerEquipment[0]={id:"banwei", used:false}; scheduleTurnTimer(r);');
  assert.equal(h.run('r.game.turnEndsAt'), 120000);
  const id = h.run('r.turnTimer');
  h.advance(3500);
  h.run('scheduleTurnTimer(r);');
  assert.equal(h.run('r.turnTimer'), id);
  assert.equal(h.run('getStateForPlayer(r,0).turnRemainingMs'), 16500);
  h.run('r.game.currentPlayer=5; scheduleTurnTimer(r);');
  assert.equal(h.run('r.game.turnEndsAt'), 123500);
});

test('opponents counts are omitted by default and unlocked only for the requesting player', () => {
  const h = harness(), host = h.socket('host');
  host.emit('create_bot_room', {name:'玩家',seriesMode:'five'});
  const code = host.last('room_joined').code;
  host.emit('cheat_toggle');
  assert.equal(h.run(`rooms['${code}'].cheatArmed`), false);
  host.emit('secret_unlock', {password:'wrong'});
  assert.equal(h.run(`rooms['${code}'].countViewers.size`), 0);
  host.emit('start_game');
  assert.deepEqual(host.last('game_state').handCounts.slice(1), [null,null,null,null,null]);
  host.emit('secret_unlock', {password:'765213830'});
  assert.equal(host.last('game_state').handCounts.every(Number.isInteger), true);
  assert.equal(h.run(`getStateForPlayer(rooms['${code}'],1).handCounts[0]`), null);
  host.emit('cheat_toggle');
  assert.equal(h.run(`rooms['${code}'].cheatArmed`), true);
  host.emit('secret_counts', {enabled:false});
  assert.equal(host.last('game_state').handCounts[1], null);
});

test('an exhausted team ends the game and remaining hands determine the final positions', () => {
  const h = harness();
  h.run('r=fresh([[5,6,7,8],[3],[5,6],[3],[5,6,7],[3]]); r.game.rankings=[1,3,5]; r.game.finished=[false,true,false,true,false,true];');
  assert.equal(h.run('maybeGameOver(r.game)'), true);
  assert.deepEqual(h.json('r.game.rankings'), [1,3,5,2,4,0]);
  assert.equal(h.run('r.game.finished.every(Boolean)'), true);
  assert.equal(h.run('r.game.winningTeam'), 'B');
  assert.equal(h.run('maybeGameOver(r.game)'), true);
  assert.equal(h.run('r.game.rankings.length'), 6);
});

test('five game series advances automatically and stops after game five; unlimited continues', () => {
  const h = harness();
  h.run('r=fresh();');
  for (let round=1; round<=5; round++) {
    h.run('r.game.rankings=[0,2,4,1,3,5]; r.game.finished.fill(true); finishGame(r);');
    assert.equal(h.run('r.seriesCompleted'), round);
    h.run('finishGame(r);');
    assert.equal(h.run('r.seriesCompleted'), round, 'settlement is idempotent');
    if(round<5) { const id=h.run('r.seriesTimer'); assert.equal(h.timers.get(id).delay,5000); h.fire(id); assert.equal(h.run('r.state'),'playing'); }
    else assert.equal(h.run('r.seriesTimer'), null);
  }
  h.run('r=fresh(); r.seriesMode="unlimited"; r.seriesCompleted=99; r.game.rankings=[0,2,4,1,3,5]; finishGame(r);');
  h.fire(h.run('r.seriesTimer'));
  assert.equal(h.run('r.state'), 'playing');
  assert.equal(h.run('r.seriesCompleted'),100);
});

test('pure gouji opens dian; attached 2 cannot open it; normal four and pass decline it', () => {
  const h = harness();
  for (const choice of ['kaidian','normal4','pass']) {
    h.run('r=fresh([[13,13,4,4,3]]); processPlay(r,0,r.game.hands[0].filter(c=>c.rank===13).map(c=>c.id)); processPass(r,3);');
    assert.equal(h.run('r.game.canKaiDian'),0);
    assert.equal(h.run(choice==='pass' ? 'processPass(r,0).ok' : `processPlay(r,0,r.game.hands[0].filter(c=>c.rank===4).map(c=>c.id),'${choice}').ok`),true);
    assert.equal(h.run('r.game.openedDian[0]'), choice==='kaidian');
    if(choice==='kaidian') assert.equal(h.run('r.game.playerActions[0].isKaiDian'),true);
  }
  h.run('r=fresh([[13,15,4,3]]); processPlay(r,0,r.game.hands[0].filter(c=>[13,15].includes(c.rank)).map(c=>c.id)); processPass(r,3);');
  assert.equal(h.run('r.game.canKaiDian'),-1);
});

test('burn continues as a new lead with a king; the final 3 completes the burn', () => {
  const h = harness();
  h.run('r=fresh([[5,16,3]]); r.game.activeBurns[0]={victim:1}; r.game.tablePlay={player:0,cards:cards([14,14,17]),isShao:true};');
  assert.equal(h.run('processPlay(r,0,r.game.hands[0].filter(c=>c.rank!==3).map(c=>c.id)).ok'),true);
  assert.equal(h.run('r.game.currentPlayer'),0);
  assert.equal(h.run('chooseTimeoutLeadIds(r.game,0).length'),1);
  assert.equal(h.run('processPlay(r,0,r.game.hands[0].map(c=>c.id)).ok'),true);
  assert.equal(h.run('r.game.finished[0]'),true);
  assert.equal(h.run('r.game.activeBurns[0]'),null);
  assert.equal(h.run('r.burnTributeDebt[1]'),1);
});

test('final 3 can finish on a new lead while mixing 3 with 2 is rejected', () => {
  const h = harness();
  h.run('r=fresh([[3]]);');
  assert.equal(h.run('processPlay(r,0,r.game.hands[0].map(c=>c.id)).ok'),true);
  h.run('r=fresh([[3,15]]);');
  assert.equal(h.run('processPlay(r,0,r.game.hands[0].map(c=>c.id)).ok'),false);
});

test('completed fan-shao cannot restore a burn or turn for a finished seat', () => {
  const h=harness();
  h.run('r=fresh([[13,16],[3,5],[8,3],[8,3],[8,3],[8,3]],1); r.game.tablePlay={player:1,cards:cards([12,16]),isShao:true}; r.game.activeBurns[1]={victim:0};');
  assert.equal(h.run('processPlay(r,0,r.game.hands[0].map(c=>c.id)).ok'),true);
  assert.equal(h.run('r.game.finished[0]'),true);
  assert.equal(h.run('r.game.activeBurns[0]'),null);
  assert.notEqual(h.run('r.game.currentPlayer'),0);
});

test('eligible players can interrupt for an initial burn; 2 does not replace a king', () => {
  const h=harness();
  h.run('r=fresh([[13,13,3],[8,4,3],[14,16,3],[8,4,3],[8,4,3],[8,4,3]],3); r.game.tablePlay={player:0,cards:cards([13,13]),isGouji:true,isPureGouji:true};');
  assert.equal(h.run('getStateForPlayer(r,0).canBurn'),false);
  assert.equal(h.run('getStateForPlayer(r,1).canBurn'),false);
  assert.equal(h.run('getStateForPlayer(r,2).canBurn'),true);
  assert.equal(h.run('processPlay(r,2,r.game.hands[2].filter(c=>c.rank!==3).map(c=>c.id)).ok'),true);
  assert.equal(h.run('r.game.activeBurns[2].victim'),0);
  assert.equal(h.run('isShaoPlay(cards([14,15]))'),false);
  assert.equal(h.run('isShaoPlay(cards([14,16]))'),true);
  assert.equal(h.run('chooseAutoBeatIds({hands:[cards([17,17,3])]},0,cards([17])).length'),2);
});

test('full bot games and automatic tribute rounds make progress to settlement', () => {
  const h=harness();
  h.run(`
    for(let sample=0;sample<20;sample++) {
      r=fresh(); r.state='waiting';
      r.players.forEach(p=>{p.isBot=true;}); r.botMode=true;
      startRound(r);
      for(let round=0;round<3;round++) {
        let previous='', unchanged=0, steps=0;
        while(r.state==='playing' && steps++<1200) {
          runBotStep(r);
          const snapshot=JSON.stringify([r.game.currentPlayer,r.game.tablePlay,r.game.passedThisRound,r.game.hands.map(h=>h.length),r.game.finished,r.game.canKaiDian,getCurrentReturnTask(r.game),getCurrentBuyFourTask(r.game)]);
          unchanged=snapshot===previous ? unchanged+1 : 0;
          if(unchanged>3) throw Error('Stalled bot game '+sample+': '+snapshot);
          previous=snapshot;
        }
        if(r.state!=='gameover') throw Error('Did not finish '+sample);
        if(r.game.rankings.length!==6 || new Set(r.game.rankings).size!==6) throw Error('Invalid final rankings');
        if(round<2) startRound(r);
      }
    }
  `);
});

function sixPlayers(h) {
  const host = h.socket('host');
  host.emit('create_room', { name: '房主' });
  const code = host.last('room_joined').code;
  const sockets = [host];
  for (let i = 1; i < 6; i++) {
    const s = h.socket('p' + i + 'x');
    s.emit('join_room', { code, name: '玩家' + i });
    sockets.push(s);
  }
  return { code, sockets };
}

test('malformed events are ignored instead of throwing; names are sanitised', () => {
  const h = harness(), a = h.socket('a');
  for (const event of ['create_room', 'create_bot_room', 'join_room', 'rejoin', 'play_cards', 'return_tribute', 'jiang_throw']) {
    for (const payload of [undefined, null, 5, { code: 7, name: {}, cardIds: 'x' }]) assert.doesNotThrow(() => a.emit(event, payload));
  }
  a.emit('create_room', { name: '<img src=x onerror=alert(1)>' });
  assert.doesNotMatch(a.last('room_joined').players[0].name, /[<>]/);
});

test('a disconnected player keeps the seat and can rejoin with the token', () => {
  const h = harness(), { code, sockets } = sixPlayers(h);
  sockets[0].emit('start_game');
  const token = sockets[3].last('room_joined').token;
  sockets[3].emit('disconnect');
  assert.equal(h.run(`rooms['${code}'].players.length`), 6);
  const stranger = h.socket('stranger');
  stranger.emit('rejoin', { code, token: 'wrong' });
  assert.ok(stranger.last('rejoin_failed'));
  const back = h.socket('back');
  back.emit('rejoin', { code, token });
  assert.equal(back.last('room_joined').seat, 3);
  assert.equal(back.last('game_state').mySeat, 3);
});

test('seats stay unique after someone leaves the waiting room', () => {
  const h = harness(), a = h.socket('a');
  a.emit('create_room', { name: 'A' });
  const code = a.last('room_joined').code;
  const b = h.socket('b'), c = h.socket('c'), d = h.socket('d');
  b.emit('join_room', { code, name: 'B' });
  c.emit('join_room', { code, name: 'C' });
  b.emit('disconnect');
  h.fire(h.run(`rooms['${code}'].players[1].graceTimer`));
  d.emit('join_room', { code, name: 'D' });
  assert.deepEqual(h.json(`rooms['${code}'].players.map(p => p.seat)`), [0, 1, 2]);
});

test('an empty room pauses its clock and resumes on rejoin', () => {
  const h = harness(), a = h.socket('a');
  a.emit('create_bot_room', { name: 'A' });
  const { code, token } = a.last('room_joined');
  a.emit('start_game');
  a.emit('disconnect');
  assert.equal(h.run(`rooms['${code}'].turnTimer`), null);
  assert.equal(h.run(`rooms['${code}'].botTimer`), null);
  const back = h.socket('back');
  back.emit('rejoin', { code, token });
  assert.equal(h.run(`rooms['${code}'].paused`), false);
  assert.ok(back.last('game_state').turnRemainingMs > 0);
});

test('the round starter is restored after buy-four decisions', () => {
  const h = harness();
  h.run('r=fresh([[5,3],[4,4,3],[5,3],[4,4,3],[4,3],[4,3]],1); r.game.buyFourTasks=[{buyer:0,seller:1,done:false},{buyer:2,seller:3,done:false}]; scheduleTurnTimer(r); finalizeBuyFourTask(r,r.game.buyFourTasks[0],false); finalizeBuyFourTask(r,r.game.buyFourTasks[1],false);');
  assert.equal(h.run('r.game.currentPlayer'), 1);
});

test('skills never move a 3 to another player', () => {
  const h = harness();
  h.run("r=fresh([[5,15,3],[8,3],[9,10,3]]); r.players[2].name='大成'; applyNaojiPenalty(r,0,1);");
  assert.equal(h.run('r.game.hands.every(hand => hand.filter(c => c.rank === 3).length === 1)'), true);
  h.run('r=fresh([[5,3],[3],[3],[3],[3],[3]]); r.game.playedPool=cards([3]);');
  assert.equal(h.run('buildNaojiCandidates(r.game,0).length'), 0);
});

test('pure jokers can burn, pure twos cannot', () => {
  const h = harness();
  h.run('r=fresh([[13,13,8,3],[8,3],[16,16,9,3],[8,3],[8,3],[8,3]]); processPlay(r,0,r.game.hands[0].filter(c=>c.rank===13).map(c=>c.id));');
  assert.equal(h.run('isShaoPlay(cards([15,15]))'), false);
  assert.equal(h.run('processPlay(r,2,r.game.hands[2].filter(c=>c.rank===16).map(c=>c.id)).ok'), true);
  assert.equal(h.run('r.game.activeBurns[2].victim'), 0);
});

test('a burner must wait before continuing; the wait does not eat the turn clock', () => {
  const h = harness(), { code, sockets } = sixPlayers(h);
  sockets[0].emit('start_game');
  h.run(`r=rooms['${code}']; let n=5000; const mk=a=>a.map(rank=>({rank,suit:rank>=16?-1:0,id:n++}));
    r.game=createGameState([[13,13,8,3],[8,3],[14,16,9,16,3],[8,3],[8,3],[8,3]].map(mk),0,1,[],[],r.players);`);
  const ids = ranks => h.json(`(()=>{const hand=r.game.hands[2].slice();return ${JSON.stringify(ranks)}.map(k=>hand.splice(hand.findIndex(c=>c.rank===k),1)[0].id)})()`);
  sockets[0].emit('play_cards', { cardIds: h.json('r.game.hands[0].filter(c=>c.rank===13).map(c=>c.id)') });
  sockets[2].emit('play_cards', { cardIds: ids([14, 16]) });
  assert.equal(sockets[2].last('game_state').burnHoldRemainingMs, 5000);
  assert.equal(sockets[2].last('game_state').turnRemainingMs, 25000);
  const next = ids([9, 16]);
  sockets[2].emit('play_cards', { cardIds: next });
  assert.match(sockets[2].last('error_msg').msg, /续烧/);
  h.advance(5000);
  sockets[2].emit('play_cards', { cardIds: next });
  assert.equal(h.run('r.game.tablePlay.cards[0].rank'), 9);
});

test('a failed burn passes control to the immediate counterclockwise player once', () => {
  const h = harness();
  h.run(`r=fresh([[13,13,8,3],[8,4,3],[14,16,9,3]]);
    processPlay(r,0,r.game.hands[0].filter(c=>c.rank===13).map(c=>c.id));
    processPlay(r,2,r.game.hands[2].filter(c=>c.rank>=14).map(c=>c.id));
    scheduleTurnTimer(r); broadcastState(r);`);
  assert.deepEqual(h.json('r.game.failedLastQueue'), [2]);
  assert.equal(h.run('r.game.currentPlayer'), 1);
  assert.equal(h.run('getStateForPlayer(r,1).turnRemainingMs'), 20000);
});

test('stealing the last joker from a burner gives the next player a fresh turn', () => {
  const h = harness(), { code, sockets } = sixPlayers(h);
  sockets[0].emit('start_game');
  h.run(`r=rooms['${code}']; r.players[5].name='王晓';
    r.game=createGameState([[13,13,8,3],[8,4,3],[14,16,9,17,3],[8,4,3],[8,4,3],[8,4,3]].map(cards),0,1,[],[],r.players);`);
  sockets[0].emit('play_cards', {cardIds: h.json('r.game.hands[0].filter(c=>c.rank===13).map(c=>c.id)')});
  sockets[2].emit('play_cards', {cardIds: h.json('r.game.hands[2].filter(c=>[14,16].includes(c.rank)).map(c=>c.id)')});
  const oldTimer = h.run('r.turnTimer');
  h.advance(24000);
  sockets[5].emit('alpha_strike');
  assert.deepEqual(h.json('r.game.failedLastQueue'), [2]);
  assert.equal(h.timers.has(oldTimer), false);
  assert.equal(sockets[1].last('game_state').currentPlayer, 1);
  assert.equal(sockets[1].last('game_state').turnRemainingMs, 20000);
});

test('automatic burn continuation combines leftover twos with the last joker', () => {
  for (const rest of [[15,17,3], [9,9,15,15,17,3]]) {
    const h = harness();
    h.run(`r=fresh([[13,13,8,3],[8,4,3],[14,16,...${JSON.stringify(rest)}]]);
      processPlay(r,0,r.game.hands[0].filter(c=>c.rank===13).map(c=>c.id));
      processPlay(r,2,r.game.hands[2].filter(c=>[14,16].includes(c.rank)).map(c=>c.id));
      scheduleTurnTimer(r);`);
    h.fire(h.run('r.turnTimer'));
    assert.deepEqual(h.json('r.game.hands[2].map(c=>c.rank)'), [3]);
    assert.equal(h.run('r.game.currentPlayer'), 2);
    h.fire(h.run('r.turnTimer'));
    assert.deepEqual(h.json('r.game.failedLastQueue'), []);
    assert.deepEqual(h.json('r.game.rankings'), [2]);
    assert.equal(h.run('r.burnTributeDebt[0]'), 1);
  }
});

test('only the return player acts, then buy-four uses the hands after the last return', () => {
  const h = harness();
  h.run(`r=fresh([[15,4,3],[9,3],[4,3],[4,4,3]],2);
    r.botMode=true; r.players[1].isBot=true; r.players[2].isBot=true;
    r.game.returnTasks=[{owedBy:0,to:1,count:1,done:false}];
    r.game.buyFourTasks=buildBuyFourTasks(r.game.hands).tasks;
    scheduleReturnTimer(r); broadcastState(r); runBotStep(r);`);
  assert.equal(h.run('r.botTimer'), null);
  assert.equal(h.run('getStateForPlayer(r,1).hasPendingBuyFour'), false);
  assert.equal(h.run('getStateForPlayer(r,2).currentPlayer'), 0);
  assert.equal(h.run('r.game.buyFourTasks[0].done'), false);
  assert.equal(h.run('r.game.playedPool.length'), 0);
  h.fire(h.run('r.returnTimer'));
  assert.deepEqual(h.json('r.game.buyFourTasks.map(t=>[t.buyer,t.seller])'), [[0,3]]);
  assert.equal(h.run('r.game.currentPlayer'), 0);
  assert.equal(h.run('getStateForPlayer(r,0).turnRemainingMs'), 12000);
  h.fire(h.run('r.turnTimer'));
  assert.equal(h.run('r.game.currentPlayer'), 2);
});

test('a bot can buy from seat zero and a depleted seller is replaced without reselling a purchased four', () => {
  const h = harness();
  h.run(`r=fresh([[4,4,4,3],[4,3],[15,3],[4,4,3],[15,3],[15,3]]);
    r.players.forEach(p=>p.isBot=true); beginBuyFourPhase(r); runBotStep(r);`);
  assert.equal(h.run('r.game.buySanLog[0].seller'), 0);
  assert.equal(h.run('countRank(r.game.hands[2],4)'), 1);
  h.run('runBotStep(r); runBotStep(r)');
  assert.deepEqual(h.json('[2,4,5].map(s=>countRank(r.game.hands[s],4))'), [1,1,1]);
});

test('let follows the counterclockwise order and cannot repeat or bypass gouji', () => {
  const h = harness();
  h.run(`r=fresh(); processPlay(r,0,[r.game.hands[0][0].id]); processPass(r,5); processPass(r,4);`);
  assert.equal(h.run('getStateForPlayer(r,3).canLet'), true);
  assert.equal(h.run('processLet(r,3).ok'), true);
  assert.equal(h.run('r.game.currentPlayer'), 2);
  h.run('processPass(r,2); processPass(r,1)');
  assert.equal(h.run('r.game.currentPlayer'), 3);
  assert.equal(h.run('processLet(r,3).ok'), false);
  h.run('processPass(r,3)');
  assert.equal(h.run('r.game.currentPlayer'), 0);
  h.run('r=fresh([[13,13,4,3]]);processPlay(r,0,r.game.hands[0].slice(0,2).map(c=>c.id))');
  assert.equal(h.run('r.game.currentPlayer'), 3);
  assert.equal(h.run('processLet(r,3).ok'), false);
});

test('pause preserves remaining time for normal turns, burn holds, returns and series breaks', () => {
  const h = harness();
  h.run('r=fresh(); scheduleTurnTimer(r)');
  h.advance(8500);
  h.run('pauseRoom(r)');
  h.advance(60000);
  h.run('resumeRoom(r)');
  assert.equal(h.run('getStateForPlayer(r,0).turnRemainingMs'), 11500);

  h.run(`r=fresh([[16,3]]); r.game.activeBurns[0]={victim:1};
    r.game.tablePlay={player:0,cards:cards([16])}; r.game.burnHoldUntil=Date.now()+5000; scheduleTurnTimer(r);`);
  h.advance(2000);
  h.run('pauseRoom(r)');
  h.advance(40000);
  h.run('resumeRoom(r)');
  assert.equal(h.run('burnHoldLeft(r.game,0)'), 3000);
  assert.equal(h.run('getStateForPlayer(r,0).turnRemainingMs'), 23000);

  h.run('r=fresh(); r.game.returnTasks=[{owedBy:0,to:1,count:1}]; scheduleReturnTimer(r)');
  h.advance(4700);
  h.run('pauseRoom(r)');
  h.advance(30000);
  h.run('resumeRoom(r)');
  assert.equal(h.run('getStateForPlayer(r,0).returnRemainingMs'), 7300);

  h.run('r=fresh();r.game.rankings=[0,2,4,1,3,5];finishGame(r)');
  h.advance(3500);
  h.run('pauseRoom(r)');
  h.advance(20000);
  h.run('resumeRoom(r)');
  assert.equal(h.timers.get(h.run('r.seriesTimer')).delay, 1500);
});

test('state updates during the timeout grace period cannot renew a turn', () => {
  const h = harness();
  h.run('r=fresh();scheduleTurnTimer(r)');
  const timer = h.run('r.turnTimer');
  h.advance(20001);
  h.run('processNaoji(r,1);scheduleTurnTimer(r)');
  assert.equal(h.run('r.turnTimer'), timer);
  assert.equal(h.run('getStateForPlayer(r,0).turnRemainingMs'), 0);
});

test('changing rooms and live seat takeover unsubscribe the old connection', () => {
  const h = harness(), { code, sockets } = sixPlayers(h);
  sockets[0].emit('start_game');
  sockets[5].emit('create_room', {name:'新房主'});
  const other = sockets[5].last('room_joined').code;
  assert.deepEqual([...sockets[5].joined], [other]);
  const token = sockets[3].last('room_joined').token;
  sockets[5].emit('rejoin', {code,token,takeover:true});
  assert.equal(h.run(`!!rooms['${other}']`), false);
  assert.equal(sockets[3].joined.size, 0);
  assert.deepEqual([...sockets[5].joined], [code]);
  assert.equal(h.run(`new Set(rooms['${code}'].players.map(p=>p.id)).size`), 6);
  assert.equal(sockets[5].last('game_state').mySeat, 3);
  h.events.length = 0;
  h.run(`broadcastState(rooms['${code}'])`);
  assert.deepEqual(h.events.filter(e=>e.name==='game_state').map(e=>e.data.mySeat), [0,1,2,3,4]);
});

test('bots skip doomed burns but still burn when they can cover all remaining groups', () => {
  const h = harness();
  const attempt = ranks => h.json(`chooseAutoBeatIds({hands:[cards(${JSON.stringify(ranks)})]},0,cards([13,13]),true)`);
  assert.deepEqual(attempt([14,16,8,3]), []);
  assert.equal(attempt([14,16,8,17,3]).length, 2);
  assert.equal(attempt([14,16,3]).length, 2);
});

test('table pranks use the current seat, whitelist and room, without changing play or renewing timers', () => {
  const h = harness(), { code, sockets } = sixPlayers(h);
  const send = {target:1, kind:'tomato'};
  const outsider = h.socket('outsider');
  outsider.emit('table_prank', send);
  assert.ok(outsider.last('prank_error').msg);
  sockets[0].emit('table_prank', send);
  assert.ok(sockets[0].last('prank_error').msg);
  sockets[0].emit('start_game');
  sockets[5].emit('disconnect');
  h.run(`r=rooms['${code}']`);
  const before = h.json('[r.game,r.turnTimer,r.returnTimer,r.botTimer]');
  h.events.length = 0;
  for (const payload of [null, {target:1,kind:'自定义'}, {target:1,kind:['tea']},
    ...[0,5,6,-1,1.5,'1',null].map(target => ({...send,target}))]) {
    sockets[0].emit('table_prank', payload);
    assert.equal(h.events.at(-1).name, 'prank_error');
  }
  sockets[0].emit('table_prank', {...send,from:4,code:'AAAA',text:'ignored',reflected:true});
  const event = h.events.at(-1);
  assert.equal(typeof event.data.id, 'string');
  assert.deepEqual(event, {id:code,name:'table_prank',data:{
    id:event.data.id,from:0,target:1,kind:'tomato',reflected:false,roundNumber:1,obscure:true,
  }});
  h.advance(4999);
  sockets[0].emit('table_prank', send);
  assert.equal(h.events.at(-1).name, 'prank_error');
  h.advance(1);
  sockets[0].emit('table_prank', {target:3,kind:'flower'});
  assert.equal(h.events.at(-1).data.kind, 'flower');
  assert.notEqual(h.events.at(-1).data.id, event.data.id);
  assert.deepEqual(h.json('[r.game,r.turnTimer,r.returnTimer,r.botTimer]'), before);
  assert.ok(h.events.every(e => e.name === 'prank_error' || e.name === 'table_prank'));
});

test('only the latest recipient can reflect once within four seconds, independently of cooldown', () => {
  const h = harness(), { code, sockets } = sixPlayers(h);
  sockets[0].emit('start_game');
  const send = (from, target, kind) => {
    sockets[from].emit('table_prank', {target,kind});
    assert.equal(h.events.at(-1).name, 'table_prank');
    return h.events.at(-1).data.id;
  };
  const reflect = (from, id) => {
    sockets[from].emit('prank_reflect', {id,target:5,kind:'tea'});
    return h.events.at(-1).name;
  };
  const first = send(0,1,'tomato');
  const last = send(2,1,'scallion');
  assert.equal(reflect(3,last), 'prank_error');
  assert.equal(reflect(1,first), 'prank_error');
  send(1,0,'tea');
  h.advance(3999);
  assert.equal(reflect(1,last), 'table_prank');
  const echo = h.events.at(-1);
  assert.notEqual(echo.data.id, last);
  assert.deepEqual(echo, {id:code,name:'table_prank',data:{
    id:echo.data.id,from:1,target:2,kind:'scallion',reflected:true,roundNumber:1,obscure:true,
  }});
  assert.equal(reflect(1,last), 'prank_error');
  assert.equal(reflect(2,echo.data.id), 'prank_error');
  const old = send(3,1,'tomato');
  const gift = send(4,1,'flower');
  assert.equal(reflect(1,old), 'prank_error');
  assert.equal(reflect(1,gift), 'prank_error');
  const late = send(5,1,'tomato');
  h.advance(4000);
  assert.equal(reflect(1,late), 'prank_error');
  send(1,0,'tea');
});

test('only the first tomato or scallion per recipient obscures a hand each round, even after reconnect', () => {
  const h = harness(), { code, sockets } = sixPlayers(h);
  sockets[0].emit('start_game');
  function send(from, target, kind) {
    sockets[from].emit('table_prank', {target, kind, obscure:true});
    assert.equal(h.events.at(-1).name, 'table_prank');
    return h.events.at(-1).data.obscure;
  }
  assert.equal(send(0,1,'flower'), false);
  assert.equal(send(2,1,'tea'), false);
  assert.equal(send(3,1,'scallion'), true);
  assert.equal(send(4,1,'tomato'), false);
  const token = sockets[1].last('room_joined').token;
  sockets[1].emit('disconnect');
  const replacement = h.socket('back');
  replacement.emit('rejoin', {code, token});
  assert.deepEqual(replacement.last('game_state').obscuredSeats, [1]);
  assert.equal(send(5,1,'scallion'), false);
  h.advance(5000);
  assert.equal(send(3,2,'tomato'), true);
  assert.equal(send(4,2,'scallion'), false);
  h.run(`r=rooms['${code}'];r.game.rankings=[0,2,4,1,3,5];finishGame(r)`);
  h.fire(h.run('r.seriesTimer'));
  assert.equal(send(3,1,'tomato'), true);
});

test('rejoining keeps prank cooldown and stale sockets cannot interact', () => {
  const h = harness(), { code, sockets } = sixPlayers(h);
  sockets[0].emit('start_game');
  const send = {target:2,kind:'tomato'};
  sockets[0].emit('table_prank', send);
  const back = h.socket('replacement');
  back.emit('rejoin', {code,token:sockets[0].last('room_joined').token,takeover:true});
  back.emit('table_prank', send);
  assert.ok(back.last('prank_error').msg);
  h.advance(5000);
  sockets[0].emit('table_prank', send);
  assert.ok(sockets[0].last('prank_error').msg);
  back.emit('table_prank', send);
  assert.equal(h.events.at(-1).name, 'table_prank');
});

test('bot reflections are delayed, optional, and cancelled with the interaction or room', () => {
  for (const scenario of ['reflect','ignore','pause','finish','destroy','offline','replace']) {
    const h = harness(), host = h.socket('host');
    host.emit('create_bot_room', {name:'房主'});
    const { code } = host.last('room_joined');
    host.emit('start_game');
    h.run(`r=rooms['${code}']; Math.random=()=>${scenario === 'ignore' ? 0.5 : 0.1}`);
    const timers = [...h.timers.keys()];
    h.events.length = 0;
    host.emit('table_prank', {target:1,kind:'tomato'});
    assert.equal(h.events.at(-1).name, 'table_prank');
    const added = [...h.timers.keys()].filter(id => !timers.includes(id));
    if (scenario === 'ignore') { assert.deepEqual(added, []); continue; }
    assert.equal(added.length, 1);
    const id = added[0], timer = h.timers.get(id);
    assert.equal(timer.delay, 1500);
    if (scenario === 'reflect') {
      h.fire(id);
      assert.deepEqual([...h.timers.keys()], timers);
      assert.deepEqual(h.events.map(e => [e.name,e.data.from,e.data.target,e.data.reflected]), [
        ['table_prank',0,1,false], ['table_prank',1,0,true],
      ]);
      continue;
    }
    if (scenario === 'pause') h.run('pauseRoom(r); resumeRoom(r)');
    if (scenario === 'finish') h.run('r.game.rankings=[0,2,4,1,3,5];finishGame(r);startRound(r)');
    if (scenario === 'destroy') h.run('destroyRoom(r)');
    if (scenario === 'offline') host.emit('disconnect');
    if (scenario === 'replace') h.run("tablePrank(r,2,{target:1,kind:'tea'},false)");
    assert.equal(h.timers.has(id), false);
    h.events.length = 0;
    timer.fn();
    assert.deepEqual(h.events, []);
  }
});

test('一键试玩直接发牌，真人先出，整活有效，退出清理房间和定时器', () => {
  const h = harness(), host = h.socket('host');
  host.emit('create_bot_room', { name: '试玩玩家', seriesMode: 'single' });
  const { code } = host.last('room_joined');
  h.run(`r=rooms['${code}']`);
  const state = host.last('game_state');
  assert.equal(state.seriesMode, 'single');
  assert.equal(state.mySeat, 0);
  assert.equal(state.players.filter(p => p.isBot).length, 5);
  assert.equal(state.myHand.length, 54);
  for (let i = 0; i < 6 && host.last('game_state').hasPendingBuyFour; i++) {
    if (host.last('game_state').pendingBuyFourTask) host.emit('skip_buy_four');
    else h.fire(h.run('r.botTimer'));
  }
  const turn = host.last('game_state');
  assert.equal(turn.currentPlayer, 0);
  const card = turn.myHand.find(c => c.rank >= 5 && c.rank <= 14);
  host.emit('play_cards', { cardIds: [card.id] });
  assert.equal(host.last('game_state').myHand.length, 53);
  assert.ok(h.timers.has(h.run('r.botTimer')));
  host.emit('table_prank', { target: 1, kind: 'tomato' });
  const hit = h.events.at(-1);
  assert.equal(hit.name, 'table_prank');
  assert.equal(hit.data.obscure, true);
  h.fire(h.run('r.pendingPranks.get(1).timer'));
  const reply = h.events.at(-1).data;
  assert.equal(reply.reflected, true);
  assert.equal(reply.target, 0);
  assert.equal(reply.obscure, true);
  host.emit('leave_trial');
  assert.equal(host.joined.has(code), false);
  assert.equal(h.run('rooms[r.code]'), undefined);
  assert.equal(h.timers.size, 0);
});

test('试玩可断线重连，打完一局后停止，手动再来直接开打', () => {
  const h = harness(), host = h.socket('host');
  host.emit('create_bot_room', { seriesMode: 'single' });
  const { code, token } = host.last('room_joined');
  h.run(`r=rooms['${code}']`);
  host.emit('disconnect');
  const back = h.socket('back');
  back.emit('rejoin', { code, token });
  assert.deepEqual(back.last('game_state').myHand, host.last('game_state').myHand);
  for (let i = 0; i < 1200 && h.run('r.state') === 'playing'; i++) {
    h.fire(h.run('r.botTimer || r.turnTimer'));
  }
  const result = h.events.find(e => e.id === code && e.name === 'game_over')?.data;
  assert.equal(result?.rankings.length, 6);
  assert.equal(result.nextRoundDelayMs, 0);
  assert.ok(h.events.some(e => e.name === 'table_prank' && e.data.target === 0 && !e.data.reflected));
  assert.ok(h.events.some(e => e.name === 'sound_cue' && e.data.type === 'naoji' && e.data.from !== 0));
  assert.equal(h.timers.size, 0);
  back.emit('disconnect');
  const returning = h.socket('returning');
  returning.emit('rejoin', { code, token });
  assert.equal(returning.last('game_over').nextRoundDelayMs, 0);
  assert.equal(h.timers.size, 0);
  h.events.length = 0;
  returning.emit('restart_game');
  const next = returning.last('game_state');
  assert.equal(next?.seriesMode, 'single');
  assert.equal(next.players.filter(p => p.isBot).length, 5);
  assert.equal(next.myHand.length, 54);
  assert.deepEqual(next.obscuredSeats, []);
  assert.equal(h.run('Object.keys(rooms).length'), 1);
});

test('普通人机陪练仍需手动开局，退出试玩事件不影响陪练和朋友房', () => {
  for (const [event, seriesMode] of [['create_bot_room', 'five'], ['create_bot_room', 'unlimited'], ['create_room', 'single']]) {
    const h = harness(), host = h.socket('host');
    host.emit(event, { seriesMode });
    const { code } = host.last('room_joined');
    host.emit('leave_trial');
    assert.ok(host.joined.has(code));
    assert.equal(h.run(`rooms['${code}'].state`), 'waiting');
    assert.equal(host.last('game_state'), undefined);
    if (event === 'create_bot_room') {
      host.emit('start_game');
      assert.equal(host.last('game_state').seriesMode, seriesMode);
    }
  }
});
