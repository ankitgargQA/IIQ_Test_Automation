import { expect, Page, test } from '@playwright/test';
import { EnvConfig } from '../config/env';
import { escapeRegExp } from '../utils/text';

/**
 * NOTE: all locators in src/pages are DUMMY placeholders (data-testid / role based).
 * Replace them with the real selectors of your SailPoint UI (Identity Security Cloud or IdentityIQ).
 * Keeping them only in page objects means specs never need to change.
 */
export abstract class BasePage {
  constructor(protected readonly page: Page, protected readonly env: EnvConfig) {}

  protected async goto(pathKey: Parameters<EnvConfig['path']>[0]): Promise<void> {
   // await this.page.goto(this.env.path(pathKey));
    console.log(this.env.url(pathKey));
    // await this.page.goto(this.env.url(pathKey));
    await this.waitForIdle();
  }

    /** Navigates through the top menu (these IdentityIQ pages cannot be opened by URL). */
  protected async openMenu(menu: string | RegExp, item: string | RegExp): Promise<void> {
    const toRegex = (v: string | RegExp, exact: boolean) =>
      v instanceof RegExp ? v : new RegExp(exact ? `^\\s*${escapeRegExp(v)}\\s*$` : `^\\s*${escapeRegExp(v)}`, 'i');
      await this.step(`Menu: ${menu} > ${item}`, async () => {
      await this.page.getByRole('menuitem', { name: 'My Work menu. Press ENTER or' }).click();
      await this.page.getByRole('menuitem', { name: 'Access Requests' }).click();
      await this.waitForIdle();
    });
  }

  
 protected async openRequestAccessPage(): Promise<void> {
    console.log('Inside getRequestStatus Page')
     this.step(`Read status of request`, async () => {
      await this.page.getByRole('menuitem', { name: 'My Work menu. Press ENTER or' }).click();
      await this.page.getByRole('menuitem', { name: 'Access Requests' }).click();
      const header = this.page.getByRole('heading');
      console.log(header.getAttribute('innerText'));
      //await expect(this.page.getByRole('heading')).toContainText('Approvals');
      await this.waitForIdle();
       });
    
      }

   protected async getRequestStatu2(): Promise<void> {
      console.log('Inside getRequestStatus Page')
      await this.page.getByRole('menuitem', { name: /Work Items$/ }).click();
      await this.page.getByRole('menuitem', { name: 'Approvals' }).click();
      const header = this.page.getByRole('heading');
      console.log(header.getAttribute('innerText'));
      //await expect(this.page.getByRole('heading')).toContainText('Approvals');
      await this.waitForIdle();
    
  }


  /** Waits for the global spinner / overlay (if any) to disappear. */
  protected async waitForIdle(): Promise<void> {
    await expect(this.page.getByTestId('busy-indicator')).toBeHidden();
  }

  protected step<T>(title: string, body: () => Promise<T>): Promise<T> {
    return test.step(title, body);
  }
}
