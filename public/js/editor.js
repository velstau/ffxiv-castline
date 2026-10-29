// タイムラインの編集画面（開発用、editor.html）。予定（entry）を 1 行ずつ直し、行の追加・複製・コピー・貼り付け・削除・並べ替えをする。
// XML の読み書きは editor-xml.js（文字のまま持つ）、検査は再生と同じ parseTimelineXml。2026-10-29 のユーザーの要望
import { readEditorXml, writeEditorXml, entryLine } from './editor-xml.js';
import { parseTimelineXml, parseTimelineIndex } from './timeline-xml.js';
import { STORE_LOCAL } from './timeline-source.js';
import { GIMMICK_ICONS, gimmickIcon } from './gimmick-icons.js';

// 開発のホストでだけ動かす（一般のプレイヤーには出さない）
const DEV_HOSTS = new Set(['192.168.11.100', 'localhost', '127.0.0.1']);
const TIMELINE_SITE = new URL('../timelines/', import.meta.url).href;
const STORE_CLIPBOARD = 'castline.editor.clipboard'; // コピーした行（[attrs]）。ほかのファイル・タブにも貼れるように
const IDB_NAME = 'castline-editor'; // サーバーの timelines フォルダ（共有フォルダ）の File System Access のハンドルを覚える
const XML_TYPES = [{ description: 'タイムライン（XML）', accept: { 'application/xml': ['.xml'] } }];
const HISTORY_MAX = 200;
const ENTRY_COLS = ['t', 'text', 'castname', 'duration', 'sync', 'tts', 'window', 'gimmick_icon', 'skills_icon'];
const NEXT_COLS = ['to', 'cast', 'at', 'from', 'until', 'hp', 'time', 'hp-lost'];
const NUM_COLS = new Set(['t', 'duration']); // 欄を離れたら小数 1 桁に揃える（README の決まり）
const NEXT_NUM_COLS = new Set(['at', 'from', 'until', 'hp', 'time', 'hp-lost']);

const $ = (id) => document.getElementById(id);
const state = {
    model: null,
    phaseIndex: 0,
    source: null, // 元の場所 { kind: 'site'|'file'|'local'|'upload', name, handle? }。「元のファイルに保存」の書き先
    savedXml: '', // 元の場所に最後に保存した（開いた）形。変更ありの判定に使う
    diskText: '', // 元の場所から読んだ・書いた文字そのもの。保存の前に元のファイルがほかで変わっていないかを見る
    selected: new Set(), // 行の key
    anchor: null, // Shift で範囲を選ぶときの起点の key
    history: [],
    future: [],
    pending: null, // 入力欄に入ったときの写し（変えたら元に戻すの履歴に積む）
    doc: 0, // 開いた文書の番号。読み込み・保存を待つ間に別の文書を開いたかを見分ける
};
let opening = 0; // 最後に始めた読み込みの番号
let nextKey = 1;

// ── 保存（localStorage） ──
function load(key, fallback) {
    try {
        const raw = localStorage.getItem(key);
        return raw === null ? fallback : JSON.parse(raw);
    } catch {
        return fallback;
    }
}
function save(key, value) {
    try {
        localStorage.setItem(key, JSON.stringify(value));
        return true;
    } catch {
        return false;
    }
}
function setStatus(id, text, kind = '') {
    $(id).textContent = text;
    $(id).className = `read-status ${kind}`.trim();
}

// ── 編集の形 ──
const phase = () => state.model.phases[state.phaseIndex];
const newEntry = (attrs) => ({ attrs: { ...attrs }, key: nextKey++ });
function withKeys(model) {
    for (const p of model.phases) {
        p.entries = p.entries.map((e) => newEntry(e.attrs));
    }
    return model;
}
const snapshot = () => JSON.stringify({ model: state.model, phaseIndex: state.phaseIndex });
const xmlOf = () => writeEditorXml(state.model);
const isNum = (v) => v !== undefined && v !== '' && Number.isFinite(Number(v));
const fixed1 = (v) => (isNum(v) ? Number(v).toFixed(1) : v);

/** 形を変える操作は change の中で行う（前の形を元に戻すの履歴に積む） */
function change(fn, { render = true } = {}) {
    const before = snapshot();
    fn();
    if (snapshot() !== before) {
        pushHistory(before);
    }
    if (render) {
        renderAll();
    } else {
        refresh();
    }
}
function pushHistory(before) {
    state.history.push(before);
    if (state.history.length > HISTORY_MAX) {
        state.history.shift();
    }
    state.future = [];
}
function restore(text) {
    const { model, phaseIndex } = JSON.parse(text);
    state.model = model;
    state.phaseIndex = Math.min(phaseIndex, model.phases.length - 1);
    const keys = new Set(phase()?.entries.map((e) => e.key) ?? []);
    state.selected = new Set([...state.selected].filter((k) => keys.has(k)));
    renderAll();
}
function undo() {
    if (state.history.length) {
        state.future.push(snapshot());
        restore(state.history.pop());
    }
}
function redo() {
    if (state.future.length) {
        state.history.push(snapshot());
        restore(state.future.pop());
    }
}

