// 自動の範囲指定（region-finder.js）。fixtures の行は、実際のゲーム画面（2560x1080）を画面全体で検出・認識した結果
// （ほかのプレイヤーの名前は Xx・ナマエに置き換え）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
    findCountdownLine, countdownRegionFrom, countdownSearchArea, findHpLine, findEnmityLine, findCastLine,
    classifyCombatLines, castRegionFrom, fuzzyContains, damagedHp, isSpeakerLine,
} from '../public/js/region-finder.js';

const fixture = (name) => JSON.parse(readFileSync(new URL(`./fixtures/${name}.json`, import.meta.url), 'utf8'));
const W = 2560;
const H = 1080;
const inside = (box, rect) => box.x >= rect.x && box.y >= rect.y && box.x + box.w <= rect.x + rect.w && box.y + box.h <= rect.y + rect.h;
const within = (lines, area) => lines.filter((l) => inside(l, area));

test('カウントダウンの告知を画面中央から探し、文言・行数が変わっても入る範囲にする', () => {
    const area = countdownSearchArea(W, H);
    const line = findCountdownLine(within(fixture('scan-countdown-16s'), area));
    assert.equal(line.text, '戦闘開始まで16秒！');
    const rect = countdownRegionFrom(line, W, H);
    // 同じ場所に出る「戦闘開始！」（1 行の告知。2 行の告知より少し下）も入る
    const started = fixture('scan-combat-start').find((l) => l.text === '戦闘開始！');
    assert.ok(inside(started, rect), JSON.stringify({ rect, started }));
    assert.ok(rect.w <= 400 && rect.h <= 80, JSON.stringify(rect)); // 広げすぎない（頭上の名前などを入れない）
});

test('カウントダウンは「開始」「まで」の無い数字だけの行では決めない', () => {
    assert.equal(findCountdownLine([{ x: 0, y: 0, w: 50, h: 20, text: '5秒' }]), null);
    assert.equal(findCountdownLine([{ x: 0, y: 0, w: 50, h: 20, text: '戦闘開始！' }]).text, '戦闘開始！');
});

test('HP の行: ターゲットとフォーカスの両方がボス（名前が敵対リストにある）なら、フォーカスを採る（全角の ％ も読む）', () => {
    const hp = findHpLine(fixture('scan-combat-start'));
    assert.equal(hp.focus, true);
    assert.equal(hp.why, 'enmity');
    assert.equal(hp.others, 1);
    assert.equal(hp.line.text, '99.0％Gレッドホット');
    assert.equal(hp.name, 'レッドホット');
    // 満タンのうち（% が出ない）は見つからない
    assert.equal(findHpLine(fixture('scan-countdown-16s')), null);
});

test('敵対リストの行: 敵の名前だけの行を採り、頭上・ターゲットの名前（Lv100 名前、L100・レ100 と読めたもの）は採らない', () => {
    const lines = fixture('scan-combat-start');
    const line = findEnmityLine(lines, 'レッドホット');
    assert.equal(line.text, 'レッドホット');
    assert.deepEqual([line.x, line.y], [779, 450]);
    assert.equal(findEnmityLine(fixture('scan-countdown-16s'), 'レッドホット'), null);
    assert.ok(fuzzyContains('Bレッドオット', 'レッドホット'));
});

test('戦闘開始の画面から HP と敵対リストの範囲が決まり、詠唱バーは技名が無ければ決めない', () => {
    const r = classifyCombatLines(fixture('scan-combat-start'), { want: new Set(['hp', 'enmity', 'cast']), width: W, height: H });
    assert.equal(r.enemyName, 'レッドホット');
    assert.ok(r.hp.focus);
    assert.ok(inside({ x: 1666, y: 112, w: 80, h: 28 }, r.hp.rect), JSON.stringify(r.hp.rect)); // 「99.0％」の部分
    assert.ok(inside({ x: 779, y: 450, w: 80, h: 18 }, r.enmity.rect), JSON.stringify(r.enmity.rect));
    assert.equal(r.cast, undefined);
});

