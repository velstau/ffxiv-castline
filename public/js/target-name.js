// HP の範囲（ターゲットの HP）に一緒に写る名前から、いま殴っている相手がボスかを見分ける。DOM を使わない（エンジンから使う）。
// 2026-11-12 ヘビー級1 零式の実機: 雑魚（「Bトーチャー・ファタール」「ロッド・フタール」）をターゲットしている間、
// その HP（92.6% → 6%、44% → 2.3%）をボスの HP として扱い、討伐の誤判定の手前までいった。
// ボスはフェーズの中でいちばん長くターゲットしている相手とみなす（多数決）。ボスが替わる戦闘に合わせ、フェーズが移ったら数え直す。

const SMALL_KANA = {
    ァ: 'ア', ィ: 'イ', ゥ: 'ウ', ェ: 'エ', ォ: 'オ', ッ: 'ツ', ャ: 'ヤ', ュ: 'ユ', ョ: 'ヨ', ヮ: 'ワ', ヵ: 'カ', ヶ: 'ケ',
    ぁ: 'あ', ぃ: 'い', ぅ: 'う', ぇ: 'え', ぉ: 'お', っ: 'つ', ゃ: 'や', ゅ: 'ゆ', ょ: 'よ', ゎ: 'わ',
};
const COMPARE_CHARS = 6; // 名前は範囲の幅で途中から切れる（「ヴァンプ・フアタ」「ヴンプ・フター」）ので、頭のこれだけで比べる
const NAME_MIN_CHARS = 3; // これより短く読めた名前では見分けない
export const BOSS_VOTE_MIN = 4; // このフェーズでこれだけ名前を読むまでは、どの HP も使う（ボスを決めない）
const SAMPLES_MAX = 8; // 1 体ごとに覚えておく読み方の数（OCR の揺れ）

/**
 * 比べるための形にする。OCR の揺れやすいところ（濁点・半濁点、小さい仮名、長音、中黒・記号・空白）をならす。
 * 例: 「Aヴァンプ・フアタ」→「Aウアンフフアタ」、「Aヴンプ・フタ」→「Aウンフフタ」
 */
export function normalizeTargetName(text) {
    return [...(text ?? '').normalize('NFKC').normalize('NFD').replace(/[゙゚]/g, '')]
        .map((c) => SMALL_KANA[c] ?? c)
        .join('')
        .replace(/[\s\p{P}\p{S}ーｰ]/gu, '');
}

function distance(a, b) {
    const x = [...a];
    const y = [...b];
    let prev = Array.from({ length: y.length + 1 }, (_, j) => j);
    for (let i = 1; i <= x.length; i++) {
        const cur = [i];
        for (let j = 1; j <= y.length; j++) {
            cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (x[i - 1] === y[j - 1] ? 0 : 1));
        }
        prev = cur;
    }
    return prev[y.length];
}

/** ならした名前どうしが同じ相手らしいか。頭の COMPARE_CHARS 文字で、違いが半分以下なら同じ */
function sameTarget(a, b) {
    const x = [...a].slice(0, COMPARE_CHARS).join('');
    const y = [...b].slice(0, COMPARE_CHARS).join('');
    return distance(x, y) <= Math.floor(Math.max([...x].length, [...y].length) / 2);
}

export class TargetVote {
    constructor() {
        this.clear();
    }

    clear() {
        this.targets = []; // {samples: string[], count: number, label: string}
    }

    /**
     * 読めた名前を 1 回数え、その相手がボスかを返す。
     * @param {string|null} name HP の範囲で % の後ろに読めた文字
     * @returns {{boss: boolean|null, label: string|null, bossLabel: string|null}}
     *          boss: true ボス / false ボスではない / null 見分けられない（名前が短い・まだ数が足りない）
     */
    judge(name) {
        const key = normalizeTargetName(name);
        if ([...key].length < NAME_MIN_CHARS) {
            return { boss: null, label: null, bossLabel: null };
        }
        let target = this.targets.find((t) => t.samples.some((s) => sameTarget(s, key)));
        if (!target) {
            target = { samples: [], count: 0, label: name.trim() };
            this.targets.push(target);
        }
        target.count++;
        if (target.samples.length < SAMPLES_MAX && !target.samples.includes(key)) {
            target.samples.push(key);
        }
        const total = this.targets.reduce((n, t) => n + t.count, 0);
        if (total < BOSS_VOTE_MIN) {
            return { boss: null, label: target.label, bossLabel: null };
        }
        // 同数なら先に見えたほう（プルの直後はボスを殴っていることが多い）
        const boss = this.targets.reduce((a, b) => (b.count > a.count ? b : a));
        return { boss: boss === target, label: target.label, bossLabel: boss.label };
    }
}