// ── 開く ──
async function loadSources() {
    const select = $('ed-source');
    select.replaceChildren();
    const site = document.createElement('optgroup');
    site.label = '配信（サイトの写し）';
    try {
        const res = await fetch(`${TIMELINE_SITE}index.xml`, { cache: 'no-store' });
        if (!res.ok) {
            throw new Error(`HTTP ${res.status}`);
        }
        for (const item of parseTimelineIndex(await res.text())) {
            site.append(new Option(`${item.title}（${item.file}）`, `site:${item.file}`));
        }
    } catch (e) {
        setStatus('ed-file-status', `配信の一覧を読めません: ${e.message}`, 'ng');
    }
    select.append(site);
    const local = document.createElement('optgroup');
    local.label = '手元のファイル（このブラウザ）';
    for (const t of load(STORE_LOCAL, [])) {
        local.append(new Option(t.name, `local:${t.name}`));
    }
    if (local.children.length) {
        select.append(local);
    }
}

function confirmDiscard() {
    return !isDirty() || confirm('保存していない変更があります。捨てて開きますか？');
}

async function openSource() {
    const value = $('ed-source').value;
    if (!value || !confirmDiscard()) {
        return;
    }
    const [kind, name] = [value.slice(0, value.indexOf(':')), value.slice(value.indexOf(':') + 1)];
    if (kind === 'site') {
        const token = ++opening;
        try {
            const res = await fetch(TIMELINE_SITE + name, { cache: 'no-store' });
            if (!res.ok) {
                throw new Error(`HTTP ${res.status}`);
            }
            const text = await res.text();
            // 待つ間に別のものを開き始めた・いまの文書を直したときは、黙って置き換えない
            if (token === opening && confirmDiscard()) {
                openXml(text, { kind: 'site', name });
            }
        } catch (e) {
            setStatus('ed-file-status', `${name} を読めません: ${e.message}`, 'ng');
        }
    } else {
        const item = load(STORE_LOCAL, []).find((t) => t.name === name);
        if (item) {
            openXml(item.xml, { kind: 'local', name });
        }
    }
}

async function openFile() {
    if (!confirmDiscard()) {
        return;
    }
    if (!window.showOpenFilePicker) {
        $('ed-file-input').click();
        return;
    }
    const token = ++opening;
    let handle;
    try {
        [handle] = await window.showOpenFilePicker({ id: 'castline-timelines', types: XML_TYPES });
    } catch (e) {
        pickerFailed(e);
        return;
    }
    const file = await handle.getFile();
    const text = await file.text();
    if (token === opening && confirmDiscard()) {
        openXml(text, { kind: 'file', name: file.name, handle });
    }
}

function openXml(text, source) {
    const { model, error, comments } = readEditorXml(text);
    if (!model) {
        setStatus('ed-file-status', `${source.name}: ${error}`, 'ng');
        return;
    }
    if (!model.phases.length) {
        model.phases.push({ attrs: { id: 'p1' }, entries: [], next: [], extra: [] });
    }
    state.model = withKeys(model);
    state.source = source;
    state.diskText = text;
    state.doc++;
    state.phaseIndex = 0;
    state.selected.clear();
    state.anchor = null;
    state.history = [];
    state.future = [];
    // 読んだ文字ではなく書き出した文字と比べる（書き方の違いだけでは「変更あり」にしない）
    state.savedXml = xmlOf();
    const same = state.savedXml === text.replace(/\r\n/g, '\n');
    const notes = [];
    if (comments) {
        notes.push(`コメントが ${comments} 件あります。保存するとコメントは消えます。`);
    }
    if (!same) {
        notes.push('書き出すと元のファイルと書き方が変わります（属性の順・空白など。中身は同じ）。');
    }
    setStatus('ed-file-status', notes.length ? `${source.name} を開きました。${notes.join('')}` : `${source.name} を開きました。`, notes.length ? 'warn' : 'ok');
    $('ed-editor').hidden = false;
    $('ed-filter').value = '';
    renderAll();
}

// ── 保存 ──
// 保存先は 2 つから選ぶ（2026-10-29 のユーザーの要望）: 「元のファイル」＝開いた場所（配信の一覧ならサーバーの public/timelines/ の同じファイル、
// ファイルから開いたならそのファイル、手元のファイルならこのブラウザ）、「別のファイル」＝毎回選ぶ。
// サーバーへは PHP などで書かず、共有フォルダの public/timelines/ を File System Access API で書く（nginx の設定は本番と共用で、Castline は静的のため）
function isDirty() {
    return Boolean(state.model) && xmlOf() !== state.savedXml;
}
function confirmErrors() {
    const { errors } = parseTimelineXml(xmlOf());
    return !errors.length || confirm(`検査で ${errors.length} 件の誤りがあります（再生画面では読めません）。このまま保存しますか？`);
}
async function writeTo(handle, xml) {
    const writable = await handle.createWritable();
    await writable.write(xml);
    await writable.close();
}
// 選ぶ窓を閉じた（AbortError）ときは何も出さない。開けなかったとき（クリックから時間が経った SecurityError など）は理由を出す
function pickerFailed(e) {
    if (e?.name !== 'AbortError') {
        setStatus('ed-file-status', `選ぶ窓を開けません（${e?.name ?? ''}: ${e?.message ?? e}）。もう一度ボタンを押してください。`, 'ng');
    }
}
const fsaSupported = () => Boolean(window.showDirectoryPicker && window.showSaveFilePicker);

