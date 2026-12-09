from __future__ import annotations
import re
import secrets
import hmac
from functools import wraps
from datetime import timedelta
import shutil
import json
import os
import re
import shlex
import sqlite3
import subprocess
import threading
import time
from datetime import datetime
from pathlib import Path

from flask import Flask, abort, flash, jsonify, redirect, render_template, request, send_from_directory, url_for, session, g
from openpyxl import load_workbook
from werkzeug.security import generate_password_hash, check_password_hash

BASE_DIR = Path(__file__).resolve().parent
PLAYWRIGHT_DIR = BASE_DIR.parent / "playwright"

DB_PATH = BASE_DIR / "portal.db"
WORKBOOK_PATH = (
    BASE_DIR.parent
    / "playwright"
    / "testdata"
    / "SailPoint_Access_Request_Playwright_Tests.xlsx"
)
REPORTS_DIR = BASE_DIR / "reports"
LOGS_DIR = BASE_DIR / "logs"

# Automatically create required directories
LOGS_DIR.mkdir(parents=True, exist_ok=True)
REPORTS_DIR.mkdir(parents=True, exist_ok=True)

app = Flask(__name__)
# Persist a unique secret locally so logins survive restarts. Do not distribute it.
secret_file = BASE_DIR / ".portal_secret"
if not secret_file.exists():
    secret_file.write_text(secrets.token_hex(48), encoding="utf-8")
    try:
        os.chmod(secret_file, 0o600)
    except OSError:
        pass
app.config["SECRET_KEY"] = os.environ.get("PORTAL_SECRET_KEY") or secret_file.read_text(encoding="utf-8").strip()
app.config.update(SESSION_COOKIE_HTTPONLY=True, SESSION_COOKIE_SAMESITE="Lax", PERMANENT_SESSION_LIFETIME=timedelta(hours=8))
app.config["SESSION_COOKIE_SECURE"] = os.environ.get("PORTAL_HTTPS", "0") == "1"
app.config["MAX_CONTENT_LENGTH"] = 15 * 1024 * 1024

_execution_lock = threading.Lock()


def now_iso() -> str:
    return datetime.now().astimezone().isoformat(timespec="seconds")


def get_db() -> sqlite3.Connection:
    conn = sqlite3.connect(DB_PATH, timeout=30)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def init_db() -> None:
    with get_db() as conn, open(BASE_DIR / "schema.sql", encoding="utf-8") as f:
        conn.executescript(f.read())
    with get_db() as conn:
        cols = {r["name"] for r in conn.execute("PRAGMA table_info(executions)")}
        if "requested_by" not in cols:
            conn.execute("ALTER TABLE executions ADD COLUMN requested_by TEXT DEFAULT 'Local user'")
    import_workbook()


# Authentication and request protection
_failed_logins = {}

@app.before_request
def protect_routes():
    g.user = None
    if session.get("user_id"):
        g.user = query_one("SELECT id, username, role, active FROM users WHERE id=?", (session["user_id"],))
        if not g.user or not g.user["active"]:
            session.clear()
            g.user = None
    if request.method == "POST":
        supplied = request.form.get("csrf_token", "") or request.headers.get("X-CSRF-Token", "")
        if not session.get("csrf_token") or not hmac.compare_digest(supplied, session["csrf_token"]):
            abort(400, "Invalid or missing form token. Refresh the page and try again.")
    if request.endpoint in ("static", "login", "setup_admin"):
        return None
    if g.user is None:
        if request.path.startswith("/api/"):
            abort(401)
        return redirect(url_for("login"))
    if request.endpoint in ("users", "create_user", "toggle_user", "reset_user_password", "save_environment", "toggle_environment", "delete_environment") and g.user["role"] != "admin":
        abort(403)

@app.context_processor
def inject_auth():
    if "csrf_token" not in session:
        session["csrf_token"] = secrets.token_urlsafe(32)
    return {"current_user": g.get("user"), "csrf_token": session["csrf_token"]}

@app.route("/login", methods=["GET", "POST"])
def login():
    if g.user:
        return redirect(url_for("dashboard"))
    if request.method == "POST":
        username = request.form.get("username", "").strip().lower()
        password = request.form.get("password", "")
        key = (request.remote_addr or "local", username)
        now = time.monotonic()
        attempts, until = _failed_logins.get(key, (0, 0))
        if until > now:
            flash("Too many attempts. Try again later.", "danger")
        else:
            user = query_one("SELECT * FROM users WHERE username=? AND active=1", (username,))
            if user and check_password_hash(user["password_hash"], password):
                _failed_logins.pop(key, None)
                session.clear()
                session["user_id"] = user["id"]
                session["csrf_token"] = secrets.token_urlsafe(32)
                session.permanent = True
                return redirect(url_for("dashboard"))
            attempts += 1
            _failed_logins[key] = (attempts, now + 300 if attempts >= 5 else 0)
            flash("Invalid username or password.", "danger")
    return render_template("login.html")

