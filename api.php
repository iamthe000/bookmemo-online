<?php
// bookmemo-online 同期API（古いPHPでも動くよう PHP 5.3 互換の構文で書いてある）
// GET    : 状態取得  -> {state:{version,books,masters,updatedAt}}
// PUT    : 状態保存  {baseVersion,books,masters} -> {version} / 競合時 409 {state}
// POST ?action=setup : 初回のみパスワード設定 {password}
// POST {action:"save",...} : PUTが使えないサーバー向けの代替
// GET  ?action=ping  : 動作確認用（認証なし。PHPバージョンと書き込み可否だけ返す）
//
// データは data/ 以下に置く。stateファイルは .php 拡張子＋exit; 前置きで、
// 直接アクセスされても中身が表示されないようにしてある（.htaccess でも拒否する）。
//
// 注意: 短縮配列構文 []、null合体演算子 ??、型宣言・戻り値型、
// const の式初期化などは古いPHPで Parse error になるため使わない。
// また、PHPの終了タグ（疑問符＋大なり記号）を一行コメント（//）の中に
// 書くと、そこでPHPモードが閉じてしまう。開始タグ・終了タグの文字列が
// 必要な箇所は、文字列連結で組み立ててソースに直接書かないこと。

ini_set('display_errors', '0');
ini_set('display_startup_errors', '0');
error_reporting(E_ALL & ~E_DEPRECATED & ~E_NOTICE);
ob_start();

define('DATA_DIR', dirname(__FILE__) . '/data');
define('CONFIG_FILE', DATA_DIR . '/config.php');
define('STATE_FILE', DATA_DIR . '/state.php');
define('LOCK_FILE', DATA_DIR . '/.lock');
define('BACKUP_DIR', DATA_DIR . '/backups');
define('MAX_BODY_BYTES', 64 * 1024 * 1024);
define('KEEP_BACKUPS', 10);

$GLOBALS['api_responded'] = false;

function api_json_encode($value) {
    if (defined('JSON_UNESCAPED_UNICODE')) {
        return json_encode($value, JSON_UNESCAPED_UNICODE);
    }
    return json_encode($value);
}

function api_send_status($status) {
    if (function_exists('http_response_code')) {
        http_response_code($status);
    } else {
        header('HTTP/1.1 ' . $status);
    }
}

function api_fatal_json($message) {
    if (!empty($GLOBALS['api_responded'])) return;
    $GLOBALS['api_responded'] = true;
    while (ob_get_level() > 0) { ob_end_clean(); }
    if (!headers_sent()) {
        header('Content-Type: application/json; charset=utf-8');
        api_send_status(500);
    }
    // パスワード等の秘匿情報は含めない。サーバー上の絶対パスも伏せる。
    $message = str_replace(dirname(__FILE__), '.', (string)$message);
    echo api_json_encode(array('error' => 'php_error', 'message' => substr($message, 0, 300)));
}

function api_exception_handler($e) {
    api_fatal_json(get_class($e) . ': ' . $e->getMessage());
}
set_exception_handler('api_exception_handler');

function api_shutdown_handler() {
    $err = error_get_last();
    if ($err && in_array($err['type'], array(E_ERROR, E_PARSE, E_CORE_ERROR, E_COMPILE_ERROR), true)) {
        api_fatal_json($err['message']);
    }
}
register_shutdown_function('api_shutdown_handler');

function respond($status, $body) {
    $GLOBALS['api_responded'] = true;
    while (ob_get_level() > 0) {
        ob_end_clean();
    }
    if (!headers_sent()) {
        header('Content-Type: application/json; charset=utf-8');
        header('Cache-Control: no-store');
        header('X-Content-Type-Options: nosniff');
        api_send_status($status);
    }
    echo api_json_encode($body);
    exit;
}

