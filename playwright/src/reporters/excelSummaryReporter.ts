import type { FullResult, Reporter, TestCase } from '@playwright/test/reporter';
import * as fs from 'fs';
import * as path from 'path';
import * as XLSX from 'xlsx';

interface Options {
  outputFile: string;
  envName: string;
  baseUrl: string;
  runId?: string;
}

const ANSI = /\u001b\[[0-9;]*m/g;

function annotation(test: TestCase, type: string): string {
  return test.annotations.find((a) => a.type === type)?.description ?? '';
}

/** Writes reports/<env>/execution-summary.xlsx with a Summary sheet and a per-test Results sheet. */
export default class ExcelSummaryReporter implements Reporter {
  private readonly tests = new Set<TestCase>();
  private readonly started = Date.now();

  constructor(private readonly options: Options) {}

  onTestEnd(test: TestCase): void {
    this.tests.add(test);
  }

  printsToStdio(): boolean {
    return false;
  }

  async onEnd(result: FullResult): Promise<void> {
    const header = [
      'TC ID', 'Scenario', 'Dataset', 'Category', 'Priority', 'Browser', 'Result',
      'Duration (s)', 'Retries', 'Tags', 'Expected Result (Excel)', 'Error', 'Spec File',
    ];
    const rows: (string | number)[][] = [];
    const counts: Record<string, number> = { PASSED: 0, FAILED: 0, FLAKY: 0, SKIPPED: 0 };

    for (const t of this.tests) {
      const last = t.results[t.results.length - 1];
      const outcome = t.outcome();
      const label =
        outcome === 'expected' ? 'PASSED' : outcome === 'flaky' ? 'FLAKY' : outcome === 'skipped' ? 'SKIPPED' : 'FAILED';
      counts[label] += 1;
      rows.push([
        annotation(t, 'TC') || t.title,
        t.title.replace(/^\S+ \| /, ''),
        annotation(t, 'Dataset'),
        annotation(t, 'Category'),
        annotation(t, 'Priority'),
        t.parent.project()?.name ?? '',
        label,
        Number(((last?.duration ?? 0) / 1000).toFixed(1)),
        Math.max(0, t.results.length - 1),
        t.tags.join(' '),
        annotation(t, 'Expected Result'),
        (last?.error?.message ?? '').replace(ANSI, '').split('\n').slice(0, 6).join('\n'),
        path.relative(process.cwd(), t.location.file),
      ]);
    }
    rows.sort((a, b) => String(a[0]).localeCompare(String(b[0])));

    const total = rows.length;
    const passRate = total ? `${(((counts.PASSED + counts.FLAKY) / total) * 100).toFixed(1)}%` : 'n/a';
    const summary: (string | number)[][] = [
      ['SailPoint Access Request - Playwright Execution Summary'],
      [],
      ['Environment', this.options.envName],
      ['Run (timestamp)', this.options.runId ?? ''],
      ['SailPoint URL', this.options.baseUrl],
      ['Run finished', new Date().toISOString()],
      ['Overall status', result.status.toUpperCase()],
      ['Duration (s)', Number(((Date.now() - this.started) / 1000).toFixed(1))],
      [],
      ['Total tests', total],
      ['Passed', counts.PASSED],
      ['Failed', counts.FAILED],
      ['Flaky (passed on retry)', counts.FLAKY],
      ['Skipped', counts.SKIPPED],
      ['Pass rate', passRate],
    ];

    const wb = XLSX.utils.book_new();
    const wsSummary = XLSX.utils.aoa_to_sheet(summary);
    wsSummary['!cols'] = [{ wch: 28 }, { wch: 60 }];
    const wsResults = XLSX.utils.aoa_to_sheet([header, ...rows]);
    wsResults['!cols'] = [10, 45, 9, 18, 9, 10, 9, 12, 8, 28, 50, 70, 32].map((wch) => ({ wch }));
    XLSX.utils.book_append_sheet(wb, wsSummary, 'Summary');
    XLSX.utils.book_append_sheet(wb, wsResults, 'Results');

    fs.mkdirSync(path.dirname(this.options.outputFile), { recursive: true });
    XLSX.writeFile(wb, this.options.outputFile);
  }
}
