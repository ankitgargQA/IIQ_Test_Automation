import { expect } from '@playwright/test';
import { Credentials } from '../config/env';
import { BasePage } from './BasePage';

export class LoginPage extends BasePage {
  private get usernameInput() { return this.page.getByLabel(/user ?name|login id/i); }
  private get passwordInput() { return this.page.getByLabel(/password/i); }
  private get signInButton() { return this.page.getByRole('button', { name: 'Login' }); }
 // private get signInButton() { return this.page.getByRole('button', { name: /sign in|log in/i |Login }); }
  private get appHeader() { return this.page.getByTestId('app-header'); }

  async login(credentials: Credentials): Promise<void> {
    await this.step(`Login as ${credentials.username}`, async () => {
     // await this.page.goto(this.env.path('login'));
      await this.page.goto(this.env.url('login'));
      await this.usernameInput.fill(credentials.username);
      await this.passwordInput.fill(credentials.password);
      await this.signInButton.click();
      //[TD]await expect(this.appHeader).toBeVisible();
    });
  }

  /** True when the (restored) session still lands on the authenticated home page. */
  async isLoggedIn(): Promise<boolean> {
    //await this.page.goto(this.env.path('home'));
    await this.page.goto(this.env.url('home'));
    return this.appHeader
      .waitFor({ state: 'visible', timeout: 10_000 })
      .then(() => true)
      .catch(() => false);
  }
}
