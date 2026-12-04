<?php
declare(strict_types=1);
$storage = getenv('TR_KANBOARD_STORAGE');
if (!is_string($storage) || !is_dir($storage) || !str_starts_with(basename($storage), 'kanboard-owned-')) {
  throw new RuntimeException('Expected a temporary Kanboard fixture directory');
}
define('DATA_DIR', $storage);
define('DB_FILENAME', DATA_DIR.'/db.sqlite');
define('PLUGIN_INSTALLER', false);
define('MAIL_CONFIGURATION', false);
