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
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from zipfile import BadZipFile

from flask import Flask, abort, flash, jsonify, redirect, render_template, request, send_from_directory, url_for, session, g
from openpyxl import load_workbook
from openpyxl.utils.exceptions import InvalidFileException
from werkzeug.security import generate_password_hash, check_password_hash
from workbook_data import (
    WorkbookError,
    read_workbook_sheet,
    resolve_environment_workbook,
    save_workbook_edits,
    validate_workbook_path,
    workbook_sheet_names,
)

BASE_DIR = Path(__file__).resolve().parent
PLAYWRIGHT_DIR = BASE_DIR.parent / "playwright"

DB_PATH = BASE_DIR / "portal.db"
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


@contextmanager
def get_db():
    conn = sqlite3.connect(DB_PATH, timeout=30)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys = ON")
    try:
        with conn:
            yield conn
    finally:
        conn.close()


def init_db() -> None:
    with get_db() as conn, open(BASE_DIR / "schema.sql", encoding="utf-8") as f:
        conn.executescript(f.read())
    with get_db() as conn:
        cols = {r["name"] for r in conn.execute("PRAGMA table_info(executions)")}
        if "requested_by" not in cols:
            conn.execute("ALTER TABLE executions ADD COLUMN requested_by TEXT DEFAULT 'Local user'")
        if "workbook_path" not in cols:
            conn.execute("ALTER TABLE executions ADD COLUMN workbook_path TEXT")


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


