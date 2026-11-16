// HP の範囲に写るターゲットの名前で、ボスか雑魚かを見分けるテスト。実行: node --test tests/
// 読み方は 2026-11-12 ヘビー級1 零式の実機の記録（_devlog）から採った。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TargetVote, normalizeTargetName, BOSS_VOTE_MIN } from '../public/js/target-name.js';
import { parseHpPercent, parseHpTarget } from '../public/js/readers.js';
import { TimelineEngine } from '../public/js/timeline-engine.js';

const T = (s) => Date.UTC(2026, 10, 12, 14, 28, 50) + Math.round(s * 1000);

// 実機で読めたボス（ヴァンプ・ファタール）と雑魚の名前
const BOSS_READS = ['Aヴァンプ・フター', 'Aヴンプ・フター', 'Aヴンプフター', 'Aヴァンブ・ファター', 'Aラァンスフアタ', 'ヴンプ・フタ', 'Aヴンプ:フター'];
const TORCHER_READS = ['Bトーチャーフアク', 'Bトーチー・フタ', 'Bトーチャー・フアタ', '-Bトーチャーラア', 'Bトーーフア'];
const ROD_READS = ['日ロッド・フタール', 'ロロッドフタラル', 'ロッドフタール'];

test('HP の数字は数字の途中から拾わない・後ろの名前を取り出す', () => {
    assert.equal(parseHpPercent('89.6%Aヴンプ・フタ'), 89.6);
    assert.equal(parseHpPercent('06.0％Bトーチャーーフアク'), 6);
    assert.equal(parseHpPercent('1062%Bトーチャーニフアク'), null); // 62% と読んでいた
    assert.equal(parseHpPercent('5.0.6%Aヴンプ:フター'), null); // 0.6% と読んでいた
    assert.equal(parseHpPercent('185.4%Bトーチー・フアク'), null);
    assert.equal(parseHpTarget('89.6%Aヴンプ・フタ'), 'Aヴンプ・フタ');
    assert.equal(parseHpTarget('90.0% Aヴァンプ'), 'Aヴァンプ');
    assert.equal(parseHpTarget('兴吉'), null);
});

test('名前をならす（濁点・小さい仮名・長音・記号）', () => {
    assert.equal(normalizeTargetName('Aヴァンプ・フアタ'), 'Aウアンフフアタ');
    assert.equal(normalizeTargetName('Aヴンプ:フター'), 'Aウンフフタ');
    assert.equal(normalizeTargetName('日ロッド・フタール'), '日ロツトフタル');
});

test('いちばん長くターゲットした相手をボスとし、雑魚の名前はボスではないとする', () => {
    const v = new TargetVote();
    for (let i = 0; i < BOSS_VOTE_MIN - 1; i++) {
        assert.equal(v.judge(BOSS_READS[i]).boss, null); // 数が足りないうちは決めない
    }
    for (const name of [...BOSS_READS, ...BOSS_READS]) {
        assert.equal(v.judge(name).boss, true, name);
    }
    for (const name of [...TORCHER_READS, ...ROD_READS]) {
        assert.equal(v.judge(name).boss, false, name);
    }
    assert.equal(v.judge('Aヴンプ・フター').boss, true); // 戻った
    assert.equal(v.judge('A').boss, null); // 短すぎる名前では見分けない
    assert.equal(v.judge('Aタ').boss, null);
});

// 最後のフェーズだけの戦闘（討伐は「最後のフェーズで HP 3% 以下の後に敵対リストが 3 秒消えた」）
function combat() {
    const log = [];
    const e = new TimelineEngine({ format: 'castline/1', phases: [{ id: 'p1', entries: [{ t: 6, name: 'キラーボイス', duration: 5 }] }] },
        { hasEnmity: true, log: (at, m) => log.push(m) });
    e.enmity(T(-10), false);
    for (let s = 0; s <= 2; s += 0.5) {
        e.enmity(T(s), true);
    }
    for (let s = 2; s <= 8; s += 0.5) {
        e.enmity(T(s), true);
        e.hpPercent(T(s), 30, BOSS_READS[Math.round(s * 2) % BOSS_READS.length]);
    }
    return { e, log };
}

test('雑魚の HP 2% と敵対リストの消失が重なっても討伐にしない（2026-11-12 23:34:14 の実機）', () => {
    const { e, log } = combat();
    e.hpPercent(T(10), 2.3, 'ロッドフタール');
    e.hpPercent(T(10.5), 2.2, '日ロッド・フタール');
    for (let s = 10.5; s <= 15; s += 0.5) {
        e.enmity(T(s), false);
    }
    assert.equal(e.status(T(15)).state, 'combat');
    assert.equal(e.hp, 30);
    assert.ok(log.some((m) => m.includes('ボス') && m.includes('使わない')), log.join('\n'));

    // 名前が読めない（範囲が名前まで届いていない）ときは、これまでどおり HP をそのまま使う
    const plain = combat().e;
    plain.hpPercent(T(10), 2.3);
    plain.hpPercent(T(10.5), 2.2);
    for (let s = 10.5; s <= 15; s += 0.5) {
        plain.enmity(T(s), false);
    }
    assert.equal(plain.status(T(15)).state, 'ended');
});

