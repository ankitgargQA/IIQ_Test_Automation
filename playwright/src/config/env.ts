import * as fs from 'fs';
import * as path from 'path';
import { interpolate, loadPropertiesFile, PropertyMap, toEnvVarName } from './properties';

export const PROJECT_ROOT = path.resolve(__dirname, '..', '..');
const ENV_DIR = path.join(PROJECT_ROOT, 'config', 'env');
const PLACEHOLDER = 'CHANGE_ME';


/** 2026-11-16_14-05-09 : sorts alphabetically = chronologically, and is safe in Windows folder names. */
export function formatRunTimestamp(d: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`;
}

/**
 * The timestamp of THIS run. It is created once by the main Playwright process and stored in RUN_TIMESTAMP,
 * which the worker processes inherit - so every reporter and every worker uses the same folder name.
 * Set RUN_TIMESTAMP yourself (e.g. a CI build number) to choose the folder name.
 */
export function getRunId(): string {
  if (!process.env.RUN_TIMESTAMP) process.env.RUN_TIMESTAMP = formatRunTimestamp(new Date());
  return process.env.RUN_TIMESTAMP;
}

export interface Credentials {
  username: string;
  password: string;
    /** Name of the setting the password came from (for logs - never the value). */
  source?: string;
}

export interface Timeouts {
  test: number;
  expect: number;
  action: number;
  navigation: number;
  provisioning: number;
  pollInterval: number;
}

/** Typed view over config/env/<TEST_ENV>.properties (+ common + local + process.env overrides). */
export class EnvConfig {
  constructor(public readonly name: string, private readonly props: PropertyMap) {}

  /** Lookup order: process.env (upper-snake key) -> properties -> fallback. */
  get(key: string, fallback?: string): string | undefined {
    const fromEnv = process.env[toEnvVarName(key)];
    if (fromEnv !== undefined && fromEnv !== '') return fromEnv;
    const value = this.props[key];
    return value !== undefined && value !== '' ? value : fallback;
  }

  require(key: string): string {
    const value = this.get(key);
    if (value === undefined) {
      throw new Error(`Missing property "${key}" for environment "${this.name}" (config/env/${this.name}.properties)`);
    }
    return value;
  }

  getNumber(key: string, fallback: number): number {
    const value = this.get(key);
    const parsed = value === undefined ? NaN : Number(value);
    return Number.isFinite(parsed) ? parsed : fallback;
  }

  getBool(key: string, fallback: boolean): boolean {
    const value = this.get(key);
    return value === undefined ? fallback : /^(true|yes|1|on)$/i.test(value);
  }

  // get baseUrl(): string {
  //   return this.require('sailpoint.url').replace(/\/+$/, '');
  // }

   /**
   * Application root, e.g. \  (NOT the login page).
   */
  get baseUrl(): string {
    const raw = this.require('sailpoint.url').trim();
    const fix = `Fix "sailpoint.url" in config/env/${this.name}.properties (or the SAILPOINT_URL env var).`;
    if ((raw.match(/https?:\/\//gi) ?? []).length > 1) {
      throw new Error(`sailpoint.url contains more than one "http(s)://" - looks like a URL pasted twice: ${raw}\n${fix}`);
    }
    let parsed: URL;
    try {
      parsed = new URL(raw);
    } catch {
      throw new Error(`sailpoint.url is not a valid absolute URL (it must start with https://): "${raw}"\n${fix}`);
    }
    if (!/^https?:$/.test(parsed.protocol)) {
      throw new Error(`sailpoint.url must start with http:// or https://: "${raw}"\n${fix}`);
    }
    if (/\/login(\.[a-z]+)?\/?$/i.test(parsed.pathname)) {
      throw new Error(
        `sailpoint.url must be the application root (e.g. https://host/identityiq), not the login page: "${raw}"\n` +
          `Put the login page in path.login instead (e.g. path.login=/login.jsf).`,
      );
    }
    return raw.replace(/\/+$/, '');
  }

  path(key: 'login' | 'home' | 'requestAccess' | 'trackRequests' | 'approvals' | 'myAccess'): string {
    return this.get(`path.${key}`, `/${key}`)!;
  }

  /**
   * Absolute URL = sailpoint.url + path.<key>. Keeps the /identityiq part that
   * page.goto('/login') + baseURL would silently drop.
   */
  url(key: Parameters<EnvConfig['path']>[0]): string {
    const p = this.path(key);
    if (/^https?:\/\//i.test(p)) return p;
    return `${this.baseUrl}${p.startsWith('/') ? '' : '/'}${p}`;
  }

  get timeouts(): Timeouts {
    return {
      test: this.getNumber('timeout.test', 120_000),
      expect: this.getNumber('timeout.expect', 15_000),
      action: this.getNumber('timeout.action', 15_000),
      navigation: this.getNumber('timeout.navigation', 30_000),
      provisioning: this.getNumber('timeout.provisioning', 300_000),
      pollInterval: this.getNumber('timeout.pollInterval', 5_000),
    };
  }

  get retries(): number { return this.getNumber('retries', 0); }
  get workers(): number { return this.getNumber('workers', 1); }
  get headless(): boolean { return this.getBool('browser.headless', true); }
  get slowMo(): number { return this.getNumber('browser.slowMo', 0); }
  get ignoreHttpsErrors(): boolean { return this.getBool('browser.ignoreHttpsErrors', false); }
  get authReuseMinutes(): number { return this.getNumber('auth.reuseMinutes', 30); }
  /** Administrative account used for SailPoint Setup > Tasks. */
  get taskAdminUsername(): string {return this.require('sailpoint.username'); }
  get cancelPendingAfterTest(): boolean { return this.getBool('cleanup.cancelPending', true); }

  get roles() {
    return {
      requester: this.get('role.requester'),
      manager: this.get('role.manager'),
      appOwner: this.get('role.appOwner'),
      security: this.get('role.security'),
      delegate: this.get('role.delegate'),
    };
  }

  get testDataFile(): string { return path.resolve(PROJECT_ROOT, this.require('testdata.file')); }
  get sheets() {
    return {
      testCases: this.get('testdata.sheet.testcases', 'Test Cases')!,
      users: this.get('testdata.sheet.users', 'Test Data - Users')!,
      applications: this.get('testdata.sheet.applications', 'Test Data - Applications')!,
      datasets: this.get('testdata.sheet.datasets', 'Test Data - Request Datasets')!,
    };
  }

    /**
   * Passwords / tokens configured for this run (properties files + environment variables).
   * Handed to the report so they are masked wherever they appear (logs, step titles, errors).
   */
  secretValues(): string[] {
    const looksSecret = (key: string) => /pass(word)?$|^SP_PW_|secret|token/i.test(key);
    const values = new Set<string>();
    for (const [key, value] of Object.entries(this.props)) {
      if (looksSecret(key) && isUsable(value) && value.length >= 4) values.add(value);
    }
    for (const [key, value] of Object.entries(process.env)) {
      if (looksSecret(key) && value && isUsable(value) && value.length >= 4) values.add(value);
    }
    return [...values];
  }

  get authDir(): string { return path.join(PROJECT_ROOT, '.auth', this.name); }
  /** Timestamp of this run, e.g. 2026-11-16_14-05-09 */
  get runId(): string { return getRunId(); }
  /** reports/<env>/<timestamp> (absolute) */
  get reportsDir(): string { return path.join(PROJECT_ROOT, 'reports', this.name, this.runId); }
  /** reports/<env>/<timestamp> (relative to the project root, for playwright.config.ts) */
  get reportsDirRelative(): string { return path.join('reports', this.name, this.runId); }
  /** Keep only the newest N timestamped runs (0 = keep everything) */
  get keepRuns(): number { return this.getNumber('reports.keep', 20); }

  /**
   * Credentials for a persona listed in the Excel "Users" sheet.
   * Password lookup: env var / property named in the "Credential Env Var" column -> user.<username>.password.
   * Username lookup: user.<username>.username -> Excel username.
   */
  credentialsFor(excelUsername: string, credentialKey?: string): Credentials {
    const adminUsername = this.get('sailpoint.username');
    const adminPassword = this.get('sailpoint.password');

    if (
      adminUsername &&
      excelUsername.toLowerCase() === adminUsername.toLowerCase() &&
      isUsable(adminPassword)
    ) {
      return {
        username: adminUsername,
        password: adminPassword!,
        source: 'sailpoint.password',
      };
    }
        const login = this.get(`user.${excelUsername}.username`) ?? excelUsername;
    const key = credentialKey && !/^\(none\)$/i.test(credentialKey) ? credentialKey : undefined;

    // where to look for the password, most specific first
    const places: [string, string | undefined][] = [
      [key ?? '(no Credential Env Var)', key ? this.get(key) : undefined],   // Credential Env Var column of the Users sheet
      [`user.${excelUsername}.password`, this.get(`user.${excelUsername}.password`)],   // this user's own password
      ['user.default.password', this.get('user.default.password')],          // one shared test password
    ];
    const found = places.find(([, value]) => isUsable(value));
    if (found) return { username: login, password: found[1] as string, source: found[0] };

    if (this.getBool('auth.fallbackToDefaultAccount', false)) {
      const user = this.get('sailpoint.username');
      const pass = this.get('sailpoint.password');
      if (user && isUsable(pass)) return { username: user, password: pass! };
    }
    throw new Error(
      `No password configured for "${excelUsername}" in environment "${this.name}". ` +
        `Set user.${excelUsername}.password in config/env/${this.name}.properties (or ${this.name}.local.properties), ` +
        `or export ${key ?? toEnvVarName(`user.${excelUsername}.password`)}.`,
    );
  }
}