def import_workbook(environment_id: int, workbook_path: Path, sheet_name: str) -> int:
    if not workbook_path.is_file():
        raise WorkbookError(f"Excel workbook not found: {workbook_path}")

    try:
        wb = load_workbook(workbook_path, read_only=True, data_only=True)
    except (BadZipFile, InvalidFileException, OSError) as exc:
        raise WorkbookError(
            f"Unable to read Excel workbook {workbook_path}: {exc}"
        ) from exc

    try:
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
        imported_ids = []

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
                    INSERT INTO environment_test_cases
                    (
                        environment_id,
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
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    ON CONFLICT(environment_id, tc_id) DO UPDATE SET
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
                        environment_id,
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

                imported_ids.append(tc_id)
                count += 1
            if imported_ids:
                placeholders = ",".join("?" for _ in imported_ids)
                conn.execute(
                    f"DELETE FROM environment_test_cases WHERE environment_id=? AND tc_id NOT IN ({placeholders})",
                    [environment_id, *imported_ids],
                )
            else:
                conn.execute(
                    "DELETE FROM environment_test_cases WHERE environment_id=?",
                    (environment_id,),
                )

        return count

    finally:
        wb.close()


def query_all(sql: str, params=()):
    with get_db() as conn:
        return conn.execute(sql, params).fetchall()


def query_one(sql: str, params=()):
    with get_db() as conn:
        return conn.execute(sql, params).fetchone()


def active_environments():
    return query_all(
        "SELECT * FROM environments WHERE active=1 AND deleted_at IS NULL ORDER BY name"
    )


def selected_environment(environment_id: int | None):
    environments = active_environments()
    if environment_id is None:
        return environments[0] if environments else None
    return next((env for env in environments if env["id"] == environment_id), None)


def configured_environment_workbook(environment):
    return resolve_environment_workbook(
        PLAYWRIGHT_DIR, environment["test_env"]
    )


def environment_workbook(environment):
    workbook_path, sheet_name = configured_environment_workbook(environment)
    overrides = session.get("workbook_overrides", {})
    override = overrides.get(str(environment["id"]))
    if override:
        workbook_path = validate_workbook_path(
            PLAYWRIGHT_DIR, PLAYWRIGHT_DIR / "testdata" / override
        )
        if not workbook_path.is_file():
            raise WorkbookError(f"Saved workbook copy not found: {workbook_path}")
    return workbook_path, sheet_name


def execution_summary():
    rows = query_all("SELECT status, COUNT(*) AS count FROM executions GROUP BY status")
    counts = {r["status"]: r["count"] for r in rows}
    return {
        "total": sum(counts.values()),
        "passed": counts.get("Passed", 0),
        "failed": counts.get("Failed", 0),
        "running": counts.get("Running", 0) + counts.get("Queued", 0),
    }


def _dashboard_chart_rows(counts: dict[str, int]) -> list[dict[str, int | str]]:
    maximum = max(counts.values(), default=0)
    return [
        {
            "label": label,
            "count": count,
            "percent": max(6, round(count * 100 / maximum)) if maximum else 0,
        }
        for label, count in sorted(counts.items(), key=lambda item: item[0].casefold())
    ]


def dashboard_chart_data():
    inventory_rows = query_all(
        """
        SELECT COALESCE(NULLIF(TRIM(tc.category), ''), 'Uncategorized') AS category,
               COUNT(DISTINCT tc.tc_id) AS case_count
        FROM environment_test_cases tc
        JOIN environments env ON env.id=tc.environment_id
        WHERE tc.enabled=1 AND env.active=1 AND env.deleted_at IS NULL
        GROUP BY category
        ORDER BY category COLLATE NOCASE
        """
    )
    inventory_counts = {
        row["category"]: row["case_count"] for row in inventory_rows
    }

    latest_row = query_one(
        """
        SELECT e.id, e.status, e.selected_tests, e.started_at,
               env.id AS environment_id, env.name AS environment_name
        FROM executions e
        JOIN environments env ON env.id=e.environment_id
        ORDER BY e.id DESC
        LIMIT 1
        """
    )
    latest_execution = None
    if latest_row:
        try:
            selected_tests = json.loads(latest_row["selected_tests"])
        except (json.JSONDecodeError, TypeError) as exc:
            raise RuntimeError(
                f"Execution #{latest_row['id']} has invalid selected test data."
            ) from exc
        if not isinstance(selected_tests, list) or any(
            not isinstance(test_id, str) for test_id in selected_tests
        ):
            raise RuntimeError(
                f"Execution #{latest_row['id']} has invalid selected test data."
            )
        selected_tests = sorted(set(selected_tests))
        selected_counts: dict[str, int] = {}
        matched_ids = set()
        if selected_tests:
            placeholders = ",".join("?" for _ in selected_tests)
            selected_rows = query_all(
                f"""
                SELECT tc_id, COALESCE(NULLIF(TRIM(category), ''), 'Uncategorized') AS category
                FROM environment_test_cases
                WHERE environment_id=? AND tc_id IN ({placeholders})
                """,
                [latest_row["environment_id"], *selected_tests],
            )
            for row in selected_rows:
                matched_ids.add(row["tc_id"])
                selected_counts[row["category"]] = (
                    selected_counts.get(row["category"], 0) + 1
                )
        missing_count = len(set(selected_tests) - matched_ids)
        if missing_count:
            selected_counts["Uncategorized"] = (
                selected_counts.get("Uncategorized", 0) + missing_count
            )

        available_count = query_one(
            """
            SELECT COUNT(*) AS case_count
            FROM environment_test_cases
            WHERE environment_id=? AND enabled=1
            """,
            (latest_row["environment_id"],),
        )["case_count"]
        latest_execution = {
            "id": latest_row["id"],
            "status": latest_row["status"],
            "status_class": {
                "Passed": "passed",
                "Failed": "failed",
                "Running": "running",
                "Queued": "queued",
            }.get(latest_row["status"], "unknown"),
            "started_at": latest_row["started_at"],
            "environment_name": latest_row["environment_name"],
            "selected_count": len(selected_tests),
            "available_count": available_count,
            "planned_percent": (
                min(100, round(len(selected_tests) * 100 / available_count))
                if available_count
                else 0
            ),
            "selected_by_category": _dashboard_chart_rows(selected_counts),
        }

    return {
        "latest_execution": latest_execution,
        "inventory_by_category": _dashboard_chart_rows(inventory_counts),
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
    cases = query_one(
        """
        SELECT COUNT(DISTINCT tc.tc_id) AS count
        FROM environment_test_cases tc
        JOIN environments env ON env.id=tc.environment_id
        WHERE tc.enabled=1 AND env.active=1 AND env.deleted_at IS NULL
        """
    )["count"]
    envs = query_one(
        "SELECT COUNT(*) AS count FROM environments WHERE active=1 AND deleted_at IS NULL"
    )["count"]
    chart_data = dashboard_chart_data()
    return render_template(
        "dashboard.html",
        summary=summary,
        recent=recent,
        case_count=cases,
        env_count=envs,
        chart_data=chart_data,
    )


@app.route("/tests")
def tests():
    environments = active_environments()
    environment_id = request.args.get("environment_id", type=int)
    environment = selected_environment(environment_id)
    workbook_name = None
    inventory_loaded = False
    if environment_id is not None and environment is None:
        flash("Select a valid active environment.", "danger")
    if environment:
        try:
            workbook_path, sheet_name = environment_workbook(environment)
            import_workbook(environment["id"], workbook_path, sheet_name)
            workbook_name = workbook_path.name
            inventory_loaded = True
        except (WorkbookError, OSError, RuntimeError) as exc:
            flash(f"Unable to load test data: {exc}", "danger")
    q = request.args.get("q", "").strip()
    category = request.args.get("category", "").strip()
    sql = "SELECT * FROM environment_test_cases WHERE enabled=1"
    params = []
    if environment and inventory_loaded:
        sql += " AND environment_id=?"
        params.append(environment["id"])
    else:
        sql += " AND 1=0"
    if q:
        sql += " AND (tc_id LIKE ? OR scenario LIKE ? OR tags LIKE ?)"
        term = f"%{q}%"
        params.extend([term, term, term])
    if category:
        sql += " AND category=?"
        params.append(category)
    sql += " ORDER BY category, tc_id"
    rows = query_all(sql, params)
    categories = query_all(
        "SELECT DISTINCT category FROM environment_test_cases WHERE environment_id=? AND category<>'' ORDER BY category",
        (environment["id"],),
    ) if environment and inventory_loaded else []
    return render_template(
        "tests.html",
        tests=rows,
        categories=categories,
        environments=environments,
        environment=environment,
        workbook_name=workbook_name,
        sheet_name=sheet_name if inventory_loaded else None,
        q=q,
        category=category,
    )


@app.get("/test-data")
def edit_test_data():
    environment_id = request.args.get("environment_id", type=int)
    environment = selected_environment(environment_id)
    if not environment:
        flash("Configure and select an active environment first.", "warning")
        return redirect(url_for("tests"))
    try:
        workbook_path, default_sheet = configured_environment_workbook(environment)
        sheet_names = workbook_sheet_names(workbook_path)
        sheet_name = request.args.get("sheet", default_sheet)
        if sheet_name not in sheet_names:
            flash(f'Worksheet "{sheet_name}" does not exist in this workbook.', "danger")
            sheet_name = default_sheet if default_sheet in sheet_names else sheet_names[0]
        rows = read_workbook_sheet(workbook_path, sheet_name)
    except (WorkbookError, OSError, RuntimeError) as exc:
        flash(f"Unable to open test data: {exc}", "danger")
        return redirect(url_for("tests", environment_id=environment["id"]))
    return render_template(
        "test_data.html",
        environment=environment,
        environments=active_environments(),
        workbook_name=workbook_path.name,
        sheet_names=sheet_names,
        sheet_name=sheet_name,
        rows=rows,
    )


@app.post("/test-data/save")
def save_test_data():
    environment_id = request.form.get("environment_id", type=int)
    environment = selected_environment(environment_id)
    if not environment:
        flash("Select a valid active environment.", "danger")
        return redirect(url_for("tests"))

    sheet_name = request.form.get("sheet_name", "")
    save_mode = request.form.get("save_mode", "")
    try:
        workbook_path, _ = configured_environment_workbook(environment)
        raw_data = request.form.get("sheet_data", "")
        edits = json.loads(raw_data)
        if not isinstance(edits, list) or any(
            not isinstance(row, list)
            or any(not isinstance(value, str) for value in row)
            for row in edits
        ):
            raise WorkbookError("Worksheet edits have an invalid format.")
        destination, backup = save_workbook_edits(
            PLAYWRIGHT_DIR, workbook_path, sheet_name, edits, save_mode
        )
        overrides = dict(session.get("workbook_overrides", {}))
        if save_mode == "copy":
            relative_path = destination.relative_to(
                (PLAYWRIGHT_DIR / "testdata").resolve()
            )
            overrides[str(environment["id"])] = str(relative_path)
            session["workbook_overrides"] = overrides
            flash(
                f"Saved {destination.name}. This copy is now selected for the test list and next run.",
                "success",
            )
        else:
            overrides.pop(str(environment["id"]), None)
            session["workbook_overrides"] = overrides
            flash(
                f"Saved {destination.name}."
                + (f" Backup: {backup.name}." if backup else ""),
                "success",
            )
    except (WorkbookError, OSError, RuntimeError, json.JSONDecodeError) as exc:
        flash(f"Unable to save test data: {exc}", "danger")
        return redirect(
            url_for("edit_test_data", environment_id=environment["id"], sheet=sheet_name)
        )
    return redirect(url_for("tests", environment_id=environment["id"]))


@app.post("/tests/import")
def import_tests():
    environment_id = request.form.get("environment_id", type=int)
    environment = selected_environment(environment_id)
    if not environment:
        flash("Select a valid active environment.", "danger")
        return redirect(url_for("tests"))
    try:
        workbook_path, sheet_name = environment_workbook(environment)
        count = import_workbook(environment["id"], workbook_path, sheet_name)
        flash(f"Imported {count} test cases from {workbook_path.name}.", "success")
    except (WorkbookError, OSError, RuntimeError) as exc:
        flash(f"Unable to refresh test data: {exc}", "danger")
    return redirect(url_for("tests", environment_id=environment["id"]))


@app.post("/execute")
def execute():
    selected = sorted(set(request.form.getlist("test_ids")))
    environment_id = request.form.get("environment_id", type=int)
    if not selected:
        flash("Select at least one test case.", "warning")
        return redirect(url_for("tests", environment_id=environment_id))
    env = selected_environment(environment_id)
    if not env:
        flash("Select a valid active environment.", "danger")
        return redirect(url_for("tests"))
    environment_id = env["id"]
    try:
        workbook_path, _ = environment_workbook(env)
    except (WorkbookError, OSError) as exc:
        flash(f"Unable to use test data: {exc}", "danger")
        return redirect(url_for("tests", environment_id=env["id"]))
    valid_rows = query_all(
        f"SELECT tc_id FROM environment_test_cases WHERE enabled=1 AND environment_id=? AND tc_id IN ({','.join('?' for _ in selected)})",
        [environment_id, *selected],
    )
    valid = sorted(r["tc_id"] for r in valid_rows)
    if valid != selected:
        abort(400, "One or more selected test IDs are invalid")
    with get_db() as conn:
        cur = conn.execute(
            "INSERT INTO executions (environment_id,status,selected_tests,started_at,requested_by,workbook_path) VALUES (?,?,?,?,?,?)",
            (
                environment_id,
                "Queued",
                json.dumps(valid),
                now_iso(),
                g.user["username"],
                str(workbook_path.relative_to(PLAYWRIGHT_DIR.resolve())),
            ),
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
                if row["workbook_path"]:
                    test_data_file = validate_workbook_path(
                        project_path, project_path / row["workbook_path"]
                    )
                    if not test_data_file.is_file():
                        raise WorkbookError(
                            f"Selected workbook no longer exists: {test_data_file}"
                        )
                else:
                    test_data_file, _ = resolve_environment_workbook(
                        project_path, row["test_env"]
                    )
                run_env["TESTDATA_FILE"] = str(test_data_file)
                log.write(f"Test data: {test_data_file}\n\n")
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