// IndexedDB（File System Access のハンドルはここにだけ覚えられる）。覚えられなくても、そのたびに選べば使える
function idb(mode, fn) {
    return new Promise((resolve) => {
        try {
            const req = indexedDB.open(IDB_NAME, 1);
            req.onupgradeneeded = () => req.result.createObjectStore('handles');
            req.onerror = () => resolve(undefined);
            req.onsuccess = () => {
                try {
                    const tx = req.result.transaction('handles', mode);
                    const r = fn(tx.objectStore('handles'));
                    tx.oncomplete = () => resolve(r?.result);
                    tx.onerror = () => resolve(undefined);
                } catch {
                    resolve(undefined);
                }
            };
        } catch {
            resolve(undefined);
        }
    });
}
let timelinesDir = null; // サーバーの public/timelines/（共有フォルダ）

/** timelines フォルダを選ぶ。サイトの index.xml と同じ中身かで、サーバーのフォルダかを確かめる */
async function pickTimelinesDir() {
    let dir;
    try {
        dir = await window.showDirectoryPicker({ id: 'castline-timelines', mode: 'readwrite' });
    } catch (e) {
        pickerFailed(e);
        return null;
    }
    let local = '';
    try {
        local = await (await (await dir.getFileHandle('index.xml')).getFile()).text();
    } catch {
        setStatus('ed-file-status', `「${dir.name}」に index.xml がありません。共有フォルダの castline/public/timelines を選んでください。`, 'ng');
        return null;
    }
    const site = await fetch(`${TIMELINE_SITE}index.xml`, { cache: 'no-store' }).then((r) => r.text()).catch(() => '');
    if (local !== site && !confirm(`「${dir.name}」の index.xml がサイトのものと違います。サーバーの public/timelines ではなく、別の場所の写しかもしれません。このフォルダに保存しますか？`)) {
        return null;
    }
    timelinesDir = dir;
    await idb('readwrite', (store) => store.put(dir, 'timelines'));
    renderDir();
    return dir;
}
/** 覚えた timelines フォルダを、書ける状態で返す（ブラウザを開き直すと、もう一度許可を求められる）。無ければ選ばせる */
async function writableTimelinesDir() {
    const dir = timelinesDir ?? await idb('readonly', (store) => store.get('timelines'));
    if (dir) {
        try {
            if (await dir.queryPermission({ mode: 'readwrite' }) === 'granted' || await dir.requestPermission({ mode: 'readwrite' }) === 'granted') {
                timelinesDir = dir;
                renderDir();
                return dir;
            }
        } catch { /* 覚えたハンドルが使えない（フォルダが無い等）→ 選び直す */ }
    }
    // 確認の窓は挟まない（フォルダを選ぶ窓はクリックの直後にしか開けず、確認を読む間に開けなくなる）
    setStatus('ed-file-status', 'サーバーの timelines フォルダを選んでください（共有フォルダの …/ff14tools/castline/public/timelines）。', 'warn');
    return pickTimelinesDir();
}
function renderDir() {
    $('ed-dir').textContent = timelinesDir ? `指定済み（${timelinesDir.name}）` : '未指定（最初の保存のときに選びます）';
}

/** 元のファイルの、いまの文字と書き先 */
async function originTarget() {
    const { kind, name, handle } = state.source;
    if (kind === 'local') {
        return { read: async () => load(STORE_LOCAL, []).find((t) => t.name === name)?.xml ?? '', write: async (xml) => {
            const list = load(STORE_LOCAL, []);
            const item = list.find((t) => t.name === name);
            item ? (item.xml = xml) : list.push({ name, xml });
            if (!save(STORE_LOCAL, list)) {
                throw new Error('このブラウザの保存領域に書けません');
            }
        } };
    }
    if (!fsaSupported() || kind === 'upload') {
        throw new Error('このブラウザでは元のファイルに直接書けません（開発の https のページを Chrome で開いてください）。「別のファイルに保存」でダウンロードできます');
    }
    let fileHandle = handle;
    if (kind === 'site') {
        const dir = await writableTimelinesDir();
        if (!dir) {
            return null;
        }
        // 配信の一覧から開いたファイルなので、無ければ作らない（違うフォルダを選んだときに新しいファイルを作らないように）
        fileHandle = await dir.getFileHandle(name).catch(() => {
            throw new Error(`「${dir.name}」に ${name} がありません。timelines フォルダを指定し直してください`);
        });
    } else if (await fileHandle.queryPermission({ mode: 'readwrite' }) !== 'granted' && await fileHandle.requestPermission({ mode: 'readwrite' }) !== 'granted') {
        throw new Error('ファイルに書く許可がありません');
    }
    return { read: async () => (await fileHandle.getFile()).text(), write: (xml) => writeTo(fileHandle, xml) };
}

const originLabel = (source) => ({
    site: `サーバーの元のファイル（public/timelines/${source.name}）`,
    file: `開いたファイル（${source.name}）`,
    local: `このブラウザの手元のファイル（${source.name}）`,
    upload: `${source.name}（このブラウザでは元のファイルに書けません）`,
}[source.kind]);