function ensure_data_dir() {
    if (!is_dir(DATA_DIR)) {
        if (!mkdir(DATA_DIR, 0700, true) && !is_dir(DATA_DIR)) {
            respond(500, array('error' => 'data_dir_create_failed'));
        }
    }
    if (!is_dir(BACKUP_DIR)) {
        @mkdir(BACKUP_DIR, 0700, true);
    }
    // Apache向けの直接アクセス拒否（無ければ作る）。
    // Apache 2.2 / 2.4 どちらの書き方でもエラーにならないよう IfModule で囲む。
    $ht = DATA_DIR . '/.htaccess';
    if (!file_exists($ht)) {
        @file_put_contents($ht, "<IfModule mod_authz_core.c>\nRequire all denied\n</IfModule>\n<IfModule !mod_authz_core.c>\nOrder deny,allow\nDeny from all\n</IfModule>\n");
    }
    $idx = DATA_DIR . '/index.html';
    if (!file_exists($idx)) {
        @file_put_contents($idx, '');
    }
}

function read_json_body() {
    $raw = file_get_contents('php://input');
    if ($raw === false || strlen($raw) > MAX_BODY_BYTES) {
        respond(413, array('error' => 'body_too_large'));
    }
    $data = json_decode($raw, true);
    if (!is_array($data)) {
        respond(400, array('error' => 'invalid_json'));
    }
    return $data;
}

function load_config() {
    if (!file_exists(CONFIG_FILE)) return null;
    $config = @include CONFIG_FILE;
    if (is_array($config) && isset($config['password_hash'])) {
        return $config;
    }
    return null;
}

function empty_state() {
    return array('version' => 0, 'books' => array(), 'masters' => new stdClass(), 'updatedAt' => null);
}

function load_state() {
    if (!file_exists(STATE_FILE)) return empty_state();
    $raw = file_get_contents(STATE_FILE);
    if ($raw === false) respond(500, array('error' => 'state_read_failed'));
    // 先頭の1行（PHPの開始タグ＋ exit; ＋終了タグ）を取り除く
    $pos = strpos($raw, "\n");
    $json = ($pos === false) ? '' : substr($raw, $pos + 1);
    $state = json_decode($json, true);
    if (!is_array($state) || !isset($state['version'])) {
        respond(500, array('error' => 'state_corrupt'));
    }
    return $state;
}

function api_random_suffix() {
    if (function_exists('random_bytes')) {
        return bin2hex(random_bytes(6));
    }
    if (function_exists('openssl_random_pseudo_bytes')) {
        $bytes = openssl_random_pseudo_bytes(6);
        if ($bytes !== false) return bin2hex($bytes);
    }
    return uniqid('', true) . mt_rand();
}

function atomic_write($path, $contents) {
    $tmp = $path . '.tmp-' . api_random_suffix();
    if (file_put_contents($tmp, $contents, LOCK_EX) === false) {
        respond(500, array('error' => 'write_failed'));
    }
    if (!rename($tmp, $path)) {
        @unlink($tmp);
        respond(500, array('error' => 'write_failed'));
    }
}

function save_state($state) {
    if (file_exists(STATE_FILE)) {
        $backup = BACKUP_DIR . '/state-' . date('Ymd-His') . '-v' . $state['version'] . '.php';
        @copy(STATE_FILE, $backup);
        $files = glob(BACKUP_DIR . '/state-*.php');
        if (!is_array($files)) $files = array();
        sort($files);
        while (count($files) > KEEP_BACKUPS) {
            @unlink(array_shift($files));
        }
    }
    $json = api_json_encode($state);
    atomic_write(STATE_FILE, '<' . '?php exit; ?' . ">\n" . $json);
}

// パスワードのハッシュ化。password_hash が無い古いPHPでは
// ソルト付き SHA-256（形式: sha256$<salt>$<hash>）で代用する。
function api_password_hash($password) {
    if (function_exists('password_hash')) {
        return password_hash($password, PASSWORD_DEFAULT);
    }
    $salt = api_random_suffix();
    return 'sha256$' . $salt . '$' . hash('sha256', $salt . '|' . $password);
}

