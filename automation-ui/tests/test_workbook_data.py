import os
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from openpyxl import Workbook, load_workbook

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import app
from workbook_data import (
    WorkbookError,
    resolve_environment_workbook,
    save_workbook_edits,
)


def create_test_workbook(file_path: Path) -> None:
    workbook = Workbook()
    cases = workbook.active
    cases.title = "Test Cases_P1"
    cases.append(
        [
            "TC ID",
            "Category",
            "Scenario",
            "Dataset Ref",
            "Priority",
            "Type",
            "Actors (Browser Contexts)",
            "Tags",
            "Status",
        ]
    )
    cases.append(
        ["TC-001", "Access", "Test scenario", "DS-1", "High", "UI", "Requester", "@smoke", "Ready"]
    )
    users = workbook.create_sheet("Test Data - Users")
    users.append(["Username", "Enabled"])
    users.append(["alice", True])
    workbook.save(file_path)


class WorkbookDataTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.playwright_dir = Path(self.temp_dir.name) / "playwright"
        self.testdata_dir = self.playwright_dir / "testdata"
        env_dir = self.playwright_dir / "config" / "env"
        self.testdata_dir.mkdir(parents=True)
        env_dir.mkdir(parents=True)
        self.workbook_path = self.testdata_dir / "cases.xlsx"
        create_test_workbook(self.workbook_path)
        (env_dir / "common.properties").write_text(
            "testdata.file=testdata/shared.xlsx\n"
            "testdata.sheet.testcases=Common Cases\n",
            encoding="utf-8",
        )
        (env_dir / "dev.properties").write_text(
            "testdata.file=testdata/cases.xlsx\n"
            "testdata.sheet.testcases=Test Cases_P1\n",
            encoding="utf-8",
        )

    def tearDown(self):
        self.temp_dir.cleanup()

    def test_resolves_environment_override_under_testdata(self):
        file_path, sheet_name = resolve_environment_workbook(
            self.playwright_dir, "DEV", {}
        )

        self.assertEqual(file_path, self.workbook_path.resolve())
        self.assertEqual(sheet_name, "Test Cases_P1")

    def test_process_environment_can_select_another_configured_workbook(self):
        other_workbook = self.testdata_dir / "stage.xlsx"
        create_test_workbook(other_workbook)

        file_path, sheet_name = resolve_environment_workbook(
            self.playwright_dir,
            "dev",
            {
                "TESTDATA_FILE": "testdata/stage.xlsx",
                "TESTDATA_SHEET_TESTCASES": "Test Cases_P1",
            },
        )

        self.assertEqual(file_path, other_workbook.resolve())
        self.assertEqual(sheet_name, "Test Cases_P1")

    def test_rejects_workbooks_outside_testdata(self):
        env_file = self.playwright_dir / "config" / "env" / "dev.properties"
        env_file.write_text("testdata.file=../outside.xlsx\n", encoding="utf-8")

        with self.assertRaises(WorkbookError):
            resolve_environment_workbook(self.playwright_dir, "dev", {})

    def test_overwrite_keeps_backup_and_preserves_original_cell_types(self):
        edits = [
            ["TC ID", "Category", "Scenario", "Dataset Ref", "Priority", "Type", "Actors (Browser Contexts)", "Tags", "Status"],
            ["TC-001", "Access", "Updated", "DS-1", "High", "UI", "Requester", "@smoke", "Ready"],
        ]
        destination, backup = save_workbook_edits(
            self.playwright_dir,
            self.workbook_path,
            "Test Cases_P1",
            edits,
            "overwrite",
        )

        self.assertEqual(destination, self.workbook_path.resolve())
        self.assertIsNotNone(backup)
        self.assertTrue(backup.is_file())
        workbook = load_workbook(destination, data_only=False)
        self.assertEqual(workbook["Test Cases_P1"]["C2"].value, "Updated")
        workbook.close()
        backup_workbook = load_workbook(backup, data_only=False)
        self.assertEqual(backup_workbook["Test Cases_P1"]["C2"].value, "Test scenario")
        backup_workbook.close()

    def test_copy_saves_changes_without_modifying_source(self):
        edits = [
            ["Username", "Enabled"],
            ["alice", "False"],
        ]
        destination, backup = save_workbook_edits(
            self.playwright_dir,
            self.workbook_path,
            "Test Data - Users",
            edits,
            "copy",
        )

        self.assertNotEqual(destination, self.workbook_path.resolve())
        self.assertIsNone(backup)
        source_workbook = load_workbook(self.workbook_path, data_only=False)
        self.assertIs(source_workbook["Test Data - Users"]["B2"].value, True)
        source_workbook.close()
        copy_workbook = load_workbook(destination, data_only=False)
        self.assertIs(copy_workbook["Test Data - Users"]["B2"].value, False)
        copy_workbook.close()

    def test_rejects_adding_rows_or_columns(self):
        with self.assertRaises(WorkbookError):
            save_workbook_edits(
                self.playwright_dir,
                self.workbook_path,
                "Test Data - Users",
                [["Username", "Enabled"], ["alice", "True"], ["new", "False"]],
                "copy",
            )


class WorkbookEditorFlowTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.temp_dir.name)
        self.playwright_dir = self.root / "playwright"
        self.testdata_dir = self.playwright_dir / "testdata"
        env_dir = self.playwright_dir / "config" / "env"
        self.testdata_dir.mkdir(parents=True)
        env_dir.mkdir(parents=True)
        self.source_workbook = self.testdata_dir / "cases.xlsx"
        create_test_workbook(self.source_workbook)
        (env_dir / "common.properties").write_text(
            "testdata.file=testdata/cases.xlsx\n"
            "testdata.sheet.testcases=Test Cases_P1\n",
            encoding="utf-8",
        )
        (env_dir / "dev.properties").write_text("", encoding="utf-8")
        self.database_path = self.root / "portal.db"
        self.original_db_path = app.DB_PATH
        self.original_playwright_dir = app.PLAYWRIGHT_DIR
        self.original_testing = app.app.config["TESTING"]
        self.original_secret_key = app.app.config["SECRET_KEY"]
        app.DB_PATH = self.database_path
        app.PLAYWRIGHT_DIR = self.playwright_dir
        app.app.config.update(TESTING=True, SECRET_KEY="test-secret")
        self.process_env = patch.dict(
            os.environ,
            {"TESTDATA_FILE": "", "TESTDATA_SHEET_TESTCASES": ""},
        )
        self.process_env.start()
        connection = sqlite3.connect(self.database_path)
        try:
            connection.execute(
                "CREATE TABLE executions (id INTEGER PRIMARY KEY AUTOINCREMENT, environment_id INTEGER NOT NULL, status TEXT NOT NULL, selected_tests TEXT NOT NULL, command TEXT, started_at TEXT, finished_at TEXT, duration_seconds REAL, exit_code INTEGER, log_path TEXT, report_path TEXT, requested_by TEXT DEFAULT 'Local user')"
            )
            connection.commit()
        finally:
            connection.close()
        app.init_db()
        with app.get_db() as connection:
            execution_columns = {
                row["name"] for row in connection.execute("PRAGMA table_info(executions)")
            }
        self.assertIn("workbook_path", execution_columns)
        with app.get_db() as conn:
            conn.execute(
                "INSERT INTO environments(name,base_url,test_env,project_path,created_at,updated_at) VALUES(?,?,?,?,?,?)",
                ("Dev", "http://localhost:8080/identityiq", "dev", str(self.playwright_dir), "now", "now"),
            )
            conn.execute(
                "INSERT INTO users(username,password_hash,role,created_at) VALUES(?,?,?,?)",
                ("tester", "unused", "admin", "now"),
            )
            self.user_id = conn.execute(
                "SELECT id FROM users WHERE username='tester'"
            ).fetchone()["id"]
        self.client = app.app.test_client()
        with self.client.session_transaction() as browser_session:
            browser_session["user_id"] = self.user_id
            browser_session["csrf_token"] = "test-csrf"

    def tearDown(self):
        self.process_env.stop()
        app.DB_PATH = self.original_db_path
        app.PLAYWRIGHT_DIR = self.original_playwright_dir
        app.app.config.update(
            TESTING=self.original_testing,
            SECRET_KEY=self.original_secret_key,
        )
        self.temp_dir.cleanup()

    def test_copy_is_used_for_inventory_and_queued_execution(self):
        editor = self.client.get("/test-data?environment_id=1&sheet=Test+Data+-+Users")
        self.assertEqual(editor.status_code, 200)

        response = self.client.post(
            "/test-data/save",
            data={
                "csrf_token": "test-csrf",
                "environment_id": "1",
                "sheet_name": "Test Data - Users",
                "sheet_data": '[["Username","Enabled"],["alice","False"]]',
                "save_mode": "copy",
            },
        )
        self.assertEqual(response.status_code, 302)
        copied_workbook = next(self.testdata_dir.glob("cases.edited-*.xlsx"))
        copied = load_workbook(copied_workbook, data_only=False)
        self.assertIs(copied["Test Data - Users"]["B2"].value, False)
        copied.close()

        inventory = self.client.get("/tests?environment_id=1")
        self.assertEqual(inventory.status_code, 200)
        self.assertIn(b"TC-001", inventory.data)
        with self.client.session_transaction() as browser_session:
            self.assertEqual(
                browser_session["workbook_overrides"]["1"],
                str(copied_workbook.relative_to(self.testdata_dir)),
            )

        class NoStartThread:
            def __init__(self, *args, **kwargs):
                pass

            def start(self):
                return None

        with patch.object(app.threading, "Thread", NoStartThread):
            run_response = self.client.post(
                "/execute",
                data={
                    "csrf_token": "test-csrf",
                    "environment_id": "1",
                    "test_ids": "TC-001",
                },
            )
        self.assertEqual(run_response.status_code, 302)
        with app.get_db() as conn:
            execution = conn.execute(
                "SELECT workbook_path FROM executions"
            ).fetchone()
        self.assertEqual(
            Path(execution["workbook_path"]),
            copied_workbook.relative_to(self.playwright_dir),
        )

        overwrite_response = self.client.post(
            "/test-data/save",
            data={
                "csrf_token": "test-csrf",
                "environment_id": "1",
                "sheet_name": "Test Data - Users",
                "sheet_data": '[["Username","Enabled"],["bob","True"]]',
                "save_mode": "overwrite",
            },
        )
        self.assertEqual(overwrite_response.status_code, 302)
        configured = load_workbook(self.source_workbook, data_only=False)
        self.assertEqual(configured["Test Data - Users"]["A2"].value, "bob")
        configured.close()
        with self.client.session_transaction() as browser_session:
            self.assertNotIn("1", browser_session.get("workbook_overrides", {}))
        self.assertEqual(len(list(self.testdata_dir.glob("cases.backup-*.xlsx"))), 1)


if __name__ == "__main__":
    unittest.main()
