# タイムラインの編集画面（editor.html、開発用）のブラウザ試験。保存のフォルダ・ファイルの選択は偽の窓に差し替え、書いた XML を受け取って確かめる。
# 使い方: python3 tools/check-editor-ui.py [サイトの URL]
import sys
import xml.etree.ElementTree as ET
from urllib.parse import urlsplit
from playwright.sync_api import sync_playwright

base = (sys.argv[1] if len(sys.argv) > 1 else 'https://192.168.11.100:8011/ff14tools/castline/').rstrip('/') + '/'
FILE = 'aac-cruiserweight-m1-savage.xml'
# 偽の timelines フォルダ（サーバーの写しを読んで持つ。元のファイルに書いた中身は __saved、別のファイルは __other）
FAKE_SAVE = '''
window.__saved = []; window.__other = []; window.__disk = {};
const granted = async () => 'granted';
const writable = (done) => async () => { let buf = ''; return { write: async (s) => { buf += s; }, close: async () => done(buf) }; };
const fakeFile = (name) => ({ name, kind: 'file', queryPermission: granted, requestPermission: granted,
    getFile: async () => ({ text: async () => window.__disk[name] }),
    createWritable: writable((buf) => { window.__disk[name] = buf; window.__saved.push(buf); }) });
window.showDirectoryPicker = async () => {
    for (const f of ['index.xml', '%s']) { window.__disk[f] = await fetch('timelines/' + f, { cache: 'no-store' }).then((r) => r.text()); }
    return { name: 'timelines', kind: 'directory', queryPermission: granted, requestPermission: granted,
        getFileHandle: async (n) => { if (!(n in window.__disk)) { throw new DOMException('missing', 'NotFoundError'); } return fakeFile(n); } };
};
window.showSaveFilePicker = async (opts) => ({ name: 'other-' + opts.suggestedName, createWritable: writable((buf) => window.__other.push(buf)) });
''' % FILE

