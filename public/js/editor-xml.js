// タイムライン編集画面（開発用、editor.html）の XML の読み書き。属性は書かれた文字のまま持ち、
// 何も変えなければ配信の XML と同じ文字に戻す（timeline-xml.js の toTimelineXml は数を 1 桁に揃え、<note> の " を &quot; にするため使わない）。
// 書き出す順は toTimelineXml・生成画面と同じ（README の「タイムラインファイル」）。知らない属性・要素は、知っているものの後ろに残す

export const HEAD_FIELDS = ['format', 'content', 'title', 'author', 'license', 'sync-window', 'note'];
export const PHASE_ATTRS = ['id', 'name', 'start'];
export const ENTRY_ATTRS = ['t', 'text', 'castname', 'duration', 'sync', 'tts', 'window', 'gimmick_icon', 'skills_icon'];
export const NEXT_ATTRS = ['to', 'at', 'cast', 'from', 'until', 'hp', 'time', 'hp-lost'];

const attrsOf = (el) => Object.fromEntries([...el.attributes].map((a) => [a.name, a.value]));

/**
 * XML を編集用の形にする。
 * @returns {{model: object|null, error: string, comments: number}} model は
 *   { head: {format,…}, extra: string[], phases: [{ attrs, entries: [{attrs}], next: [{attrs}], extra: string[] }] }。
 *   comments は書き出すと消えるコメントの数
 */
export function readEditorXml(text) {
    const doc = new DOMParser().parseFromString(text, 'application/xml');
    const error = doc.querySelector('parsererror');
    if (error) {
        const detail = error.textContent.replace(/^This page contains the following errors:/, '').trim().split('\n')[0];
        return { model: null, error: `XML として読めません: ${detail}`, comments: 0 };
    }
    const root = doc.documentElement;
    if (root.tagName !== 'timeline') {
        return { model: null, error: 'いちばん外側の要素が <timeline> ではありません', comments: 0 };
    }
    const serializer = new XMLSerializer();
    const model = { head: {}, extra: [], phases: [] };
    for (const el of root.children) {
        if (HEAD_FIELDS.includes(el.tagName) && !(el.tagName in model.head)) {
            model.head[el.tagName] = el.textContent.trim();
        } else if (el.tagName === 'phase') {
            const phase = { attrs: attrsOf(el), entries: [], next: [], extra: [] };
            for (const c of el.children) {
                if (c.tagName === 'entry') {
                    phase.entries.push({ attrs: attrsOf(c) });
                } else if (c.tagName === 'next') {
                    phase.next.push({ attrs: attrsOf(c) });
                } else {
                    phase.extra.push(serializer.serializeToString(c));
                }
            }
            model.phases.push(phase);
        } else {
            model.extra.push(serializer.serializeToString(el));
        }
    }
    const walker = doc.createTreeWalker(doc, NodeFilter.SHOW_COMMENT);
    let comments = 0;
    while (walker.nextNode()) {
        comments++;
    }
    return { model, error: '', comments };
}

const escapeText = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escapeAttr = (s) => escapeText(s).replace(/"/g, '&quot;');

// 決まった順の属性の後ろに、知らない属性を書かれた順で付ける。空の属性は書かない（tts="" は無いのと同じ）
function attrText(attrs, order) {
    const names = [...order, ...Object.keys(attrs).filter((k) => !order.includes(k))];
    return names.filter((k) => attrs[k] !== undefined && attrs[k] !== '').map((k) => ` ${k}="${escapeAttr(attrs[k])}"`).join('');
}

/** 編集用の形を XML にする（readEditorXml の逆） */
export function writeEditorXml(model) {
    const lines = ['<?xml version="1.0" encoding="utf-8"?>', '<timeline>'];
    for (const name of HEAD_FIELDS) {
        const value = model.head[name];
        if (value !== undefined && value !== '') {
            lines.push(`  <${name}>${escapeText(value)}</${name}>`);
        }
    }
    lines.push(...model.extra.map((x) => `  ${x}`));
    for (const phase of model.phases) {
        lines.push(`  <phase${attrText(phase.attrs, PHASE_ATTRS)}>`);
        lines.push(...phase.entries.map((e) => `    <entry${attrText(e.attrs, ENTRY_ATTRS)}/>`));
        lines.push(...phase.next.map((n) => `    <next${attrText(n.attrs, NEXT_ATTRS)}/>`));
        lines.push(...phase.extra.map((x) => `    ${x}`));
        lines.push('  </phase>');
    }
    lines.push('</timeline>', '');
    return lines.join('\n');
}

/** 一行の予定（entry）を XML の 1 行にする（コピーしたときにテキストとしても渡す） */
export const entryLine = (entry) => `<entry${attrText(entry.attrs, ENTRY_ATTRS)}/>`;