test('詠唱バー: 技名だけの行を、HP に近い順に採る（チャットの構え・敵対リストの行は採らない）', () => {
    const lines = [
        { x: 960, y: 150, w: 120, h: 22, text: 'キラーボイス', cast: 'キラーボイス' }, // ターゲットの詠唱バー
        { x: 1670, y: 140, w: 120, h: 22, text: 'キラーボイス', cast: 'キラーボイス' }, // フォーカスの詠唱バー
        { x: 30, y: 900, w: 400, h: 20, text: 'レッドホットは「キラーボイス」の構え。', cast: 'キラーボイス' },
        { x: 779, y: 450, w: 200, h: 18, text: 'レッドホットキラーボ', cast: 'キラーボイス' },
    ];
    const near = { x: 1666, y: 112, w: 154, h: 28 };
    assert.equal(findCastLine(lines, { near, enemyName: 'レッドホット' }).x, 1670);
    assert.equal(findCastLine(lines, { near: { x: 963, y: 123, w: 164, h: 24 }, enemyName: 'レッドホット' }).x, 960);
    assert.equal(findCastLine(lines.slice(2), { enemyName: 'レッドホット' }), null);
    // 範囲は長い技名も入るよう左右に広げる
    const rect = castRegionFrom(lines[0], 12, W, H);
    assert.ok(rect.w >= 120 * 13 / 6 - 1 && inside(lines[0], rect), JSON.stringify(rect));
});

test('敵対リスト: チャットの文と、戦闘前にも文字があった場所の行は採らない', () => {
    const combat = fixture('scan-combat-start');
    const chat = { x: 30, y: 900, w: 400, h: 20, text: 'レッドホットは「キラーボイス」の構え。' };
    const onChatArea = { x: 30, y: 930, w: 100, h: 20, text: 'レッドホット' }; // 戦闘前から文字のある場所（チャット欄）に出た名前
    const baseline = [{ x: 20, y: 925, w: 500, h: 22 }];
    const lines = [chat, onChatArea, ...combat];
    const line = findEnmityLine(lines, 'レッドホット', [], baseline);
    assert.deepEqual([line.x, line.y], [779, 450]);
    // 本物の敵対リストが無ければ、どれも採らない
    assert.equal(findEnmityLine([chat, onChatArea], 'レッドホット', [], baseline), null);
    // 戦闘前の画面（カウントダウン中）には敵対リストの場所に文字が無い
    const before = fixture('scan-countdown-16s');
    assert.ok(!before.some((b) => b.x < 779 + 80 && 779 < b.x + b.w && b.y < 450 + 18 && 450 < b.y + b.h));
});

test('戦闘中かどうか: HP の % が 100 未満の行があるか', () => {
    assert.equal(damagedHp(fixture('scan-combat-start')), 99);
    assert.equal(damagedHp(fixture('scan-countdown-16s')), null);
    assert.equal(damagedHp([{ x: 0, y: 0, w: 80, h: 20, text: '100%Gレッドホット' }]), 100);
});

test('詠唱バー: 戦闘前に文字があった場所（ボスの名前の行など）と重なっても採り、保存済みの敵対リストの範囲の中は採らない', () => {
    const cast = { x: 1670, y: 140, w: 120, h: 22, text: 'キラーボイス', cast: 'キラーボイス' };
    const inEnmity = { x: 790, y: 470, w: 120, h: 18, text: 'キラーボイス', cast: 'キラーボイス' };
    const baseline = [{ x: 1600, y: 130, w: 400, h: 30 }]; // 戦闘前に出ていたボスの名前の行
    const enmityRect = { x: 752, y: 443, w: 270, h: 144 };
    const r = classifyCombatLines([inEnmity, cast], {
        want: new Set(['cast']), width: W, height: H, hpRect: { x: 1658, y: 108, w: 170, h: 36 }, enmityRect, baseline,
    });
    assert.equal(r.cast?.line.x, 1670);
    const onlyEnmity = classifyCombatLines([inEnmity], { want: new Set(['cast']), width: W, height: H, enmityRect, baseline });
    assert.equal(onlyEnmity.cast, undefined);
});

