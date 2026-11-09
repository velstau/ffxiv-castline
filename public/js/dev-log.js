// 開発中だけ、画面の記録をサーバーにも保存する（2026-11-09。戦闘前に戦闘開始と判定した件を、後から記録で確かめるため）。
// 送り先 _devlog は開発の nginx（default.conf）にだけあり、本番には無い。開発のホスト以外では何もしない。
// 保存先はサーバーの castline/_devlog/logs/日付/画面-セッション.log（_devlog/receive.php）

export const DEV_HOSTS = new Set(['192.168.11.100', 'localhost', '127.0.0.1']);

const FLUSH_MS = 2000;
const MAX_BUFFER = 20000; // 送れない間にためておく行の上限（超えたら古いものから捨てる）
// 1 回に送る量。受け口の上限（receive.php の MAX_LINES 5000）より少なく、送信中の keepalive の fetch と閉じるときの Beacon を
// 合わせても、ブラウザの送信枠（64 KiB）に収まる大きさ
const CHUNK_LINES = 1000;
const CHUNK_BYTES = 28000;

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
        // 受け口と同じく 4000 文字で切る（1 行でも送信枠を超えないように）
        this.buffer.push(`${stamp(at)} ${String(text).slice(0, 4000)}`);
        if (this.buffer.length > MAX_BUFFER) {
            this.buffer.splice(0, this.buffer.length - MAX_BUFFER);
        }
    }

    /** 先頭から、1 回で送る分を取り出す（受け口の行数の上限と、keepalive・sendBeacon の送信枠 64 KiB に収まるように） */
    takeChunk() {
        let bytes = 0;
        let count = 0;
        while (count < this.buffer.length && count < CHUNK_LINES) {
            bytes += this.buffer[count].length * 3 + 8; // UTF-8 の最大（日本語は 1 文字 3 バイト）
            if (count > 0 && bytes > CHUNK_BYTES) {
                break;
            }
            count++;
        }
        return this.buffer.splice(0, count);
    }

    bodyOf(lines) {
        return JSON.stringify({ session: this.session, page: this.page, lines });
    }

    async flush(leaving = false) {
        if (leaving) {
            // 送信中の fetch は keepalive なのでページを閉じても届く。残りを区切って Beacon に積み、断られた分はためたままにする
            // （戻る・進むでページが戻ってきたとき、次の回に送る）
            while (this.buffer.length > 0) {
                const lines = this.takeChunk();
                if (!navigator.sendBeacon(this.url, new Blob([this.bodyOf(lines)], { type: 'application/json' }))) {
                    this.buffer.unshift(...lines);
                    break;
                }
            }
            return;
        }
        if (this.sending) {
            return;
        }
        this.sending = true;
        try {
            while (this.buffer.length > 0) {
                const lines = this.takeChunk();
                try {
                    const res = await fetch(this.url, {
                        method: 'POST', body: this.bodyOf(lines), headers: { 'Content-Type': 'application/json' }, keepalive: true,
                    });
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
                    return;
                }
            }
        } finally {
            this.sending = false;
        }
    }
}