async function saveOrigin() {
    if (!state.model || !confirmErrors()) {
        return;
    }
    const xml = xmlOf();
    // 比べる基準は保存を始めたときの文字に固定する（待つ間に同じファイルを開き直すと state.diskText が変わるため）
    const { doc, source, diskText } = state;
    try {
        const target = await originTarget();
        if (!target) {
            return;
        }
        // 開いた後に、ほかで直されていないか（エディタで直した・別のタブで保存した）
        const now = await target.read();
        if (now !== diskText && now !== xml && !confirm(`${originLabel(source)}は、開いた後にほかで変わっています。この画面の内容で上書きしますか？`)) {
            setStatus('ed-file-status', '保存をやめました。', 'warn');
            return;
        }
        // 待つ間に別の文書を開いた（開き直した）ら書かない。古い内容で、開き直した後のファイルを上書きしないように
        if (doc !== state.doc) {
            setStatus('ed-file-status', '保存の途中で別の文書を開いたので、保存をやめました。', 'warn');
            return;
        }
        await target.write(xml);
        if (doc === state.doc) {
            state.savedXml = xml;
            state.diskText = xml;
        }
        setStatus('ed-file-status', `${originLabel(source)}に保存しました。`, 'ok');
    } catch (e) {
        setStatus('ed-file-status', `保存できません: ${e.message}`, 'ng');
    }
    refresh();
}