test('HP の行: フォーカスが味方なら、ボスの欄（ターゲット）を採る', () => {
    const combat = fixture('scan-combat-start');
    // フォーカスの欄を味方に置き換える（味方の名前は敵対リストに無い）
    const lines = combat.map((l) => (l.text === '99.0％Gレッドホット' ? { ...l, text: '85.0％ナカマ' } : l));
    const hp = findHpLine(lines);
    assert.equal(hp.focus, false);
    assert.equal(hp.why, 'enmity');
    assert.equal(hp.name, 'レッドオット');
    // 敵対リストが読めなくても、ターゲットの欄の近くにボスの詠唱バーがあればそちらを採る
    const noEnmity = lines.filter((l) => l.text !== 'レッドホット');
    const cast = { x: 990, y: 150, w: 120, h: 22, text: 'キラーボイス', cast: 'キラーボイス' };
    const byCast = findHpLine([...noEnmity, cast]);
    assert.deepEqual([byCast.focus, byCast.why], [false, 'cast']);
    // どちらの印も無ければ、殴っている相手のターゲットの欄
    assert.deepEqual([findHpLine(noEnmity).focus, findHpLine(noEnmity).why], [false, 'target']);
});

test('詠唱バー: フォーカスが味方なら、ボスの欄（ターゲット）の近くの詠唱バーを採る', () => {
    const lines = fixture('scan-combat-start').map((l) => (l.text === '99.0％Gレッドホット' ? { ...l, text: '85.0％ナカマ' } : l));
    const targetCast = { x: 990, y: 150, w: 120, h: 22, text: 'キラーボイス', cast: 'キラーボイス' };
    const r = classifyCombatLines([...lines, targetCast], { want: new Set(['hp', 'cast']), width: W, height: H });
    assert.equal(r.hp.focus, false);
    assert.equal(r.cast?.line.x, 990);
});

test('詠唱バー（厳しい照合）: 余計な文字は 1 文字まで・技名とほぼ同じ行だけを採る（タイムラインの無いコンテンツで全技名で探すとき）', () => {
    const line = (text, cast) => ({ x: 1500, y: 300, w: 200, h: 24, text, cast });
    assert.equal(findCastLine([line('コメットレイン', 'コメットレイン')], { strict: true })?.cast, 'コメットレイン');
    assert.equal(findCastLine([line('カスケードメ', 'カスケード')], { strict: true })?.cast, 'カスケード');
    assert.equal(findCastLine([line('ブリザガに突進', 'ブリザガ')], { strict: true }), null); // 余計な文字が多い
    assert.equal(findCastLine([line('ナークル', 'サークル')], { strict: true })?.cast, 'サークル'); // 1 文字違いは採る（読み違い）
    assert.equal(findCastLine([line('ブリザガに突進誘', 'ブリザガ')]), null); // 厳しくない照合でも +3 文字まで
    assert.equal(findCastLine([line('ブリザガに', 'ブリザガ')])?.cast, 'ブリザガ');
});

test('敵対リスト: 吹き出しの話し手の名前（下にせりふの行が続く）は採らない（2026-11-11 ヘビー級1 零式）', () => {
    const name = (text, x, y) => ({ x, y, w: 200, h: 21, text });
    // 戦闘開始のせりふ。名前の下に 2 行（「……」で終わる行・「。」で終わる行）
    const bubble = [name('ヴァンプ・ファタール', 960, 204), { x: 950, y: 236, w: 260, h: 21, text: 'ああもう、小賢しい……' },
        { x: 950, y: 262, w: 300, h: 21, text: 'よこしなさい……もっと、もっと。' }];
    assert.ok(isSpeakerLine(bubble[0], bubble));
    assert.equal(findEnmityLine(bubble, 'ヴァンプ・ファタール'), null);
    // 本物の敵対リストがあればそちらを採る（下の行に技名が切れた「…」が 1 つあっても話し手にしない）
    const list = [name('ヴァンプ・ファタール', 779, 450), { x: 779, y: 476, w: 260, h: 21, text: 'ヴァンプ・ファタール ヴァンプス…' }];
    const line = findEnmityLine([...bubble, ...list], 'ヴァンプ・ファタール');
    assert.deepEqual([line.x, line.y], [779, 450]);
    // 実際の戦闘開始の画面で見つかっていた行は、そのまま採る
    assert.equal(findEnmityLine(fixture('scan-combat-start'), 'レッドホット').text, 'レッドホット');
});
