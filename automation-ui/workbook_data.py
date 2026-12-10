from __future__ import annotations

import os
import re
import shutil
import tempfile
from datetime import date, datetime, time, timedelta
from pathlib import Path
from secrets import token_hex
from time import strftime
from zipfile import BadZipFile

from openpyxl import load_workbook
from openpyxl.utils.exceptions import InvalidFileException


class WorkbookError(ValueError):
    pass


def _read_properties(file_path: Path, required: bool = True) -> dict[str, str]:
    if not file_path.is_file():
        if required:
            raise WorkbookError(f"Environment properties not found: {file_path}")
        return {}

    properties: dict[str, str] = {}
    for raw_line in file_path.read_text(encoding="utf-8-sig").splitlines():
        line = raw_line.strip()
        if not line or line.startswith(("#", "!")) or "=" not in line:
            continue
        key, value = line.split("=", 1)
        properties[key.strip()] = value.strip()
    return properties


def _environment_properties(
    playwright_dir: Path, test_env: str, environ: dict[str, str]
) -> dict[str, str]:
    if not re.fullmatch(r"[a-z0-9_-]+", test_env):
        raise WorkbookError(f"Invalid TEST_ENV value: {test_env!r}")

    env_dir = playwright_dir / "config" / "env"
    properties = _read_properties(env_dir / "common.properties", required=False)
    properties.update(_read_properties(env_dir / f"{test_env}.properties"))
    properties.update(
        _read_properties(env_dir / f"{test_env}.local.properties", required=False)
    )
    credentials_file = environ.get("CREDENTIALS_FILE")
    if credentials_file:
        credentials_path = Path(credentials_file)
        if not credentials_path.is_absolute():
            credentials_path = playwright_dir / credentials_path
        properties.update(_read_properties(credentials_path, required=False))
    return properties


def _expand(value: str, properties: dict[str, str], environ: dict[str, str]) -> str:
    return re.sub(
        r"\$\{([^}]+)\}",
        lambda match: environ.get(match.group(1), properties.get(match.group(1), "")),
        value,
    )


def _testdata_root(playwright_dir: Path) -> Path:
    return (playwright_dir / "testdata").resolve()


def validate_workbook_path(playwright_dir: Path, workbook_path: Path) -> Path:
    allowed_root = _testdata_root(playwright_dir)
    resolved = workbook_path.resolve()
    try:
        resolved.relative_to(allowed_root)
    except ValueError as exc:
        raise WorkbookError(
            f"Workbook must be inside the Playwright testdata directory: {allowed_root}"
        ) from exc
    if resolved.suffix.lower() != ".xlsx":
        raise WorkbookError("Only .xlsx workbooks are supported.")
    return resolved


def resolve_environment_workbook(
    playwright_dir: Path, test_env: str, environ: dict[str, str] | None = None
) -> tuple[Path, str]:
    process_env = os.environ if environ is None else environ
    test_env = test_env.strip().lower()
    properties = _environment_properties(playwright_dir, test_env, process_env)
    value = process_env.get("TESTDATA_FILE") or properties.get("testdata.file", "")
    value = _expand(value, properties, process_env).strip()
    if not value:
        raise WorkbookError(f"testdata.file is not configured for TEST_ENV={test_env}.")

    configured_path = Path(value)
    if not configured_path.is_absolute():
        configured_path = playwright_dir / configured_path
    workbook_path = validate_workbook_path(playwright_dir, configured_path)
    if not workbook_path.is_file():
        raise WorkbookError(f"Excel workbook not found: {workbook_path}")

    sheet_name = (
        process_env.get("TESTDATA_SHEET_TESTCASES")
        or properties.get("testdata.sheet.testcases")
        or "Test Cases"
    )
    sheet_name = _expand(sheet_name, properties, process_env).strip()
    if not sheet_name:
        raise WorkbookError(f"Test-case worksheet is not configured for TEST_ENV={test_env}.")
    return workbook_path, sheet_name


def workbook_sheet_names(workbook_path: Path) -> list[str]:
    workbook = _load_workbook(workbook_path, read_only=True, data_only=False)
    try:
        return list(workbook.sheetnames)
    finally:
        workbook.close()


def _cell_text(value) -> str:
    if value is None:
        return ""
    if isinstance(value, (datetime, date, time)):
        return value.isoformat()
    if isinstance(value, timedelta):
        return str(value)
    return str(value)