/** 別のファイルに保存する。元のファイルは変えないので、「保存していない変更あり」はそのまま */
async function saveOther() {
    if (!state.model || !confirmErrors()) {
        return;
    }
    const xml = xmlOf();
    const name = state.source.name;
    if (!window.showSaveFilePicker) {
        download(xml, name);
        setStatus('ed-file-status', `${name} をダウンロードしました。`, 'ok');
        return;
    }
    let handle;
    try {
        handle = await window.showSaveFilePicker({ id: 'castline-other', suggestedName: name, types: XML_TYPES });
    } catch (e) {
        pickerFailed(e);
        return;
    }
    try {
        await writeTo(handle, xml);
        setStatus('ed-file-status', `別のファイル ${handle.name} に保存しました（元のファイルはそのまま）。`, 'ok');
    } catch (e) {
        setStatus('ed-file-status', `保存できません: ${e.message}`, 'ng');
    }
}
function download(xml, name) {
    const url = URL.createObjectURL(new Blob([xml], { type: 'application/xml' }));
    const a = Object.assign(document.createElement('a'), { href: url, download: name });
    document.body.append(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
}
function useInPlayer() {
    const xml = xmlOf();
    const { errors } = parseTimelineXml(xml);
    if (errors.length) {
        setStatus('ed-file-status', `検査の誤りが ${errors.length} 件あるので入れられません（再生画面で読めません）。`, 'ng');
        return;
    }
    const name = state.source.name;
    const list = load(STORE_LOCAL, []).filter((t) => t.name !== name);
    list.push({ name, xml });
    setStatus('ed-file-status', save(STORE_LOCAL, list)
        ? `再生画面の「手元のファイル」に ${name} を入れました。同じコンテンツなら配信より優先して使われます（試し終わったら再生画面で消してください）。`
        : 'このブラウザでは保存できません。', 'ok');
}
async function copyXml() {
    try {
        await navigator.clipboard.writeText(xmlOf());
        setStatus('ed-file-status', 'XML をコピーしました。', 'ok');
    } catch (e) {
        setStatus('ed-file-status', `コピーできません: ${e.message}`, 'ng');
    }
}

// ── 表示 ──
function renderAll() {
    // 表を作り直すと入力中の欄が消え、focusout が来ないことがある。入ったときの写しを残すと古い形を履歴に積むので捨てる
    state.pending = null;
    renderHead();
    renderPhases();
    renderNext();
    renderEntries();
    refresh();
}

function renderHead() {
    for (const el of document.querySelectorAll('[data-head]')) {
        el.value = state.model.head[el.dataset.head] ?? '';
    }
}

const phaseLabel = (p, i) => `${i + 1}. ${p.attrs.id ?? '(id なし)'}${p.attrs.name ? `（${p.attrs.name}）` : ''}${p.attrs.start === 'true' ? ' ・start' : ''} — ${p.entries.length} 行`;
function renderPhases() {
    $('ed-phase').replaceChildren(...state.model.phases.map((p, i) => new Option(phaseLabel(p, i), String(i))));
    $('ed-phase').value = String(state.phaseIndex);
    $('ed-phase-list').replaceChildren(...state.model.phases.map((p) => new Option(p.attrs.name ?? '', p.attrs.id ?? '')));
    const p = phase();
    $('ed-phase-id').value = p.attrs.id ?? '';
    $('ed-phase-name').value = p.attrs.name ?? '';
    $('ed-phase-start').checked = p.attrs.start === 'true';
    $('ed-phase-delete').disabled = state.model.phases.length <= 1;
    $('ed-phase-up').disabled = state.phaseIndex === 0;
    $('ed-phase-down').disabled = state.phaseIndex === state.model.phases.length - 1;
}

const extraText = (attrs, known) => Object.entries(attrs).filter(([k]) => !known.includes(k)).map(([k, v]) => `${k}="${v}"`).join(' ');

function cellInput(col, value, attrs = {}) {
    const input = Object.assign(document.createElement('input'), { className: 'form-control', value: value ?? '' });
    input.dataset.col = col;
    for (const [k, v] of Object.entries(attrs)) {
        input.setAttribute(k, v);
    }
    return input;
}

function renderNext() {
    const rows = phase().next.map((n, i) => {
        const tr = document.createElement('tr');
        tr.dataset.index = String(i);
        for (const col of NEXT_COLS) {
            const td = document.createElement('td');
            td.append(cellInput(col, n.attrs[col], col === 'to' ? { list: 'ed-phase-list', 'aria-label': 'to' } : { 'aria-label': col }));
            if (NEXT_NUM_COLS.has(col)) {
                td.firstChild.style.width = '5rem';
            }
            tr.append(td);
        }
        const extra = document.createElement('td');
        extra.className = 'c-extra';
        extra.textContent = extraText(n.attrs, NEXT_COLS);
        const del = document.createElement('td');
        del.append(Object.assign(document.createElement('button'), { type: 'button', className: 'btn btn-sm btn-outline-danger', textContent: '削除' }));
        del.firstChild.dataset.action = 'delete-next';
        tr.append(extra, del);
        return tr;
    });
    $('ed-next').tBodies[0].replaceChildren(...rows);
}

function iconImg(value) {
    const img = document.createElement('img');
    img.alt = '';
    const g = value ? gimmickIcon(value.replace(/\.[a-z0-9]+$/i, '')) : null;
    img.className = g ? 'ed-icon' : 'ed-icon none';
    if (g) {
        img.src = g.url;
        img.title = g.name;
    }
    return img;
}

function renderEntries() {
    const rows = phase().entries.map((e, i) => {
        const tr = document.createElement('tr');
        tr.dataset.key = String(e.key);
        const sel = document.createElement('td');
        sel.append(Object.assign(document.createElement('input'), { type: 'checkbox', className: 'form-check-input', checked: state.selected.has(e.key) }));
        sel.firstChild.dataset.action = 'select';
        sel.firstChild.setAttribute('aria-label', `${i + 1} 行目を選ぶ`);
        const no = document.createElement('td');
        no.className = 'c-no';
        no.textContent = String(i + 1);
        tr.append(sel, no);
        for (const col of ENTRY_COLS) {
            const td = document.createElement('td');
            td.className = `c-${col}`;
            if (col === 'sync') {
                td.append(Object.assign(document.createElement('input'), { type: 'checkbox', className: 'form-check-input', checked: e.attrs.sync !== 'false' }));
                td.firstChild.dataset.col = 'sync';
                td.firstChild.setAttribute('aria-label', '詠唱バーで合わせる');
            } else if (col === 'gimmick_icon') {
                td.append(iconImg(e.attrs[col]), cellInput(col, e.attrs[col], { list: 'ed-gimmick-list', 'aria-label': col }));
            } else {
                td.append(cellInput(col, e.attrs[col], { 'aria-label': col, ...(NUM_COLS.has(col) ? { inputmode: 'decimal' } : {}) }));
            }
            tr.append(td);
        }
        const extra = document.createElement('td');
        extra.className = 'c-extra';
        extra.textContent = extraText(e.attrs, ENTRY_COLS);
        tr.append(extra);
        markRow(tr, e);
        return tr;
    });
    $('ed-entries').tBodies[0].replaceChildren(...rows);
    applyFilter();
}

// 行の見た目（選択・表示だけ・数でない欄）
function markRow(tr, e) {
    tr.classList.toggle('selected', state.selected.has(e.key));
    tr.classList.toggle('no-sync', e.attrs.sync === 'false');
    for (const col of ['t', 'duration']) {
        const value = e.attrs[col];
        tr.querySelector(`[data-col="${col}"]`).classList.toggle('invalid', col === 't' ? !isNum(value) : value !== undefined && value !== '' && !isNum(value));
    }
    const w = e.attrs.window;
    tr.querySelector('[data-col="window"]').classList.toggle('invalid', Boolean(w) && !/^\s*-?[\d.]+[\s,]+-?[\d.]+\s*$/.test(w));
    tr.querySelector('[data-col="castname"]').classList.toggle('invalid', !e.attrs.castname);
}

function applyFilter() {
    const q = $('ed-filter').value.trim().toLowerCase();
    for (const tr of $('ed-entries').tBodies[0].rows) {
        const e = entryByKey(Number(tr.dataset.key));
        tr.hidden = Boolean(q) && !['text', 'castname', 'tts'].some((c) => (e.attrs[c] ?? '').toLowerCase().includes(q));
    }
}

// 検査・保存の状態・ボタン（形を変えるたびに呼ぶ。表は作り直さない）
let checkTimer = 0;
function refresh() {
    const dirty = isDirty();
    const name = state.source?.name ?? '';
    $('ed-current').replaceChildren(document.createTextNode(state.source ? originLabel(state.source) : ''));
    if (dirty) {
        $('ed-current').append(Object.assign(document.createElement('span'), { className: 'ed-dirty ms-2', textContent: '● 元のファイルに保存していない変更あり' }));
    }
    $('ed-dir-field').hidden = state.source?.kind !== 'site';
    document.title = `${dirty ? '● ' : ''}${name} — Castline タイムラインの編集（開発用）`;
    for (const id of ['ed-save', 'ed-save-as', 'ed-use-local', 'ed-copy-xml']) {
        $(id).disabled = !state.model;
    }
    const sel = state.selected.size;
    for (const id of ['ed-row-dup', 'ed-row-copy', 'ed-row-delete', 'ed-row-up', 'ed-row-down']) {
        $(id).disabled = !sel;
    }
    $('ed-row-paste').disabled = !load(STORE_CLIPBOARD, []).length;
    $('ed-undo').disabled = !state.history.length;
    $('ed-redo').disabled = !state.future.length;
    const visible = [...$('ed-entries').tBodies[0].rows].filter((tr) => !tr.hidden);
    $('ed-select-all').checked = visible.length > 0 && visible.every((tr) => state.selected.has(Number(tr.dataset.key)));
    clearTimeout(checkTimer);
    checkTimer = setTimeout(check, 200);
}

function check() {
    const { errors } = parseTimelineXml(xmlOf());
    setStatus('ed-check-status', errors.length ? `誤りが ${errors.length} 件あります（このままでは再生画面で読めません）。` : '誤りはありません。', errors.length ? 'ng' : 'ok');
    $('ed-errors').replaceChildren(...errors.slice(0, 50).map((t) => Object.assign(document.createElement('li'), { textContent: t })));
}

// ── 行の操作 ──
// フェーズを切り替えた直後に前のフェーズの欄の change が届くことがあるので、全部のフェーズから探す
const entryByKey = (key) => state.model.phases.flatMap((p) => p.entries).find((e) => e.key === key);
const selectedIndexes = () => phase().entries.map((e, i) => (state.selected.has(e.key) ? i : -1)).filter((i) => i >= 0);
const insertAt = () => {
    const idx = selectedIndexes();
    return idx.length ? idx[idx.length - 1] + 1 : phase().entries.length;
};
function insertRows(attrsList, verb) {
    const at = insertAt();
    const rows = attrsList.map((a) => newEntry(a));
    change(() => {
        phase().entries.splice(at, 0, ...rows);
        state.selected = new Set(rows.map((r) => r.key));
        state.anchor = rows[0]?.key ?? null;
    });
    setStatus('ed-row-status', `${rows.length} 行を${verb}しました（${at + 1} 行目から）。`, 'ok');
    const tr = $('ed-entries').querySelector(`tr[data-key="${rows[0]?.key}"]`);
    tr?.scrollIntoView({ block: 'nearest' });
    return tr;
}
function addRow() {
    const entries = phase().entries;
    const idx = selectedIndexes();
    const base = entries[idx.length ? idx[idx.length - 1] : entries.length - 1];
    const tr = insertRows([{ t: base?.attrs.t ?? '0.0', castname: '' }], '追加');
    tr?.querySelector('[data-col="castname"]').focus();
}
const selectedAttrs = () => selectedIndexes().map((i) => ({ ...phase().entries[i].attrs }));
function duplicateRows() {
    insertRows(selectedAttrs(), '複製');
}
async function copyRows() {
    const rows = selectedAttrs();
    if (!rows.length) {
        return;
    }
    save(STORE_CLIPBOARD, rows);
    // テキストとしても渡す（XML をエディタで直すときに貼れるように）。できなくても行のコピーは済んでいる
    try {
        await navigator.clipboard.writeText(rows.map((attrs) => `    ${entryLine({ attrs })}`).join('\n'));
    } catch { /* optional */ }
    setStatus('ed-row-status', `${rows.length} 行をコピーしました。`, 'ok');
    refresh();
}
function pasteRows() {
    const rows = load(STORE_CLIPBOARD, []);
    if (rows.length) {
        insertRows(rows, '貼り付け');
    }
}
function deleteRows() {
    const n = state.selected.size;
    if (!n) {
        return;
    }
    change(() => {
        phase().entries = phase().entries.filter((e) => !state.selected.has(e.key));
        state.selected.clear();
    });
    setStatus('ed-row-status', `${n} 行を削除しました（「元に戻す」で戻せます）。`, 'ok');
}
function moveRows(dir) {
    change(() => {
        const list = phase().entries;
        const order = dir < 0 ? list.map((_, i) => i) : list.map((_, i) => list.length - 1 - i);
        for (const i of order) {
            const j = i + dir;
            if (state.selected.has(list[i].key) && j >= 0 && j < list.length && !state.selected.has(list[j].key)) {
                [list[i], list[j]] = [list[j], list[i]];
            }
        }
    });
    $('ed-entries').querySelector('tr.selected')?.scrollIntoView({ block: 'nearest' });
}
function sortRows() {
    change(() => {
        const key = (e) => (isNum(e.attrs.t) ? Number(e.attrs.t) : Infinity);
        phase().entries = phase().entries.map((e, i) => [e, i]).sort((a, b) => key(a[0]) - key(b[0]) || a[1] - b[1]).map(([e]) => e);
    });
    setStatus('ed-row-status', 't の順に並べました（同じ t は今の順のまま）。', 'ok');
}
function toggleSelect(key, on, shift) {
    if (shift && state.anchor !== null) {
        const keys = phase().entries.map((e) => e.key);
        const [a, b] = [keys.indexOf(state.anchor), keys.indexOf(key)].sort((x, y) => x - y);
        if (a >= 0) {
            for (const k of keys.slice(a, b + 1)) {
                const tr = $('ed-entries').querySelector(`tr[data-key="${k}"]`);
                if (!tr.hidden) {
                    on ? state.selected.add(k) : state.selected.delete(k);
                }
            }
        }
    } else {
        on ? state.selected.add(key) : state.selected.delete(key);
    }
    state.anchor = key;
    for (const tr of $('ed-entries').tBodies[0].rows) {
        const k = Number(tr.dataset.key);
        tr.classList.toggle('selected', state.selected.has(k));
        tr.querySelector('[data-action="select"]').checked = state.selected.has(k);
    }
    refresh();
}

// ── フェーズの操作 ──
function uniquePhaseId() {
    const ids = new Set(state.model.phases.map((p) => p.attrs.id));
    let n = state.model.phases.length + 1;
    while (ids.has(`p${n}`)) {
        n++;
    }
    return `p${n}`;
}
function addPhase() {
    change(() => {
        state.model.phases.splice(state.phaseIndex + 1, 0, { attrs: { id: uniquePhaseId() }, entries: [], next: [], extra: [] });
        state.phaseIndex++;
        state.selected.clear();
    });
}
function deletePhase() {
    const p = phase();
    const refs = state.model.phases.flatMap((q) => q.next).filter((n) => n.attrs.to === p.attrs.id).length;
    if (!confirm(`フェーズ ${p.attrs.id}（${p.entries.length} 行）を削除しますか？${refs ? `\nこのフェーズへの移り先（next）が ${refs} か所あり、検査の誤りになります。` : ''}`)) {
        return;
    }
    change(() => {
        state.model.phases.splice(state.phaseIndex, 1);
        state.phaseIndex = Math.max(0, state.phaseIndex - 1);
        state.selected.clear();
    });
}
function movePhase(dir) {
    change(() => {
        const list = state.model.phases;
        const j = state.phaseIndex + dir;
        [list[state.phaseIndex], list[j]] = [list[j], list[state.phaseIndex]];
        state.phaseIndex = j;
    });
}
// id を変えたら、ほかのフェーズの移り先（to）も付け替える
function renamePhase(oldId, newId) {
    let n = 0;
    for (const q of state.model.phases) {
        for (const rule of q.next) {
            if (oldId && rule.attrs.to === oldId) {
                rule.attrs.to = newId;
                n++;
            }
        }
    }
    return n;
}

// ── 入力 ──
function setAttr(attrs, col, value) {
    if (value === '' || value === undefined) {
        delete attrs[col];
    } else {
        attrs[col] = value;
    }
}
// 入力欄に入ったときの形を覚え、変えて離れたら元に戻すの履歴に積む
function beginEdit() {
    if (state.model && state.pending === null) {
        state.pending = snapshot();
    }
}
function endEdit() {
    if (state.pending !== null && state.pending !== snapshot()) {
        pushHistory(state.pending);
        state.pending = null;
        refresh(); // 「元に戻す」を押せるように
    }
    state.pending = null;
}

function bindEntries() {
    const body = $('ed-entries').tBodies[0];
    body.addEventListener('focusin', beginEdit);
    body.addEventListener('input', (ev) => {
        const input = ev.target;
        const col = input.dataset.col;
        if (!col || col === 'sync') {
            return;
        }
        const tr = input.closest('tr');
        const e = entryByKey(Number(tr.dataset.key));
        if (!e) {
            return;
        }
        setAttr(e.attrs, col, input.value);
        if (col === 'gimmick_icon') {
            input.previousElementSibling.replaceWith(iconImg(input.value));
        }
        markRow(tr, e);
        refresh();
    });
    body.addEventListener('change', (ev) => {
        const input = ev.target;
        const tr = input.closest('tr');
        const e = entryByKey(Number(tr.dataset.key));
        if (!e) {
            return; // 消した行・作り直す前の表の欄
        }
        if (input.dataset.action === 'select') {
            toggleSelect(e.key, input.checked, ev.shiftKey || shiftDown);
            return;
        }
        if (input.dataset.col === 'sync') {
            beginEdit();
            setAttr(e.attrs, 'sync', input.checked ? '' : 'false');
            endEdit();
        } else if (NUM_COLS.has(input.dataset.col) && isNum(input.value) && fixed1(input.value) !== input.value) {
            input.value = fixed1(input.value);
            setAttr(e.attrs, input.dataset.col, input.value);
        }
        markRow(tr, e);
        refresh();
    });
    body.addEventListener('focusout', endEdit);
}

function bindNext() {
    const body = $('ed-next').tBodies[0];
    body.addEventListener('focusin', beginEdit);
    body.addEventListener('focusout', endEdit);
    body.addEventListener('input', (ev) => {
        const col = ev.target.dataset.col;
        if (col) {
            setAttr(phase().next[Number(ev.target.closest('tr').dataset.index)].attrs, col, ev.target.value);
            refresh();
        }
    });
    body.addEventListener('click', (ev) => {
        if (ev.target.dataset.action === 'delete-next') {
            const i = Number(ev.target.closest('tr').dataset.index);
            change(() => phase().next.splice(i, 1));
        }
    });
    $('ed-next-add').addEventListener('click', () => {
        const other = state.model.phases[state.phaseIndex + 1] ?? state.model.phases.find((p) => p !== phase());
        change(() => phase().next.push({ attrs: { to: other?.attrs.id ?? '', cast: '' } }));
    });
}

function bindHeadAndPhase() {
    for (const el of document.querySelectorAll('[data-head]')) {
        el.addEventListener('focus', beginEdit);
        el.addEventListener('blur', endEdit);
        el.addEventListener('input', () => {
            setAttr(state.model.head, el.dataset.head, el.value);
            refresh();
        });
    }
    $('ed-phase').addEventListener('change', () => {
        state.phaseIndex = Number($('ed-phase').value);
        state.selected.clear();
        state.anchor = null;
        renderAll();
    });
    $('ed-phase-name').addEventListener('change', () => change(() => setAttr(phase().attrs, 'name', $('ed-phase-name').value)));
    $('ed-phase-start').addEventListener('change', () => change(() => setAttr(phase().attrs, 'start', $('ed-phase-start').checked ? 'true' : '')));
    $('ed-phase-id').addEventListener('change', () => {
        const oldId = phase().attrs.id;
        const newId = $('ed-phase-id').value.trim();
        // 空や、ほかのフェーズと同じ id にはしない（移り先の付け替えで、別のフェーズへの to まで変わってしまう）
        if (!newId || state.model.phases.some((p, i) => i !== state.phaseIndex && p.attrs.id === newId)) {
            $('ed-phase-id').value = oldId ?? '';
            setStatus('ed-row-status', newId ? `id「${newId}」はほかのフェーズで使っています。` : 'id は空にできません。', 'ng');
            return;
        }
        let n = 0;
        change(() => {
            setAttr(phase().attrs, 'id', newId);
            n = renamePhase(oldId, newId);
        });
        if (n) {
            setStatus('ed-row-status', `移り先（to）の ${oldId} を ${newId} に ${n} か所付け替えました。`, 'ok');
        }
    });
    $('ed-phase-add').addEventListener('click', addPhase);
    $('ed-phase-delete').addEventListener('click', deletePhase);
    $('ed-phase-up').addEventListener('click', () => movePhase(-1));
    $('ed-phase-down').addEventListener('click', () => movePhase(1));
}

let shiftDown = false;
function bindKeys() {
    addEventListener('keydown', (ev) => {
        shiftDown = ev.shiftKey;
        if (!state.model || !(ev.ctrlKey || ev.metaKey || ev.key === 'Delete')) {
            return;
        }
        const k = ev.key.toLowerCase();
        if ((ev.ctrlKey || ev.metaKey) && k === 's') {
            ev.preventDefault();
            // 入力中の欄を確定してから保存する（フェーズの id・name は change で反映するため）
            document.activeElement?.blur?.();
            ev.shiftKey ? saveOther() : saveOrigin();
            return;
        }
        // 文字の入力欄の中では、ブラウザの元に戻す・コピーなどをそのまま使う
        const t = ev.target;
        if (t.matches?.('textarea, input:not([type="checkbox"]), select')) {
            return;
        }
        if (ev.key === 'Delete' && state.selected.size) {
            ev.preventDefault();
            deleteRows();
        } else if (k === 'z' && !ev.shiftKey) {
            ev.preventDefault();
            undo();
        } else if (k === 'y' || (k === 'z' && ev.shiftKey)) {
            ev.preventDefault();
            redo();
        } else if (k === 'c' && state.selected.size && !getSelection().toString()) {
            ev.preventDefault();
            copyRows();
        } else if (k === 'v') {
            ev.preventDefault();
            pasteRows();
        }
    });
    addEventListener('keyup', (ev) => { shiftDown = ev.shiftKey; });
}

function init() {
    if (!DEV_HOSTS.has(location.hostname)) {
        $('ed-blocked').hidden = false;
        return;
    }
    $('ed-app').hidden = false;
    try {
        document.documentElement.dataset.bsTheme = localStorage.getItem('castline.theme') === 'light' ? 'light' : 'dark';
    } catch { /* optional preference */ }
    $('ed-gimmick-list').replaceChildren(...GIMMICK_ICONS.map((g) => new Option(g.name, `${g.id}.png`)));
    loadSources();
    $('ed-open-source').addEventListener('click', openSource);
    $('ed-open-file').addEventListener('click', openFile);
    $('ed-file-input').addEventListener('change', async (ev) => {
        const file = ev.target.files[0];
        if (file) {
            openXml(await file.text(), { kind: 'upload', name: file.name }); // 元のファイルには書けない（ハンドルが無い）
        }
        ev.target.value = '';
    });
    $('ed-save').addEventListener('click', saveOrigin);
    $('ed-save-as').addEventListener('click', saveOther);
    $('ed-dir-pick').addEventListener('click', pickTimelinesDir);
    if (window.showDirectoryPicker) {
        idb('readonly', (store) => store.get('timelines')).then((dir) => {
            timelinesDir = timelinesDir ?? dir ?? null;
            renderDir();
        });
    } else {
        $('ed-dir-pick').disabled = true;
    }
    $('ed-use-local').addEventListener('click', useInPlayer);
    $('ed-copy-xml').addEventListener('click', copyXml);
    $('ed-row-add').addEventListener('click', addRow);
    $('ed-row-dup').addEventListener('click', duplicateRows);
    $('ed-row-copy').addEventListener('click', copyRows);
    $('ed-row-paste').addEventListener('click', pasteRows);
    $('ed-row-delete').addEventListener('click', deleteRows);
    $('ed-row-up').addEventListener('click', () => moveRows(-1));
    $('ed-row-down').addEventListener('click', () => moveRows(1));
    $('ed-row-sort').addEventListener('click', sortRows);
    $('ed-undo').addEventListener('click', undo);
    $('ed-redo').addEventListener('click', redo);
    $('ed-filter').addEventListener('input', () => {
        state.selected.clear();
        renderEntries();
        refresh();
    });
    $('ed-select-all').addEventListener('change', (ev) => {
        for (const tr of $('ed-entries').tBodies[0].rows) {
            if (!tr.hidden) {
                ev.target.checked ? state.selected.add(Number(tr.dataset.key)) : state.selected.delete(Number(tr.dataset.key));
            }
        }
        renderEntries();
        refresh();
    });
    bindEntries();
    bindNext();
    bindHeadAndPhase();
    bindKeys();
    addEventListener('storage', (ev) => {
        if (ev.key === STORE_CLIPBOARD && state.model) {
            refresh();
        }
    });
    addEventListener('beforeunload', (ev) => {
        if (isDirty()) {
            ev.preventDefault();
        }
    });
}

init();
