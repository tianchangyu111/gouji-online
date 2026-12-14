const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const repo = process.env.GOUJI_TEST_REPO || path.resolve(__dirname, '..');
const html = fs.readFileSync(path.join(repo, 'public', 'index.html'), 'utf8');
const source = html.slice(html.indexOf('function getHandGroupCardsByRank('), html.indexOf('function burnHoldSeconds('));
const cards = ranks => ranks.map((rank, id) => ({ rank, id }));

function suggest(hand, table, click, extra = {}) {
  const currentState = {
    mySeat: 0, currentPlayer: 0, myHand: cards(hand),
    tablePlay: table && { player: 1, cards: cards(table) }, ...extra,
  };
  const { getSuggestedSelectCards } = vm.runInNewContext(source + '\n({ getSuggestedSelectCards })', { currentState });
  const result = getSuggestedSelectCards(currentState.myHand[click]);
  const ids = Array.from(result, c => c.id);
  assert.ok(ids.includes(click));
  assert.equal(new Set(ids).size, ids.length);
  assert.deepEqual(currentState.myHand, cards(hand));
  return Array.from(result, c => c.rank);
}

test('还贡可单选 4，正常出牌仍选全部 4', () => {
  assert.deepEqual(suggest([4, 4, 4], null, 2, { pendingReturnTask: { owedBy: 0, count: 1 } }), [4]);
  assert.deepEqual(suggest([4, 4, 4], null, 2), [4, 4, 4]);
});

test('跟牌保留点中的牌，先用同点再依次用 2、小王和大王', () => {
  assert.deepEqual(suggest([10, 10, 10, 10], [9, 9], 3), [10, 10]);
  assert.deepEqual(suggest([17, 16, 15, 10], [9, 9], 3), [10, 15]);
  assert.deepEqual(suggest([17, 16, 15, 10], [9, 9, 9, 9], 3), [10, 15, 16, 17]);
  assert.deepEqual(suggest([17, 16, 15, 10], [9, 9], 3, { currentPlayer: 2 }), [10]);
});

test('张数不足或压不住时保留单张，允许手动补选', () => {
  assert.deepEqual(suggest([10, 10], [9, 9, 9], 0), [10]);
  assert.deepEqual(suggest([15, 10], [10, 10], 1), [10]);
  assert.deepEqual(suggest([15, 10], [10, 16], 1), [10, 15]);
  assert.deepEqual(suggest([17, 8], [9, 9], 1), [8]);
});

test('纯特殊牌逐张比较，两个大王可以压一个大王', () => {
  assert.deepEqual(suggest([16, 15], [15, 15], 0), [16]);
  assert.deepEqual(suggest([17, 16, 16, 15], [15, 16], 2), [16, 17]);
  assert.deepEqual(suggest([17, 16, 16, 15], [16, 15], 0), [17, 16]);
  assert.deepEqual(suggest([17, 17, 17], [17], 2), [17, 17]);
  assert.deepEqual(suggest([17, 17], [17, 16], 0), [17]);
});

test('抢烧至少带一张王，优先用小王，解烧可不带王', () => {
  const burn = { currentPlayer: 3, canBurn: true };
  assert.deepEqual(suggest([17, 16, 14, 14], [13, 13], 3, burn), [14, 16]);
  assert.deepEqual(suggest([16, 15, 15], [13, 13], 2, burn), [15, 16]);
  assert.deepEqual(suggest([15, 14, 14], [13, 13], 2, burn), [14]);
  assert.deepEqual(suggest([14, 14], [13, 13], 1, { currentPlayer: 3, canJieShao: true }), [14, 14]);
});
