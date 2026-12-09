# SailPoint Automation Control Center

A local Flask + Bootstrap + SQLite UI for selecting and executing the existing Excel-driven Playwright test suite.

## What it provides

- Imports test cases from `data/SailPoint_Access_Request_Playwright_Tests.xlsx`
- Professional purple administration UI
- Test selection by ID, scenario, category, dataset, actors and tags
- Environment configuration for local/dev/stage SailPoint URLs
- Background execution of existing Playwright tests
- SQLite execution history and logs
- Existing Playwright HTML report output linked from each execution
- No credentials stored in SQLite

## Prerequisites

- Python 3.11+
- Node.js and npm
- Existing Playwright framework with dependencies installed
- The framework must still contain its normal environment properties/secret configuration

## Setup on Windows

```bat
cd sailpoint_test_portal
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
python app.py
```

Open `http://127.0.0.1:5050`.

## First-use configuration

1. Open **Environments**.
2. Add a target such as:
   - Name: `Local IdentityIQ`
   - SailPoint root: `http://localhost:8080/identityiq`
   - TEST_ENV: `local`
   - Playwright project path: `C:\Sailpoint_GenericFram`
   - Workers: `1`
3. Keep passwords in the existing Playwright `.properties`, local properties, or environment variables. Do not enter passwords into this portal.
4. Open **Test execution**, select cases, choose the environment and click **Execute**.

## Excel behavior

The supplied workbook remains the test-data source. **Refresh Excel** re-imports the `Test Cases_P1` inventory into SQLite. Dataset/user/application data continue to be consumed by your existing Playwright repository code at execution time.

## How execution works

The portal launches the existing suite using a command similar to:

```text
npx playwright test tests --grep "AR-016|AR-007" --workers 1 --reporter html --headed
```

The environment is supplied through `TEST_ENV` and `SAILPOINT_URL`. Selected test IDs are read only from the imported workbook, preventing arbitrary command input.

## Reporting

Each run stores:

- status and timestamps in SQLite
- launcher console output in `logs/`
- Playwright HTML report in `reports/<execution-id>/`

If your current `playwright.config.ts` forces a different reporter or output directory, update it to honor `PLAYWRIGHT_HTML_OUTPUT_DIR`, or keep the portal's execution command as the reporter override.

## Production hardening before wider deployment

This MVP is intended for a trusted local/team workstation. Before hosting centrally, add:

- organization SSO and role-based authorization
- CSRF protection
- HTTPS with a reverse proxy such as IIS or NGINX
- a proper job queue such as Celery/RQ
- encrypted secrets from Azure Key Vault rather than local properties
- execution cancellation and concurrency policy
- database backup/retention controls
- test-result parsing for per-test status instead of execution-level status only

## Important exclusions

Do not package or share:

- `.auth/`
- passwords or local secret property files
- `node_modules/`
- `test-results/`
