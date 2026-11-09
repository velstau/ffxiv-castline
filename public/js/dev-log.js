// 開発中だけ、画面の記録をサーバーにも保存する（2026-11-09。戦闘前に戦闘開始と判定した件を、後から記録で確かめるため）。
// 送り先 _devlog は開発の nginx（default.conf）にだけあり、本番には無い。開発のホスト以外では何もしない。
// 保存先はサーバーの castline/_devlog/logs/日付/画面-セッション.log（_devlog/receive.php）

export const DEV_HOSTS = new Set(['192.168.11.100', 'localhost', '127.0.0.1']);

const FLUSH_MS = 2000;
const MAX_BUFFER = 20000; // 送れない間にためておく行の上限（超えたら古いものから捨てる）

const pad = (n, w = 2) => String(n).padStart(w, '0');

function stamp(at) {
    const d = new Date(at);
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

/**
 * @param {string} page 画面の名前（ファイル名の頭。英小文字）
 * @param {{onError?: (message: string) => void}} [options] 送れなかったとき（続けて失敗している間は最初の 1 回だけ）
 * @returns {DevLog|null} 開発のホストでなければ null
 */
export function createDevLog(page, options = {}) {
    if (!DEV_HOSTS.has(location.hostname)) {
        return null;
    }
    return new DevLog(page, options);
}

class DevLog {
    constructor(page, { onError } = {}) {
        const d = new Date();
        const random = Math.random().toString(36).slice(2, 6);
        this.session = `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}${pad(d.getSeconds())}-${random}`;
        this.page = page;
        this.file = `_devlog/logs/${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}/${page}-${this.session}.log`;
        this.url = new URL('_devlog', location.href).href;
        this.onError = onError;
        this.buffer = [];
        this.sending = false;
        this.failing = false;
        setInterval(() => this.flush(), FLUSH_MS);
        // 閉じる・再読み込みのときに残りを送る
        addEventListener('pagehide', () => this.flush(true));
    }

    /** 1 行足す（at は記録の時刻。読み取りの時刻を渡すと、画面の記録と同じ時刻になる） */
    line(text, at = Date.now()) {
        this.buffer.push(`${stamp(at)} ${text}`);
        if (this.buffer.length > MAX_BUFFER) {
            this.buffer.splice(0, this.buffer.length - MAX_BUFFER);
        }
    }

    async flush(leaving = false) {
        if (this.buffer.length === 0 || this.sending && !leaving) {
            return;
        }
        const lines = this.buffer.splice(0);
        const body = JSON.stringify({ session: this.session, page: this.page, lines });
        if (leaving) {
            navigator.sendBeacon(this.url, new Blob([body], { type: 'application/json' }));
            return;
        }
        this.sending = true;
        try {
            const res = await fetch(this.url, { method: 'POST', body, headers: { 'Content-Type': 'application/json' } });
            if (!res.ok) {
                throw new Error(`HTTP ${res.status}`);
            }
            this.failing = false;
        } catch (e) {
            // 送れなかった分は先頭に戻して、次の回に送る
            this.buffer.unshift(...lines);
            if (this.buffer.length > MAX_BUFFER) {
                this.buffer.splice(0, this.buffer.length - MAX_BUFFER);
            }
            if (!this.failing) {
                this.failing = true;
                this.onError?.(e.message);
            }
        } finally {
            this.sending = false;
        }
    }
}
