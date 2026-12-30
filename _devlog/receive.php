<?php

declare(strict_types=1);

/*
 * Castline の開発用の記録の受け口（開発だけ）。
 *
 * 再生画面などが開発のホスト（public/js/dev-log.js の DEV_HOSTS）で開かれたとき、画面の記録と読み取った生の文字を
 * POST /ff14tools/castline/_devlog に送ってくるので、logs/日付/画面-セッション.log に追記する。
 * nginx の転送は開発の default.conf にだけ書く（本番と共用の vel-forge.dev.locations.conf には書かない）。
 * このファイルは public の外にあるので、本番の nginx（public/ を静的に出すだけ）からは実行されない。
 *
 * 本文: {"session": "20261109-213015-ab12", "page": "player", "lines": ["21:30:15.123 …", …]}
 */

const MAX_LINES = 5000;
const MAX_LINE_CHARS = 4000;

header('Cache-Control: no-store');

if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') {
    http_response_code(405);
    exit;
}

$body = json_decode((string) file_get_contents('php://input'), true);
$session = is_array($body) ? ($body['session'] ?? null) : null;
$page = is_array($body) ? ($body['page'] ?? null) : null;
$lines = is_array($body) ? ($body['lines'] ?? null) : null;
if (!is_string($session) || !preg_match('/^[0-9A-Za-z_-]{1,64}$/', $session)
    || !is_string($page) || !preg_match('/^[a-z]{1,20}$/', $page)
    || !is_array($lines) || count($lines) > MAX_LINES) {
    http_response_code(400);
    exit;
}

$text = '';
foreach ($lines as $line) {
    if (!is_string($line)) {
        continue;
    }
    // 1 行 1 件にする（記録の文に改行が入っていても、行が混ざらないように）
    $line = str_replace(["\r", "\n"], ' ', mb_substr($line, 0, MAX_LINE_CHARS));
    $text .= $line . "\n";
}

// セッション ID の先頭 8 文字が日付（YYYYMMDD）。合わなければ今日の日付のフォルダに入れる
$day = preg_match('/^(\d{4})(\d{2})(\d{2})-/', $session, $m) ? "{$m[1]}-{$m[2]}-{$m[3]}" : date('Y-m-d');
$dir = __DIR__ . '/logs/' . $day;
if (!is_dir($dir) && !mkdir($dir, 0775, true) && !is_dir($dir)) {
    http_response_code(500);
    exit;
}
if (file_put_contents("{$dir}/{$page}-{$session}.log", $text, FILE_APPEND | LOCK_EX) === false) {
    http_response_code(500);
    exit;
}
http_response_code(204);
