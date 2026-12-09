import { Page } from '@playwright/test';
import { EnvConfig } from '../config/env';
import { ApprovalsPage } from './ApprovalPage';
import { LoginPage } from './LoginPage';
import { ManageMyAccessPage } from './ManageMyAccessPage';
import { RequestAccessPage } from './RequestAccessPage';
import { TrackRequestsPage } from './TrackRequestPage';
import { TaskPage } from './TaskPage';

/** All page objects bound to ONE browser page (one logged-in user). */
export class PageSet {
  readonly login: LoginPage;
  readonly requestAccess: RequestAccessPage;
  readonly trackRequests: TrackRequestsPage;
  readonly approvals: ApprovalsPage;
  readonly tasks: TaskPage;
  readonly myAccess: ManageMyAccessPage;

  constructor(page: Page, env: EnvConfig) {
    this.login = new LoginPage(page, env);
    this.requestAccess = new RequestAccessPage(page, env);
    this.trackRequests = new TrackRequestsPage(page, env);
    this.approvals = new ApprovalsPage(page, env);
    this.tasks = new TaskPage(page, env);
    this.myAccess = new ManageMyAccessPage(page, env);
  }
}