def read_workbook_sheet(workbook_path: Path, sheet_name: str) -> list[list[str]]:
    workbook = _load_workbook(workbook_path, read_only=True, data_only=False)
    try:
        if sheet_name not in workbook.sheetnames:
            raise WorkbookError(f'Worksheet "{sheet_name}" does not exist.')
        worksheet = workbook[sheet_name]
        return [
            [_cell_text(value) for value in row]
            for row in worksheet.iter_rows(
                min_row=1,
                max_row=max(worksheet.max_row, 1),
                max_col=max(worksheet.max_column, 1),
                values_only=True,
            )
        ]
    finally:
        workbook.close()


def _edited_value(original, edited: str):
    if edited == "":
        return None
    if isinstance(original, bool):
        if edited.casefold() in ("true", "false"):
            return edited.casefold() == "true"
        return edited
    if isinstance(original, int):
        try:
            return int(edited)
        except ValueError:
            return edited
    if isinstance(original, float):
        try:
            return float(edited)
        except ValueError:
            return edited
    if isinstance(original, datetime):
        try:
            return datetime.fromisoformat(edited)
        except ValueError:
            return edited
    if isinstance(original, time):
        try:
            return time.fromisoformat(edited)
        except ValueError:
            return edited
    if isinstance(original, date):
        try:
            return date.fromisoformat(edited)
        except ValueError:
            return edited
    if isinstance(original, timedelta):
        try:
            negative = edited.startswith("-")
            value = edited[1:] if negative else edited
            days = 0
            if " day" in value:
                day_value, value = value.split(" day", 1)
                days = int(day_value)
                value = value.removeprefix("s").lstrip(", ")
            hours, minutes, seconds = value.split(":")
            duration = timedelta(
                days=days,
                hours=int(hours),
                minutes=int(minutes),
                seconds=float(seconds),
            )
            return -duration if negative else duration
        except ValueError:
            return edited
    return edited


def _load_workbook(workbook_path: Path, **options):
    try:
        return load_workbook(workbook_path, **options)
    except (BadZipFile, InvalidFileException, OSError) as exc:
        raise WorkbookError(f"Unable to read Excel workbook {workbook_path}: {exc}") from exc


def save_workbook_edits(
    playwright_dir: Path,
    source_path: Path,
    sheet_name: str,
    edits: list[list[str]],
    save_mode: str,
) -> tuple[Path, Path | None]:
    source = validate_workbook_path(playwright_dir, source_path)
    if not source.is_file():
        raise WorkbookError(f"Excel workbook not found: {source}")
    if save_mode not in ("overwrite", "copy"):
        raise WorkbookError("Choose either overwrite or copy when saving.")

    workbook = _load_workbook(source, data_only=False)
    temp_path: Path | None = None
    try:
        if sheet_name not in workbook.sheetnames:
            raise WorkbookError(f'Worksheet "{sheet_name}" does not exist.')
        worksheet = workbook[sheet_name]
        row_count = max(worksheet.max_row, 1)
        column_count = max(worksheet.max_column, 1)
        if len(edits) != row_count or any(len(row) != column_count for row in edits):
            raise WorkbookError(
                "The worksheet layout changed. Reload the workbook before saving."
            )

        for row_index, row in enumerate(edits, start=1):
            for column_index, edited in enumerate(row, start=1):
                cell = worksheet.cell(row=row_index, column=column_index)
                edited = str(edited)
                if edited != _cell_text(cell.value):
                    cell.value = _edited_value(cell.value, edited)

        stamp = strftime("%Y%m%d-%H%M%S")
        if save_mode == "overwrite":
            destination = source
            backup = source.with_name(
                f"{source.stem}.backup-{stamp}-{token_hex(3)}{source.suffix}"
            )
        else:
            destination = source.with_name(
                f"{source.stem}.edited-{stamp}-{token_hex(3)}{source.suffix}"
            )
            backup = None

        destination = validate_workbook_path(playwright_dir, destination)
        if backup is not None:
            shutil.copy2(source, backup)

        with tempfile.NamedTemporaryFile(
            prefix=f".{destination.stem}-",
            suffix=destination.suffix,
            dir=destination.parent,
            delete=False,
        ) as temp_file:
            temp_path = Path(temp_file.name)
        workbook.save(temp_path)
        os.replace(temp_path, destination)
        temp_path = None
        return destination, backup
    finally:
        workbook.close()
        if temp_path is not None:
            temp_path.unlink(missing_ok=True)