@app.post("/logout")
def logout():
    session.clear()
    return redirect(url_for("login"))

@app.route("/users")
def users():
    return render_template("users.html", users=query_all("SELECT id,username,role,active,created_at FROM users ORDER BY username"))

@app.post("/users/create")
def create_user():
    username = request.form.get("username", "").strip().lower()
    password = request.form.get("password", "")
    role = request.form.get("role", "user")
    if not re.fullmatch(r"[a-z0-9_.-]{3,40}", username) or len(password) < 12 or role not in ("admin", "user"):
        flash("Use a 3-40 character username and password of at least 12 characters.", "danger")
    else:
        try:
            with get_db() as conn:
                conn.execute("INSERT INTO users(username,password_hash,role,created_at) VALUES(?,?,?,?)", (username, generate_password_hash(password), role, now_iso()))
            flash("User created.", "success")
        except sqlite3.IntegrityError:
            flash("Username already exists.", "warning")
    return redirect(url_for("users"))

@app.post("/users/<int:user_id>/toggle")
def toggle_user(user_id):
    with get_db() as conn:
        user = conn.execute("SELECT * FROM users WHERE id=?", (user_id,)).fetchone()
        if not user or user["id"] == g.user["id"]:
            abort(400)
        if user["role"] == "admin" and user["active"] and conn.execute("SELECT COUNT(*) FROM users WHERE role='admin' AND active=1").fetchone()[0] <= 1:
            abort(400, "Cannot disable the last administrator")
        conn.execute("UPDATE users SET active=1-active WHERE id=?", (user_id,))
    return redirect(url_for("users"))

@app.post("/users/<int:user_id>/password")
def reset_user_password(user_id):
    password = request.form.get("password", "")
    if len(password) < 12:
        flash("Password must contain at least 12 characters.", "danger")
    else:
        with get_db() as conn:
            conn.execute("UPDATE users SET password_hash=? WHERE id=?", (generate_password_hash(password), user_id))
        flash("Password updated.", "success")
    return redirect(url_for("users"))

@app.cli.command("create-admin")
def create_admin_cli():
    import getpass
    init_db()
    username = input("Admin username: ").strip().lower()
    if not re.fullmatch(r"[a-z0-9_.-]{3,40}", username):
        raise SystemExit("Invalid username")
    password = getpass.getpass("Admin password (12+ characters): ")
    confirm = getpass.getpass("Confirm password: ")
    if len(password) < 12 or password != confirm:
        raise SystemExit("Passwords must match and contain at least 12 characters")
    try:
        with get_db() as conn:
            conn.execute("INSERT INTO users(username,password_hash,role,created_at) VALUES(?,?,'admin',?)", (username,generate_password_hash(password),now_iso()))
    except sqlite3.IntegrityError:
        raise SystemExit("Username already exists")
    print("Admin account created.")

def clean(value) -> str:
    return "" if value is None else str(value).strip()


def import_workbook() -> int:
    if not WORKBOOK_PATH.exists():
        raise FileNotFoundError(
            f"Excel workbook not found: {WORKBOOK_PATH}"
        )

    wb = load_workbook(
        WORKBOOK_PATH,
        read_only=True,
        data_only=True,
    )

    try:
        sheet_name = "Test Cases_P1"

        if sheet_name not in wb.sheetnames:
            raise RuntimeError(
                f'Missing worksheet "{sheet_name}"'
            )

        ws = wb[sheet_name]

        headers = [
            clean(cell.value)
            for cell in next(
                ws.iter_rows(min_row=1, max_row=1)
            )
        ]

        count = 0

        with get_db() as conn:
            for values in ws.iter_rows(
                min_row=2,
                values_only=True,
            ):
                row = dict(zip(headers, values))

                tc_id = clean(row.get("TC ID"))

                if not tc_id:
                    continue

                conn.execute(
                    """
                    INSERT INTO test_cases
                    (
                        tc_id,
                        category,
                        scenario,
                        dataset_ref,
                        priority,
                        test_type,
                        actors,
                        tags,
                        excel_status,
                        imported_at
                    )
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)

                    ON CONFLICT(tc_id) DO UPDATE SET
                        category=excluded.category,
                        scenario=excluded.scenario,
                        dataset_ref=excluded.dataset_ref,
                        priority=excluded.priority,
                        test_type=excluded.test_type,
                        actors=excluded.actors,
                        tags=excluded.tags,
                        excel_status=excluded.excel_status,
                        imported_at=excluded.imported_at
                    """,
                    (
                        tc_id,
                        clean(row.get("Category")),
                        clean(row.get("Scenario")),
                        clean(row.get("Dataset Ref")),
                        clean(row.get("Priority")),
                        clean(row.get("Type")),
                        clean(row.get("Actors (Browser Contexts)")),
                        clean(row.get("Tags")),
                        clean(row.get("Status")),
                        now_iso(),
                    ),
                )

                count += 1

        return count

    finally:
        wb.close()


