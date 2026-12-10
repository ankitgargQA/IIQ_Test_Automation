CREATE TABLE IF NOT EXISTS environments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE,
  base_url TEXT NOT NULL,
  test_env TEXT NOT NULL DEFAULT 'dev',
  project_path TEXT NOT NULL,
  headed INTEGER NOT NULL DEFAULT 1,
  workers INTEGER NOT NULL DEFAULT 1,
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);

CREATE TABLE IF NOT EXISTS test_cases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tc_id TEXT NOT NULL UNIQUE,
  category TEXT,
  scenario TEXT,
  dataset_ref TEXT,
  priority TEXT,
  test_type TEXT,
  actors TEXT,
  tags TEXT,
  excel_status TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  imported_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS environment_test_cases (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  environment_id INTEGER NOT NULL,
  tc_id TEXT NOT NULL,
  category TEXT,
  scenario TEXT,
  dataset_ref TEXT,
  priority TEXT,
  test_type TEXT,
  actors TEXT,
  tags TEXT,
  excel_status TEXT,
  enabled INTEGER NOT NULL DEFAULT 1,
  imported_at TEXT NOT NULL,
  UNIQUE(environment_id, tc_id),
  FOREIGN KEY(environment_id) REFERENCES environments(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS executions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  environment_id INTEGER NOT NULL,
  status TEXT NOT NULL,
  selected_tests TEXT NOT NULL,
  command TEXT,
  started_at TEXT,
  finished_at TEXT,
  duration_seconds REAL,
  exit_code INTEGER,
  log_path TEXT,
  report_path TEXT,
  workbook_path TEXT,
  requested_by TEXT DEFAULT 'Local user',
  FOREIGN KEY(environment_id) REFERENCES environments(id)
);

CREATE TABLE IF NOT EXISTS execution_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  execution_id INTEGER NOT NULL,
  tc_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'Queued',
  FOREIGN KEY(execution_id) REFERENCES executions(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS users (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 username TEXT NOT NULL UNIQUE,
 password_hash TEXT NOT NULL,
 role TEXT NOT NULL CHECK(role IN ('admin','user')),
 active INTEGER NOT NULL DEFAULT 1,
 created_at TEXT NOT NULL
);