with sync_playwright() as p:
    # 開発以外のホスト名では動かないこと（同じサーバーを別の名前で開く）
    host = urlsplit(base).hostname
    b = p.chromium.launch(args=['--no-sandbox', f'--host-resolver-rules=MAP castline-public.test {host}'])
    page = b.new_page(ignore_https_errors=True)
    page.goto(base.replace(host, 'castline-public.test', 1) + 'editor.html')
    page.wait_for_selector('#ed-blocked:not([hidden])')
    assert page.locator('#ed-app').is_hidden()
    page.close()

    page = b.new_page(ignore_https_errors=True, viewport={'width': 1440, 'height': 1000})
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.add_init_script(FAKE_SAVE)
    dialogs = []

    def on_dialog(d):
        dialogs.append(d.message)
        # 元のファイルがほかで変わっていたときの確認だけ断る
        d.dismiss() if 'ほかで変わっています' in d.message else d.accept()
    page.on('dialog', on_dialog)
    page.goto(base + 'editor.html')
    page.wait_for_function('document.querySelectorAll("#ed-source option").length > 1')
    original = page.evaluate('(f) => fetch("timelines/" + f, {cache: "no-store"}).then((r) => r.text())', FILE)
    page.locator('#ed-source').select_option(f'site:{FILE}')
    page.locator('#ed-open-source').click()
    page.wait_for_selector('#ed-editor:not([hidden])')
    page.wait_for_function('document.getElementById("ed-check-status").textContent.includes("誤りはありません")')
    assert '開きました。' in page.locator('#ed-file-status').inner_text()
    rows = page.locator('#ed-entries tbody tr')
    n = rows.count()
    first_t = rows.nth(0).locator('[data-col="t"]').input_value()

    assert 'サーバーの元のファイル' in page.locator('#ed-current').inner_text()
    assert page.locator('#ed-dir-field').is_visible()

    # 何も変えずに元のファイルに保存すると元と同じ文字（初回は timelines フォルダを指定する）
    page.keyboard.press('Control+s')
    page.wait_for_function('window.__saved.length === 1')
    assert page.evaluate('window.__saved[0]') == original, '変えずに保存した XML が元と違う'
    assert '指定済み' in page.locator('#ed-dir').inner_text()

    # 1 行目の text を直し、t は欄を離れると 1 桁にそろう
    rows.nth(0).locator('[data-col="text"]').fill('試験の表示')
    rows.nth(0).locator('[data-col="t"]').fill('7')
    rows.nth(0).locator('[data-col="castname"]').click()
    assert rows.nth(0).locator('[data-col="t"]').input_value() == '7.0'
    assert page.locator('#ed-undo').is_enabled(), '入力して欄を離れたのに「元に戻す」が押せない'
    assert '保存していない変更あり' in page.locator('#ed-current').inner_text()

    # 行を選んで複製・コピー・貼り付け・追加・削除
    rows.nth(1).locator('[data-action="select"]').check()
    page.locator('#ed-row-dup').click()
    assert rows.count() == n + 1
    assert rows.nth(2).locator('[data-col="castname"]').input_value() == rows.nth(1).locator('[data-col="castname"]').input_value()
    page.locator('#ed-row-copy').click()
    page.locator('#ed-row-paste').click()
    assert rows.count() == n + 2
    page.locator('#ed-row-add').click()
    assert rows.count() == n + 3
    page.wait_for_function('document.getElementById("ed-check-status").textContent.includes("誤りが")')  # castname が空
    page.keyboard.type('試験の技')
    page.wait_for_function('document.getElementById("ed-check-status").textContent.includes("誤りはありません")')
    added = page.locator('#ed-entries tbody tr.selected')
    assert added.count() == 1
    added.locator('[data-col="sync"]').uncheck()
    added.locator('[data-col="gimmick_icon"]').fill('tower.png')
    assert 'none' not in added.locator('img.ed-icon').get_attribute('class')
    page.locator('#ed-row-delete').click()
    assert rows.count() == n + 2

    # 元に戻す・やり直す（入力欄の外で Ctrl+Z）
    page.locator('#ed-h-entries').click()
    page.keyboard.press('Control+z')
    assert rows.count() == n + 3
    page.keyboard.press('Control+y')
    assert rows.count() == n + 2

    # 絞り込み
    page.locator('#ed-filter').fill('試験の表示')
    assert page.locator('#ed-entries tbody tr:not([hidden])').count() == 1
    page.locator('#ed-filter').fill('')

    # フェーズの追加（id は重ならない）と移り先
    phases = page.locator('#ed-phase option').count()
    page.locator('#ed-phase-add').click()
    assert page.locator('#ed-phase option').count() == phases + 1
    page.locator('#ed-row-add').click()
    page.keyboard.type('次のフェーズの技')
    page.locator('#ed-phase').select_option('0')
    page.locator('#ed-next-add').click()
    page.locator('#ed-next tbody tr').last.locator('[data-col="cast"]').fill('試験の技')

    # ほかのフェーズと同じ id にはできない
    second_id = page.locator('#ed-phase option').nth(1).inner_text().split('. ')[1].split(' ')[0].split('（')[0]
    page.locator('#ed-phase-id').fill(second_id)
    page.locator('#ed-phase-name').click()
    assert 'ほかのフェーズで使っています' in page.locator('#ed-row-status').inner_text()
    assert page.locator('#ed-phase-id').input_value() != second_id

    # 別のファイルに保存しても、元のファイルへの変更ありは残る
    page.locator('#ed-save-as').click()
    page.wait_for_function('window.__other.length === 1')
    assert '別のファイル other-' in page.locator('#ed-file-status').inner_text()
    assert '保存していない変更あり' in page.locator('#ed-current').inner_text()
    assert page.evaluate('window.__saved.length') == 1

    # 入力中のフェーズ名も Ctrl+S で保存される
    page.locator('#ed-phase-name').fill('試験の前半')
    page.keyboard.press('Control+s')
    page.wait_for_function('window.__saved.length === 2')
    saved = page.evaluate('window.__saved[1]')
    root = ET.fromstring(saved.encode('utf-8'))
    p1 = root.findall('phase')[0]
    assert p1.get('name') == '試験の前半'
    entries = p1.findall('entry')
    assert len(entries) == n + 2
    assert entries[0].get('text') == '試験の表示' and entries[0].get('t') == '7.0'
    assert len(root.findall('phase')) == phases + 1
    new_phase = root.findall('phase')[1]
    assert new_phase.find('entry').get('castname') == '次のフェーズの技'
    assert p1.findall('next')[-1].get('to') == new_phase.get('id') and p1.findall('next')[-1].get('cast') == '試験の技'
    assert '<entry t="7.0" text="試験の表示" castname=' in saved  # 属性の順
    assert '保存していない変更あり' not in page.locator('#ed-current').inner_text()
    assert page.evaluate('window.__other.length') == 1

    # 元のファイルが開いた後にほかで変わっていたら、確かめてから書く（断れば書かない）
    page.evaluate('(f) => { window.__disk[f] = window.__disk[f].replace("<title>", "<title>外で直した"); }', FILE)
    rows.nth(0).locator('[data-col="text"]').fill('もう一度')
    page.locator('#ed-save').click()
    page.wait_for_function('document.getElementById("ed-file-status").textContent.includes("保存をやめました")')
    assert page.evaluate('window.__saved.length') == 2

    # 狭い画面でもページ全体は横にはみ出さない（表は枠の中でスクロール）
    page.set_viewport_size({'width': 390, 'height': 844})
    assert not page.evaluate('document.documentElement.scrollWidth > innerWidth')
    assert not errors, errors
    print(f'Editor: blocked on non-dev host, unchanged save identical, edit/dup/copy/paste/add/delete/undo/redo/filter/phase/next saved ({n} rows).')
    b.close()