def query_all(sql: str, params=()):
    with get_db() as conn:
        return conn.execute(sql, params).fetchall()


def query_one(sql: str, params=()):
    with get_db() as conn:
        return conn.execute(sql, params).fetchone()


def execution_summary():
    rows = query_all("SELECT status, COUNT(*) AS count FROM executions GROUP BY status")
    counts = {r["status"]: r["count"] for r in rows}
    return {
        "total": sum(counts.values()),
        "passed": counts.get("Passed", 0),
        "failed": counts.get("Failed", 0),
        "running": counts.get("Running", 0) + counts.get("Queued", 0),
    }


@app.route("/")
def dashboard():
    summary = execution_summary()
    recent = query_all(
        """
        SELECT e.*, env.name AS environment_name
        FROM executions e JOIN environments env ON env.id=e.environment_id
        ORDER BY e.id DESC LIMIT 8
        """
    )
    cases = query_one("SELECT COUNT(*) AS count FROM test_cases WHERE enabled=1")["count"]
    envs = query_one("SELECT COUNT(*) AS count FROM environments WHERE active=1")["count"]
    return render_template("dashboard.html", summary=summary, recent=recent, case_count=cases, env_count=envs)


@app.route("/tests")
def tests():
    # Reload the lates saved test cases from excel
    import_workbook()

    q = request.args.get("q", "").strip()
    category = request.args.get("category", "").strip()
    sql = "SELECT * FROM test_cases WHERE enabled=1"
    params = []
    if q:
        sql += " AND (tc_id LIKE ? OR scenario LIKE ? OR tags LIKE ?)"
        term = f"%{q}%"
        params.extend([term, term, term])
    if category:
        sql += " AND category=?"
        params.append(category)
    sql += " ORDER BY category, tc_id"
    rows = query_all(sql, params)
    categories = query_all("SELECT DISTINCT category FROM test_cases WHERE category<>'' ORDER BY category")
    environments = query_all(
    "SELECT * FROM environments WHERE active=1 AND deleted_at IS NULL ORDER BY name")
    return render_template("tests.html", tests=rows, categories=categories, environments=environments, q=q, category=category)


@app.post("/tests/import")
def import_tests():
    count = import_workbook()
    flash(f"Imported {count} test cases from the Excel workbook.", "success")
    return redirect(url_for("tests"))


@app.post("/execute")
def execute():
    selected = sorted(set(request.form.getlist("test_ids")))
    environment_id = request.form.get("environment_id", type=int)
    if not selected:
        flash("Select at least one test case.", "warning")
        return redirect(url_for("tests"))
    env = query_one("SELECT * FROM environments WHERE id=? AND active=1 AND deleted_at IS NULL", (environment_id,))
    if not env:
        flash("Select a valid active environment.", "danger")
        return redirect(url_for("tests"))
    valid_rows = query_all(
        f"SELECT tc_id FROM test_cases WHERE enabled=1 AND tc_id IN ({','.join('?' for _ in selected)})",
        selected,
    )
    valid = sorted(r["tc_id"] for r in valid_rows)
    if valid != selected:
        abort(400, "One or more selected test IDs are invalid")
    with get_db() as conn:
        cur = conn.execute(
            "INSERT INTO executions (environment_id,status,selected_tests,started_at,requested_by) VALUES (?,?,?,?,?)",
            (environment_id, "Queued", json.dumps(valid), now_iso(), g.user["username"]),
        )
        execution_id = cur.lastrowid
        conn.executemany(
            "INSERT INTO execution_items (execution_id,tc_id,status) VALUES (?,?,?)",
            [(execution_id, tc_id, "Queued") for tc_id in valid],
        )
    threading.Thread(target=run_execution, args=(execution_id,), daemon=True).start()
    return redirect(url_for("execution_detail", execution_id=execution_id))


