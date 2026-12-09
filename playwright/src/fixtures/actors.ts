import { Browser, BrowserContext, Page, TestInfo } from '@playwright/test';
import * as fs from 'fs';
import * as path from 'path';
import { EnvConfig } from '../config/env';
import { TestDataRepository } from '../data/repository';
import { PageSet } from '../pages/PageSet';
import { warnOnce } from '../utils/logger';
import { CaseData, DatasetRow, RoleName } from '../data/models';

/** A logged-in user with its own isolated browser context. */
export class Actor {
  constructor(
    readonly username: string,
    readonly displayName: string,
    readonly context: BrowserContext,
    readonly page: Page,
    readonly pages: PageSet,
    readonly consoleLog: string[],
  ) {}
}

interface ActorFactoryOptions {
  browser: Browser;
  env: EnvConfig;
  repo: TestDataRepository;
  caseData: CaseData | undefined;
  testInfo: TestInfo;
}

/**
 * Creates / caches one Actor per username for the duration of a test.
 * - Logs in through the UI once and stores storageState in .auth/<env>/<user>.json (reused for N minutes).
 * - Tracing starts AFTER login so passwords are never written to trace files.
 * - On failure, attaches screenshot, trace and browser console log per actor to the report.
 */
export class ActorFactory {
  private readonly actors = new Map<string, Actor>();

  constructor(private readonly o: ActorFactoryOptions) {}

  // ---- role resolution ----
    /** Dataset of the running test case (undefined for tests that do not use one). */
  get dataset(): DatasetRow | undefined { return this.o.caseData?.dataset; }
  /** The Excel data (users, applications, approval chains). */
  get repo(): TestDataRepository { return this.o.repo; }

  /** Display name (Users sheet) of the user behind a role - no browser / login needed. */
  displayNameForRole(role: RoleName, application?: string): string {
    return this.o.repo.displayName(this.usernameForRole(role, application));
  }

  /**
   * App Owner / Security are looked up per application in the Applications sheet
   * ("App Owner" / "Security Approver" columns), falling back to role.appOwner / role.security.
   * `application` defaults to the first application of the running test's dataset.
   */
  usernameForRole(role: RoleName, application?: string): string {
    const { env, repo, caseData } = this.o;
    const app = application ?? caseData?.dataset?.items[0]?.application;
    const requester = caseData?.dataset?.requester ?? env.roles.requester;
    const beneficiary = caseData?.dataset?.beneficiary ?? requester;
    let username: string | undefined;
    switch (role) {
      case 'Requester':
        username = requester;
        break;
      case 'Manager':
        username = (beneficiary ? repo.getUser(beneficiary)?.manager : undefined) || env.roles.manager;
        break;
      case 'App Owner':
        username = (app ? repo.getApplication(app)?.appOwner : undefined) || env.roles.appOwner;
        break;
      case 'Security':
        username = (app ? repo.getApplication(app)?.securityApprover : undefined) || env.roles.security;
        break;
      case 'Delegate':
        username = env.roles.delegate;
        break;
    }
    if (!username) {
      throw new Error(
        `Cannot resolve username for role "${role}"${app ? ` on application "${app}"` : ''}. ` +
          `Fill the "App Owner" / "Security Approver" column of the Applications sheet, the Manager column of the Users sheet, ` +
          `or the role.* fallback properties in config/env/${env.name}.properties`,
      );
    }
    return username;
  }

  async forRole(role: RoleName, application?: string): Promise<Actor> {
    return this.as(this.usernameForRole(role, application));
  }

  // ---- sessions ----
  async as(username: string): Promise<Actor> {
    const existing = this.actors.get(username.toLowerCase());
    if (existing) return existing;
    const actor = await this.createActor(username);
    this.actors.set(username.toLowerCase(), actor);
    return actor;
  }

  private stateFile(username: string): string {
    return path.join(this.o.env.authDir, `${username}.json`);
  }

  private isFresh(file: string): boolean {
    const minutes = this.o.env.authReuseMinutes;
    if (minutes <= 0 || !fs.existsSync(file)) return false;
    return Date.now() - fs.statSync(file).mtimeMs < minutes * 60_000;
  }

  private async createActor(username: string): Promise<Actor> {
    const { browser, env, repo } = this.o;
    const user = repo.getUser(username);
    if (!user) {
      warnOnce(`User "${username}" is not in the Users sheet - display name defaults to the username (the "Waiting on" check may fail).`);
    }
    const credentials = env.credentialsFor(username, user?.credentialKey);
    const stateFile = this.stateFile(username);
    const reuse = this.isFresh(stateFile);

    const context = await browser.newContext({
      baseURL: env.baseUrl,
      ignoreHTTPSErrors: env.ignoreHttpsErrors,
      viewport: { width: 1440, height: 900 },
      storageState: reuse ? stateFile : undefined,
    });
    context.setDefaultTimeout(env.timeouts.action);
    context.setDefaultNavigationTimeout(env.timeouts.navigation);

    const page = await context.newPage();
    const consoleLog: string[] = [];
    page.on('console', (m) => consoleLog.push(`[${m.type()}] ${m.text()}`));
    page.on('pageerror', (e) => consoleLog.push(`[pageerror] ${e.message}`));

    const pages = new PageSet(page, env);
    if (!reuse || !(await pages.login.isLoggedIn())) {
      console.log(`[auth] logging in as ${credentials.username} (password from "${credentials.source}")`);
      await pages.login.login(credentials);
      fs.mkdirSync(env.authDir, { recursive: true });
      const tmp = `${stateFile}.${process.pid}.tmp`;
      await context.storageState({ path: tmp });
      fs.renameSync(tmp, stateFile);
    }

    // start tracing only after authentication (traces would otherwise contain the typed password)
    await context.tracing.start({ screenshots: true, snapshots: true, sources: false });
    return new Actor(username, user?.displayName ?? username, context, page, pages, consoleLog);
  }

  /** Called by the fixture teardown: attaches diagnostics on failure and closes every context. */
  async dispose(): Promise<void> {
    const { testInfo } = this.o;
    const failed = testInfo.status !== testInfo.expectedStatus;
    for (const actor of this.actors.values()) {
      try {
        if (failed) {
          const shot = await actor.page.screenshot({ fullPage: true }).catch(() => undefined);
          if (shot) await testInfo.attach(`screenshot-${actor.username}`, { body: shot, contentType: 'image/png' });
          if (actor.consoleLog.length) {
            await testInfo.attach(`console-${actor.username}.log`, {
              body: actor.consoleLog.join('\n'),
              contentType: 'text/plain',
            });
          }
          const tracePath = testInfo.outputPath(`trace-${actor.username}.zip`);
          await actor.context.tracing.stop({ path: tracePath });
          await testInfo.attach(`trace-${actor.username}`, { path: tracePath, contentType: 'application/zip' });
        } else {
          await actor.context.tracing.stop();
        }
      } catch {
        /* diagnostics are best-effort */
      }
      await actor.context.close().catch(() => undefined);
    }
    this.actors.clear();
  }
}