test('ボスの HP が 1% になって敵対リストが消えたら、これまでどおり討伐', () => {
    const { e } = combat();
    e.hpPercent(T(9), 25, 'Bトーチャー・フアタ'); // 雑魚を挟んでも
    e.hpPercent(T(20), 1, 'Aヴンプ・フター');
    e.hpPercent(T(20.5), 0.9, 'Aヴァンプ・フター');
    for (let s = 21; s <= 25; s += 0.5) {
        e.enmity(T(s), false);
    }
    assert.equal(e.status(T(25)).state, 'ended');
});

test('フェーズが移ったら、移った先でボスを数え直す（ボスが替わる戦闘）', () => {
    const e = new TimelineEngine({ format: 'castline/1', phases: [
        { id: 'p1', entries: [], next: [{ to: 'p2', when: { cast: '移行技' } }] },
        { id: 'p2', entries: [] },
    ] });
    e.started(T(0));
    for (let s = 1; s <= 30; s++) {
        e.hpPercent(T(s), 100 - s, 'Aガルーダ');
    }
    e.cast(T(31), '移行技');
    assert.equal(e.status(T(31)).phase.id, 'p2');
    // 前のフェーズのボスと違う名前でも使う（70% → 99% の急な変化なので、次の読み取りで確かめてから）
    e.hpPercent(T(32), 99, 'Bイフリート');
    e.hpPercent(T(32.5), 98.9, 'Bイフリート');
    assert.equal(e.hp, 98.9);
    // 移る前のフェーズのままなら、30 回見たガルーダがボスなので使わない
    const kept = new TimelineEngine({ format: 'castline/1', phases: [{ id: 'p1', entries: [] }] });
    kept.started(T(0));
    for (let s = 1; s <= 30; s++) {
        kept.hpPercent(T(s), 100 - s, 'Aガルーダ');
    }
    kept.hpPercent(T(32), 99, 'Bイフリート');
    kept.hpPercent(T(32.5), 98.9, 'Bイフリート');
    assert.equal(kept.hp, 70);
});

test('雑魚の HP を捨てても、HP が読めない（hpLost）とはみなさない', () => {
    const e = new TimelineEngine({ format: 'castline/1', phases: [
        { id: 'p1', entries: [], next: [{ to: 'p2', when: { hpLost: 3 } }] },
        { id: 'p2', entries: [] },
    ] });
    e.started(T(0));
    for (let s = 0.5; s <= 10; s += 0.5) {
        e.hpPercent(T(s), 80, BOSS_READS[Math.round(s * 2) % BOSS_READS.length]);
    }
    for (let s = 10.5; s <= 20; s += 0.5) {
        e.hpPercent(T(s), 50, TORCHER_READS[Math.round(s * 2) % TORCHER_READS.length]);
    }
    assert.equal(e.status(T(20)).phase.id, 'p1');
    assert.equal(e.hp, 80);
    assert.equal(e.status(T(23.1)).phase.id, 'p2'); // どの HP も読めなくなって 3 秒
});

test('ボスが 2% のまま雑魚の HP を読めている間は、敵対リストが途切れても討伐にしない', () => {
    const { e } = combat();
    e.hpPercent(T(8.5), 2.1, 'Aヴンプ・フター'); // 30% からの急な変化なので、2 回読んで採る
    e.hpPercent(T(9), 2, 'Aヴンプ・フター');
    assert.equal(e.hp, 2);
    for (let s = 9.5; s <= 14; s += 0.5) {
        e.enmity(T(s), false);
        e.hpPercent(T(s), 50, 'Bトーチャー・フアタ');
    }
    assert.equal(e.status(T(14)).state, 'combat');
    for (let s = 14.5; s <= 17.5; s += 0.5) {
        e.enmity(T(s), false);
    }
    assert.equal(e.status(T(17.5)).state, 'ended'); // HP も読めなくなってから 3 秒（これまでと同じ）
});

test('討伐の直前に雑魚を殴っていても、暗転での討伐は成り立つ（最後ではないフェーズ）', () => {
    const e = new TimelineEngine({ format: 'castline/1', phases: [
        { id: 'p1', entries: [], next: [{ to: 'p2', when: { cast: '移行技' } }] },
        { id: 'p2', entries: [] },
    ] }, { hasEnmity: true });
    e.enmity(T(-10), false);
    for (let s = 0; s <= 15; s += 0.5) {
        e.enmity(T(s), true);
        e.hpPercent(T(s), 4 - s / 10, BOSS_READS[Math.round(s * 2) % BOSS_READS.length]);
    }
    for (let s = 15.5; s <= 23; s += 0.5) {
        e.enmity(T(s), true);
        e.hpPercent(T(s), 60, TORCHER_READS[Math.round(s * 2) % TORCHER_READS.length]); // ボスの HP を最後に読んでから 8 秒
    }
    assert.ok(e.hp <= 3);
    e.enmity(T(23.5), false);
    e.dim(T(23.5), true);
    assert.equal(e.status(T(23.5)).state, 'ended');
});
