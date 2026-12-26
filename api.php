<?php
// bookmemo-online 同期API（PHP 7.2 以上で動作。PHP 8 専用構文・関数は使わない）
// GET    : 状態取得  -> {state:{version,books,masters,updatedAt}}
// PUT    : 状態保存  {baseVersion,books,masters} -> {version} / 競合時 409 {state}
// POST ?action=setup : 初回のみパスワード設定 {password}
// POST {action:"save",...} : PUTが使えないサーバー向けの代替
// GET  ?action=ping  : 動作確認用（認証なし。PHPバージョンと書き込み可否だけ返す）
//
// データは data/ 以下に置く。stateファイルは .php 拡張子＋exit; 前置きで、
// 直接アクセスされても中身が表示されないようにしてある（.htaccess でも拒否する）。

// PHPの警告・注意書きがJSONの前に出力されると、クライアントが
// 応答を読めなくなるため、画面へのエラー表示を止め、
// 出力バッファで余分な出力を捨てる。致命的エラーでもJSONを返す。
ini_set('display_errors', '0');
ini_set('display_startup_errors', '0');
error_reporting(E_ALL & ~E_DEPRECATED & ~E_NOTICE);
ob_start();

$GLOBALS['api_responded'] = false;
function api_fatal_json($message) {
    if (!empty($GLOBALS['api_responded'])) return;
    $GLOBALS['api_responded'] = true;
    while (ob_get_level() > 0) { ob_end_clean(); }
    if (!headers_sent()) {
        header('Content-Type: application/json; charset=utf-8');
        http_response_code(500);
    }
    // パスワード等の秘匿情報は含めない。サーバー上の絶対パスも伏せる。
    $message = str_replace(__DIR__, '.', (string)$message);
    echo json_encode(['error' => 'php_error', 'message' => substr($message, 0, 300)], JSON_UNESCAPED_UNICODE);
}
set_exception_handler(function ($e) {
    api_fatal_json(get_class($e) . ': ' . $e->getMessage());
});
register_shutdown_function(function () {
    $err = error_get_last();
    if ($err && in_array($err['type'], [E_ERROR, E_PARSE, E_CORE_ERROR, E_COMPILE_ERROR], true)) {
        api_fatal_json($err['message']);
    }
});

const DATA_DIR = __DIR__ . '/data';
const CONFIG_FILE = DATA_DIR . '/config.php';
const STATE_FILE = DATA_DIR . '/state.php';
const LOCK_FILE = DATA_DIR . '/.lock';
const BACKUP_DIR = DATA_DIR . '/backups';
const MAX_BODY_BYTES = 64 * 1024 * 1024;
const KEEP_BACKUPS = 10;

function respond($status, array $body) {
    $GLOBALS['api_responded'] = true;
    while (ob_get_level() > 0) {
        ob_end_clean();
    }
    if (!headers_sent()) {
        header('Content-Type: application/json; charset=utf-8');
        header('Cache-Control: no-store');
        header('X-Content-Type-Options: nosniff');
        http_response_code($status);
    }
    echo json_encode($body, JSON_UNESCAPED_UNICODE);
    exit;
}

function ensure_data_dir(): void {
    if (!is_dir(DATA_DIR)) {
        if (!mkdir(DATA_DIR, 0700, true) && !is_dir(DATA_DIR)) {
            respond(500, ['error' => 'data_dir_create_failed']);
        }
    }
    if (!is_dir(BACKUP_DIR)) {
        @mkdir(BACKUP_DIR, 0700, true);
    }
    // Apache向けの直接アクセス拒否（無ければ作る）。
    // Apache 2.2 / 2.4 どちらの書き方でもエラーにならないよう IfModule で囲む
    // （対応モジュールが無い環境で素の "Deny from all" 等を書くと 500 になる）。
    $ht = DATA_DIR . '/.htaccess';
    if (!file_exists($ht)) {
        @file_put_contents($ht, "<IfModule mod_authz_core.c>\nRequire all denied\n</IfModule>\n<IfModule !mod_authz_core.c>\nOrder deny,allow\nDeny from all\n</IfModule>\n");
    }
    $idx = DATA_DIR . '/index.html';
    if (!file_exists($idx)) {
        @file_put_contents($idx, '');
    }
}

function read_json_body(): array {
    $raw = file_get_contents('php://input');
    if ($raw === false || strlen($raw) > MAX_BODY_BYTES) {
        respond(413, ['error' => 'body_too_large']);
    }
    $data = json_decode($raw, true);
    if (!is_array($data)) {
        respond(400, ['error' => 'invalid_json']);
    }
    return $data;
}

function load_config(): ?array {
    if (!file_exists(CONFIG_FILE)) return null;
    $config = @include CONFIG_FILE;
    return is_array($config) && isset($config['password_hash']) ? $config : null;
}

function empty_state(): array {
    return ['version' => 0, 'books' => [], 'masters' => new stdClass(), 'updatedAt' => null];
}

