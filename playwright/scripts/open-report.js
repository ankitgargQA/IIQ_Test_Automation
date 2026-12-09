/* Opens a report:  TEST_ENV=qa npm run report:labs   (newest run)
 *                  TEST_ENV=qa RUN_TIMESTAMP=2026-11-16_14-05-09 npm run report:labs   (a specific run) */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const env = process.env.TEST_ENV || 'dev';
const type = process.argv[2] || 'labs';
const run = (cmd, args) => spawnSync(cmd, args, { stdio: 'inherit', shell: true });

const base = path.resolve('reports', env);
const runs = fs.existsSync(base)
  ? fs.readdirSync(base, { withFileTypes: true })
      .filter((d) => d.isDirectory() && /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}$/.test(d.name))
      .map((d) => d.name)
      .sort()
  : [];
const runId = process.env.RUN_TIMESTAMP || runs[runs.length - 1];
if (!runId) {
  console.error(`No runs found in reports/${env}. Run the tests first.`);
  process.exit(1);
}
console.log(`Opening ${type} report of run ${runId} (${env})`);

if (type === 'labs') {
  const file = path.join(base, runId, 'reporting-labs', 'index.html');
  const opener = process.platform === 'win32' ? 'start ""' : process.platform === 'darwin' ? 'open' : 'xdg-open';
  run(`${opener} "${file}"`, []);
} else if (type === 'html') {
  run('npx', ['playwright', 'show-report', path.join('reports', env, runId, 'html')]);
} else {
  console.error(`Unknown report type "${type}". Use "labs" or "html".`);
  process.exit(1);
}