function isUsable(value: string | undefined): boolean {
  return !!value && value !== PLACEHOLDER;
}

export function listEnvironments(): string[] {
  return fs
    .readdirSync(ENV_DIR)
    .filter((f) => f.endsWith('.properties') && !f.endsWith('.local.properties') && f !== 'common.properties')
    .map((f) => f.replace(/\.properties$/, ''));
}

let cached: EnvConfig | undefined;

/** Loads the environment selected by TEST_ENV (default: dev). */
export function getEnvConfig(): EnvConfig {
  if (cached) return cached;
  const name = (process.env.TEST_ENV || 'dev').trim().toLowerCase();
  const envFile = path.join(ENV_DIR, `${name}.properties`);
  if (!fs.existsSync(envFile)) {
    throw new Error(`Unknown environment "${name}". Available environments: ${listEnvironments().join(', ')}`);
  }
  const merged = interpolate({
    ...loadPropertiesFile(path.join(ENV_DIR, 'common.properties'), false),
    ...loadPropertiesFile(envFile),
    ...loadPropertiesFile(path.join(ENV_DIR, `${name}.local.properties`), false),
    ...(process.env.CREDENTIALS_FILE ? loadPropertiesFile(path.resolve(process.env.CREDENTIALS_FILE), false) : {}),
  });
  cached = new EnvConfig(name, merged);
  return cached;
}