def run_execution(execution_id: int) -> None:
    with _execution_lock:
        row = query_one(
            """
            SELECT e.*, env.name, env.base_url, env.test_env, env.project_path, env.headed, env.workers
            FROM executions e JOIN environments env ON env.id=e.environment_id WHERE e.id=?
            """,
            (execution_id,),
        )
        if not row:
            return
        project_path = PLAYWRIGHT_DIR.resolve()
        selected = json.loads(row["selected_tests"])
        grep_pattern = (
            r"(?:"
            + "|".join(re.escape(tc_id) for tc_id in selected)
            + r")(?![A-Za-z0-9])"
        )
        report_dir = REPORTS_DIR / str(execution_id)
        report_dir.mkdir(parents=True, exist_ok=True)
        log_path = LOGS_DIR / f"execution-{execution_id}.log"
        command = [
    "npx.cmd",
    "playwright",
    "test",
    "tests",
    "--grep",
    grep_pattern,
    "--workers",
    str(row["workers"]),
]
        if row["headed"]:
            command.append("--headed")
        display_command = " ".join(shlex.quote(x) for x in command)
        # Generate a unique run ID for Reporting Labs
        # Generate a unique run ID for this execution
        run_id = (
            f"portal-{execution_id}-"
            f"{datetime.now().strftime('%Y-%m-%d_%H-%M-%S')}"
        )

        # Reporting Labs output directory
        custom_report_dir = (
            project_path
            / "reports"
            / row["test_env"]
            / run_id
            / "reporting-labs"
        )

        custom_report_path = custom_report_dir / "index.html"

        # Store execution details in SQLite
        with get_db() as conn:
            conn.execute(
                """
                UPDATE executions
                SET status='Running',
                    command=?,
                    log_path=?,
                    report_path=?
                WHERE id=?
                """,
                (
                    display_command,
                    str(log_path),
                    str(custom_report_path.relative_to(project_path)),
                    execution_id,
                ),
            )

            conn.execute(
                """
                UPDATE execution_items
                SET status='Running'
                WHERE execution_id=?
                """,
                (execution_id,),
            )

        started = time.monotonic()

                # Environment variables passed to Playwright
        run_env = os.environ.copy()

        run_env.update(
            {
                "TEST_ENV": row["test_env"],
                "SAILPOINT_URL": row["base_url"],
                "RUN_TIMESTAMP": run_id,
                "PLAYWRIGHT_HTML_OPEN": "never",
                "CI": "1",
            }
        )
        exit_code = 127
        try:
            with open(log_path, "w", encoding="utf-8", errors="replace") as log:
                log.write(f"Execution {execution_id}\nCommand: {display_command}\nProject: {project_path}\n\n")
                log.flush()
                # Use the full path to npx.cmd and pass arguments safely.
                # Execute Node.js directly to avoid Windows CMD quoting issues.
                node_path = shutil.which("node")

                if not node_path:
                    raise FileNotFoundError(
                        "Node.js executable not found. Install Node.js and ensure it is available in PATH."
                    )

                playwright_cli = (
                    project_path
                    / "node_modules"
                    / "playwright"
                    / "cli.js"
                )

                if not playwright_cli.is_file():
                    raise FileNotFoundError(
                        f"Playwright CLI not found: {playwright_cli}"
                    )

                playwright_args = [
                    node_path,
                    str(playwright_cli),
                    "test",
                    "tests",
                    "--grep",
                    grep_pattern,
                    "--workers",
                    str(row["workers"]),
                ]

                if row["headed"]:
                    playwright_args.append("--headed")

                proc = subprocess.Popen(
                    playwright_args,
                    cwd=str(project_path),
                    env=run_env,
                    stdout=log,
                    stderr=subprocess.STDOUT,
                    text=True,
                    shell=False,
                )

                exit_code = proc.wait()
        except Exception as exc:
            with open(log_path, "a", encoding="utf-8") as log:
                log.write(f"\nLauncher error: {exc}\n")
            exit_code = 127
        duration = round(time.monotonic() - started, 2)
        status = "Passed" if exit_code == 0 else "Failed"
        with get_db() as conn:
            conn.execute(
                "UPDATE executions SET status=?, finished_at=?, duration_seconds=?, exit_code=? WHERE id=?",
                (status, now_iso(), duration, exit_code, execution_id),
            )
            conn.execute("UPDATE execution_items SET status=? WHERE execution_id=?", (status, execution_id))


