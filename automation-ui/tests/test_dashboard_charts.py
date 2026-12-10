import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import app


class DashboardChartsTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.original_db_path = app.DB_PATH
        self.original_testing = app.app.config["TESTING"]
        self.original_secret_key = app.app.config["SECRET_KEY"]
        app.DB_PATH = Path(self.temp_dir.name) / "portal.db"
        app.app.config.update(TESTING=True, SECRET_KEY="dashboard-test-secret")
        app.init_db()
        with app.get_db() as connection:
            for name in ("Dev", "Stage"):
                connection.execute(
                    """
                    INSERT INTO environments
                        (name,base_url,test_env,project_path,created_at,updated_at)
                    VALUES(?,?,?,?,?,?)
                    """,
                    (
                        name,
                        "http://localhost/identityiq",
                        name.lower(),
                        r"C:\playwright",
                        "now",
                        "now",
                    ),
                )
            connection.execute(
                "INSERT INTO users(username,password_hash,role,created_at) VALUES(?,?,?,?)",
                ("dashboard-user", "unused", "admin", "now"),
            )
            self.user_id = connection.execute(
                "SELECT id FROM users WHERE username='dashboard-user'"
            ).fetchone()["id"]
        self.client = app.app.test_client()
        with self.client.session_transaction() as browser_session:
            browser_session["user_id"] = self.user_id
            browser_session["csrf_token"] = "dashboard-csrf"

    def tearDown(self):
        app.DB_PATH = self.original_db_path
        app.app.config.update(
            TESTING=self.original_testing,
            SECRET_KEY=self.original_secret_key,
        )
        self.temp_dir.cleanup()

    def add_case(self, environment_id: int, test_id: str, category: str):
        with app.get_db() as connection:
            connection.execute(
                """
                INSERT INTO environment_test_cases
                    (environment_id,tc_id,category,imported_at)
                VALUES(?,?,?,?)
                """,
                (environment_id, test_id, category, "now"),
            )

    def add_execution(self, environment_id: int, status: str, selected: list[str]):
        with app.get_db() as connection:
            cursor = connection.execute(
                """
                INSERT INTO executions
                    (environment_id,status,selected_tests,started_at)
                VALUES(?,?,?,?)
                """,
                (environment_id, status, json.dumps(selected), "now"),
            )
            return cursor.lastrowid

    def test_latest_run_and_both_planned_case_views_are_aggregated(self):
        self.add_case(1, "TC-A", "Access")
        self.add_case(1, "TC-B", "Approval")
        self.add_case(1, "TC-E", "Access")
        self.add_case(2, "TC-C", "Access")
        self.add_case(2, "TC-D", "API")
        self.add_case(2, "TC-F", "API")
        older_id = self.add_execution(1, "Passed", ["TC-A"])
        latest_id = self.add_execution(
            2, "Failed", ["TC-C", "TC-D", "TC-MISSING"]
        )

        data = app.dashboard_chart_data()

        self.assertNotEqual(older_id, latest_id)
        latest = data["latest_execution"]
        self.assertEqual(latest["id"], latest_id)
        self.assertEqual(latest["status"], "Failed")
        self.assertEqual(latest["selected_count"], 3)
        self.assertEqual(latest["available_count"], 3)
        self.assertEqual(
            {item["label"]: item["count"] for item in latest["selected_by_category"]},
            {"Access": 1, "API": 1, "Uncategorized": 1},
        )
        self.assertEqual(
            {item["label"]: item["count"] for item in data["inventory_by_category"]},
            {"Access": 3, "API": 2, "Approval": 1},
        )

        response = self.client.get("/")
        self.assertEqual(response.status_code, 200)
        self.assertIn(b"Planned test inventory", response.data)
        self.assertIn(b"Latest run", response.data)
        self.assertIn(b"Uncategorized", response.data)

    def test_dashboard_shows_empty_states_without_run_or_inventory(self):
        data = app.dashboard_chart_data()
        self.assertIsNone(data["latest_execution"])
        self.assertEqual(data["inventory_by_category"], [])

        response = self.client.get("/")
        self.assertEqual(response.status_code, 200)
        self.assertIn(b"No executions recorded yet.", response.data)
        self.assertIn(b"No executable test inventory is available.", response.data)
        self.assertIn(b"Run an execution to see its planned cases here.", response.data)


if __name__ == "__main__":
    unittest.main()