function load_state(): array {
    if (!file_exists(STATE_FILE)) return empty_state();
    $raw = file_get_contents(STATE_FILE);
    if ($raw === false) respond(500, ['error' => 'state_read_failed']);
    // 先頭の "<?php exit; ?>\n" を取り除く
    $pos = strpos($raw, "\n");
    $json = $pos === false ? '' : substr($raw, $pos + 1);
    $state = json_decode($json, true);
    if (!is_array($state) || !isset($state['version'])) {
        respond(500, ['error' => 'state_corrupt']);
    }
    return $state;
}

function atomic_write(string $path, string $contents): void {
    $tmp = $path . '.tmp-' . bin2hex(random_bytes(6));
    if (file_put_contents($tmp, $contents, LOCK_EX) === false) {
        respond(500, ['error' => 'write_failed']);
    }
    if (!rename($tmp, $path)) {
        @unlink($tmp);
        respond(500, ['error' => 'write_failed']);
    }
}

function save_state(array $state): void {
    if (file_exists(STATE_FILE)) {
        $backup = BACKUP_DIR . '/state-' . date('Ymd-His') . '-v' . $state['version'] . '.php';
        @copy(STATE_FILE, $backup);
        $files = glob(BACKUP_DIR . '/state-*.php') ?: [];
        sort($files);
        while (count($files) > KEEP_BACKUPS) {
            @unlink(array_shift($files));
        }
    }
    $json = json_encode($state, JSON_UNESCAPED_UNICODE);
    atomic_write(STATE_FILE, "<?php exit; ?>\n" . $json);
}

ensure_data_dir();
$method = isset($_SERVER['REQUEST_METHOD']) ? $_SERVER['REQUEST_METHOD'] : 'GET';
$action = isset($_GET['action']) ? $_GET['action'] : '';

// 動作確認用。ブラウザで api.php?action=ping を開いてこのJSONが見えれば
// PHPは動いている（ソースやHTMLが見える場合はPHPが実行されていない）。
if ($action === 'ping') {
    respond(200, [
        'ok' => true,
        'app' => 'bookmemo-online',
        'php' => PHP_MAJOR_VERSION . '.' . PHP_MINOR_VERSION,
        'data_writable' => is_writable(DATA_DIR),
        'setup_done' => file_exists(CONFIG_FILE),
    ]);
}

$config = load_config();

// 初回セットアップ（パスワード未設定のときだけ）
if ($method === 'POST' && $action === 'setup') {
    if ($config !== null) respond(409, ['error' => 'already_setup']);
    $body = read_json_body();
    $password = $body['password'] ?? '';
    if (!is_string($password) || strlen($password) < 8) {
        respond(400, ['error' => 'password_too_short']);
    }
    $hash = password_hash($password, PASSWORD_DEFAULT);
    atomic_write(CONFIG_FILE, "<?php\nreturn ['password_hash' => " . var_export($hash, true) . "];\n");
    respond(200, ['ok' => true]);
}

if ($config === null) {
    respond(401, ['error' => 'unauthorized', 'setup_required' => true]);
}

// 認証: Authorization: Bearer <パスワード>（HTTPS必須）
$auth = $_SERVER['HTTP_AUTHORIZATION'] ?? '';
if ($auth === '' && isset($_SERVER['REDIRECT_HTTP_AUTHORIZATION'])) {
    $auth = $_SERVER['REDIRECT_HTTP_AUTHORIZATION'];
}
// str_starts_with は PHP 8 専用のため strpos で書く（PHP 7 系対策）
$password = (strpos($auth, 'Bearer ') === 0) ? substr($auth, 7) : (isset($_SERVER['HTTP_X_SYNC_PASSWORD']) ? $_SERVER['HTTP_X_SYNC_PASSWORD'] : '');
if ($password === '' || !password_verify($password, $config['password_hash'])) {
    respond(401, ['error' => 'unauthorized', 'setup_required' => false]);
}

if ($method === 'GET') {
    respond(200, ['state' => load_state()]);
}

$isSave = $method === 'PUT' || $method === 'POST';
if ($isSave) {
    $body = read_json_body();
    if ($method === 'POST' && ($body['action'] ?? '') !== 'save') {
        respond(400, ['error' => 'unknown_action']);
    }
    if (!isset($body['baseVersion']) || !is_array($body['books'] ?? null) || !is_array($body['masters'] ?? null)) {
        respond(400, ['error' => 'invalid_state']);
    }
    $lock = fopen(LOCK_FILE, 'c');
    if ($lock === false || !flock($lock, LOCK_EX)) {
        respond(500, ['error' => 'lock_failed']);
    }
    try {
        $current = load_state();
        if ((int)$body['baseVersion'] !== (int)$current['version']) {
            respond(409, ['error' => 'version_conflict', 'state' => $current]);
        }
        $state = [
            'version' => (int)$current['version'] + 1,
            'books' => $body['books'],
            'masters' => $body['masters'],
            'updatedAt' => gmdate('c'),
        ];
        save_state($state);
        respond(200, ['ok' => true, 'version' => $state['version']]);
    } finally {
        flock($lock, LOCK_UN);
        fclose($lock);
    }
}

respond(405, ['error' => 'method_not_allowed']);