function api_password_verify($password, $stored) {
    if (strpos($stored, 'sha256$') === 0) {
        $parts = explode('$', $stored);
        if (count($parts) !== 3) return false;
        $calc = hash('sha256', $parts[1] . '|' . $password);
        if (function_exists('hash_equals')) {
            return hash_equals($parts[2], $calc);
        }
        return $parts[2] === $calc;
    }
    if (function_exists('password_verify')) {
        return password_verify($password, $stored);
    }
    return false;
}

ensure_data_dir();
$method = isset($_SERVER['REQUEST_METHOD']) ? $_SERVER['REQUEST_METHOD'] : 'GET';
$action = isset($_GET['action']) ? $_GET['action'] : '';

// 動作確認用。ブラウザで api.php?action=ping を開いてこのJSONが見えれば
// PHPは動いている（ソースやHTMLが見える場合はPHPが実行されていない）。
if ($action === 'ping') {
    respond(200, array(
        'ok' => true,
        'app' => 'bookmemo-online',
        'php' => PHP_VERSION,
        'data_writable' => is_writable(DATA_DIR),
        'setup_done' => file_exists(CONFIG_FILE),
    ));
}

$config = load_config();

// 初回セットアップ（パスワード未設定のときだけ）
if ($method === 'POST' && $action === 'setup') {
    if ($config !== null) respond(409, array('error' => 'already_setup'));
    $body = read_json_body();
    $password = isset($body['password']) ? $body['password'] : '';
    if (!is_string($password) || strlen($password) < 8) {
        respond(400, array('error' => 'password_too_short'));
    }
    $hash = api_password_hash($password);
    // 生成する config.php も古いPHPで読める array() 構文にする
    atomic_write(CONFIG_FILE, '<' . "?php\nreturn array('password_hash' => " . var_export($hash, true) . ");\n");
    respond(200, array('ok' => true));
}

if ($config === null) {
    respond(401, array('error' => 'unauthorized', 'setup_required' => true));
}

// 認証: Authorization: Bearer <パスワード>（HTTPS必須）
$auth = isset($_SERVER['HTTP_AUTHORIZATION']) ? $_SERVER['HTTP_AUTHORIZATION'] : '';
if ($auth === '' && isset($_SERVER['REDIRECT_HTTP_AUTHORIZATION'])) {
    $auth = $_SERVER['REDIRECT_HTTP_AUTHORIZATION'];
}
if (strpos($auth, 'Bearer ') === 0) {
    $password = substr($auth, 7);
} elseif (isset($_SERVER['HTTP_X_SYNC_PASSWORD'])) {
    $password = $_SERVER['HTTP_X_SYNC_PASSWORD'];
} else {
    $password = '';
}
if ($password === '' || !api_password_verify($password, $config['password_hash'])) {
    respond(401, array('error' => 'unauthorized', 'setup_required' => false));
}

if ($method === 'GET') {
    respond(200, array('state' => load_state()));
}

$isSave = ($method === 'PUT' || $method === 'POST');
if ($isSave) {
    $body = read_json_body();
    $bodyAction = isset($body['action']) ? $body['action'] : '';
    if ($method === 'POST' && $bodyAction !== 'save') {
        respond(400, array('error' => 'unknown_action'));
    }
    if (!isset($body['baseVersion']) || !isset($body['books']) || !is_array($body['books'])
        || !isset($body['masters']) || !is_array($body['masters'])) {
        respond(400, array('error' => 'invalid_state'));
    }
    $lock = fopen(LOCK_FILE, 'c');
    if ($lock === false || !flock($lock, LOCK_EX)) {
        respond(500, array('error' => 'lock_failed'));
    }
    $current = load_state();
    if ((int)$body['baseVersion'] !== (int)$current['version']) {
        flock($lock, LOCK_UN);
        fclose($lock);
        respond(409, array('error' => 'version_conflict', 'state' => $current));
    }
    $state = array(
        'version' => (int)$current['version'] + 1,
        'books' => $body['books'],
        'masters' => $body['masters'],
        'updatedAt' => gmdate('c'),
    );
    save_state($state);
    flock($lock, LOCK_UN);
    fclose($lock);
    respond(200, array('ok' => true, 'version' => $state['version']));
}

respond(405, array('error' => 'method_not_allowed'));