@app.route("/executions")
def executions():
    page = max(1, request.args.get("page", 1, type=int) or 1)
    per_page = request.args.get("per_page", 10, type=int)
    per_page = per_page if per_page in (10, 25, 50, 100) else 10
    q = request.args.get("q", "").strip()
    status = request.args.get("status", "").strip()
    where, params = [], []
    if q:
        where.append("(CAST(e.id AS TEXT) LIKE ? OR env.name LIKE ? OR e.requested_by LIKE ?)")
        params += [f"%{q}%"] * 3
    if status in ("Passed", "Failed", "Queued", "Running"):
        where.append("e.status=?")
        params.append(status)
    clause = (" WHERE " + " AND ".join(where)) if where else ""
    joins = " FROM executions e JOIN environments env ON env.id=e.environment_id "
    total = query_one("SELECT COUNT(*) AS n" + joins + clause, params)["n"]
    pages = max(1, (total + per_page - 1) // per_page)
    page = min(page, pages)
    rows = query_all("SELECT e.*, env.name AS environment_name" + joins + clause + " ORDER BY e.id DESC LIMIT ? OFFSET ?", params + [per_page, (page-1)*per_page])
    return render_template("executions.html", executions=rows, page=page, pages=pages, per_page=per_page, total=total, q=q, status=status)


@app.route("/executions/<int:execution_id>")
def execution_detail(execution_id: int):
    row = query_one(
        """
        SELECT e.*, env.name AS environment_name, env.base_url
        FROM executions e JOIN environments env ON env.id=e.environment_id
        WHERE e.id=?
        """,
        (execution_id,),
    )
    if not row:
        abort(404)
    page = max(1, request.args.get("page", 1, type=int) or 1)
    per_page = 10
    total_items = query_one("SELECT COUNT(*) AS n FROM execution_items WHERE execution_id=?", (execution_id,))["n"]
    pages = max(1, (total_items + per_page - 1) // per_page)
    page = min(page, pages)
    items = query_all("SELECT * FROM execution_items WHERE execution_id=? ORDER BY tc_id LIMIT ? OFFSET ?", (execution_id, per_page, (page-1)*per_page))
    log_text = ""
    if row["log_path"] and Path(row["log_path"]).exists():
        log_text = Path(row["log_path"]).read_text(encoding="utf-8", errors="replace")[-30000:]
    report_available = False

    if row["report_path"]:
        stored_path = Path(row["report_path"])

        if stored_path.is_absolute():
            resolved_path = stored_path.resolve()
        else:
            resolved_path = (PLAYWRIGHT_DIR / stored_path).resolve()

        allowed_reports = (PLAYWRIGHT_DIR / "reports").resolve()

        if resolved_path.is_relative_to(allowed_reports):
            report_available = resolved_path.is_file()
    return render_template("execution_detail.html", execution=row, items=items, log_text=log_text, report_available=report_available, page=page, pages=pages, total_items=total_items)


@app.route("/api/executions/<int:execution_id>/items")
def execution_items_live_api(execution_id: int):
    run = query_one("SELECT status FROM executions WHERE id=?", (execution_id,))
    if run is None:
        abort(404)
    rows = query_all("SELECT tc_id,status FROM execution_items WHERE execution_id=? ORDER BY tc_id", (execution_id,))
    return jsonify({"run_status": run["status"], "items": [{"tc_id": r["tc_id"], "status": r["status"]} for r in rows]})


@app.route("/api/executions/<int:execution_id>/status")
def execution_status(execution_id: int):
    row = query_one("SELECT status, finished_at, duration_seconds, exit_code FROM executions WHERE id=?", (execution_id,))
    if not row:
        abort(404)
    return jsonify(dict(row))

# --------------------------------------------------
# API: Retrieve live execution logs
# --------------------------------------------------

@app.route("/api/executions/<int:execution_id>/logs")
def execution_logs(execution_id: int):

    execution = query_one(
        "SELECT log_path FROM executions WHERE id=?",
        (execution_id,),
    )

    if not execution:
        abort(404)

    log_path = execution["log_path"]

    if not log_path:
        return jsonify({"logs": ""})

    log_file = Path(log_path)

    if not log_file.is_file():
        return jsonify({"logs": ""})

    log_text = log_file.read_text(
        encoding="utf-8",
        errors="replace",
    )

    return jsonify({
        "logs": log_text[-30000:]
    })


@app.route("/reports/<int:execution_id>/<path:filename>")
def report_file(execution_id: int, filename: str):

    execution = query_one(
        "SELECT report_path FROM executions WHERE id=?",
        (execution_id,),
    )

    if not execution or not execution["report_path"]:
        abort(404)

    # Retrieve this execution's Reporting Labs directory
    stored_report_path = Path(execution["report_path"])

    if stored_report_path.is_absolute():
        report_path = stored_report_path.resolve()
    else:
        report_path = (PLAYWRIGHT_DIR / stored_report_path).resolve()

    # Only serve reports inside the configured Playwright project.
    project = query_one(
        """
        SELECT env.project_path
        FROM executions e
        JOIN environments env ON env.id = e.environment_id
        WHERE e.id = ?
        """,
        (execution_id,),
    )

    if not project:
        abort(404)

    allowed_reports = (PLAYWRIGHT_DIR.resolve() / "reports").resolve()

    try:
        report_path.relative_to(allowed_reports)
    except ValueError:
        abort(403)

    directory = report_path.parent

    if not report_path.is_file():
        abort(404)

    return send_from_directory(directory, filename)


@app.route("/environments")
def environments():
    rows = query_all(
        "SELECT * FROM environments WHERE deleted_at IS NULL ORDER BY name"
    )
    return render_template("environments.html", environments=rows)


@app.post("/environments")
def save_environment():
    env_id = request.form.get("id", type=int)
    name = request.form.get("name", "").strip()
    base_url = request.form.get("base_url", "").strip().rstrip("/")
    test_env = request.form.get("test_env", "dev").strip()
    project_path = request.form.get("project_path", "").strip()
    headed = 1 if request.form.get("headed") else 0
    workers = max(1, min(request.form.get("workers", type=int) or 1, 8))
    if not name or not re.match(r"^https?://", base_url) or not project_path:
        flash("Name, valid HTTP(S) base URL, and Playwright project path are required.", "danger")
        return redirect(url_for("environments"))
    ts = now_iso()
    with get_db() as conn:
        if env_id:
            conn.execute(
                "UPDATE environments SET name=?,base_url=?,test_env=?,project_path=?,headed=?,workers=?,updated_at=? WHERE id=?",
                (name, base_url, test_env, project_path, headed, workers, ts, env_id),
            )
        else:
            conn.execute(
                "INSERT INTO environments(name,base_url,test_env,project_path,headed,workers,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)",
                (name, base_url, test_env, project_path, headed, workers, ts, ts),
            )
    flash(f'Environment "{name}" saved.', "success")
    return redirect(url_for("environments"))


@app.post("/environments/<int:environment_id>/toggle")
def toggle_environment(environment_id: int):
    with get_db() as conn:
        conn.execute("UPDATE environments SET active=CASE active WHEN 1 THEN 0 ELSE 1 END, updated_at=? WHERE id=?", (now_iso(), environment_id))
    return redirect(url_for("environments"))

@app.post("/environments/<int:environment_id>/delete")
def delete_environment(environment_id: int):
    with get_db() as conn:
        environment = conn.execute(
        "SELECT name, active FROM environments WHERE id=? AND deleted_at IS NULL", (environment_id,) ).fetchone()

        if not environment:
            flash("Environment not found or already deleted.", "warning")
            return redirect(url_for("environments"))

        # Prevent deletion of active environments
        if environment["active"]:
            flash(
                "Active environments cannot be deleted. Disable the environment first.",
                "warning"
            )
            return redirect(url_for("environments"))

        conn.execute(
            """
            UPDATE environments
            SET deleted_at=?, active=0, updated_at=?
            WHERE id=?
            """,
            (now_iso(), now_iso(), environment_id)
        )
        

        conn.execute(
            """
            UPDATE environments
            SET deleted_at=?, active=0, updated_at=?
            WHERE id=?
            """,
            (now_iso(), now_iso(), environment_id)
        )

    flash(
        f'Environment "{environment["name"]}" deleted. '
        'Existing execution history has been preserved.',
        "success"
    )

    return redirect(url_for("environments"))


@app.template_filter("status_class")
def status_class(value: str) -> str:
    return {
        "Passed": "success",
        "Failed": "danger",
        "Running": "primary",
        "Queued": "warning",
    }.get(value, "secondary")


if __name__ == "__main__":
    init_db()
    app.run(host="127.0.0.1", port=int(os.environ.get("PORT", "5050")), debug=False)
