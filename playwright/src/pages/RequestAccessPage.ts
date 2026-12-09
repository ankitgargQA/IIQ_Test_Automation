import { expect, Locator } from '@playwright/test';
import { BasePage } from './BasePage';
import { ActorFactory, Actor } from '../fixtures/actors';
import { DatasetRow, RoleName } from '../data/models';
import { RequestRegistry } from '../fixtures/requestRegistry';

const REQUEST_NUMBER_TIMEOUT_MS = 90_000; // longest wait for the request number after Submit
const REQUEST_NUMBER_POLL_MS = 3_000;     // how often to look for it

export class RequestAccessPage extends BasePage {
 
  private get manageUserAccess() { return this.page.getByRole('button', { name: ' Manage User Access' }); }

 // private get requestForOthersToggle() { return this.page.getByRole('button', { name: /request for others/i }); }
  private get beneficiarySearch() { return this.page.getByPlaceholder(/search (for )?(people|users)/i); }
  
  private get searchUser() { return this.page.getByRole('textbox', { name: 'Search Users' }); }
 
  private get selectUserCheckbox() { return this.page.getByRole('checkbox', { name: 'Search Users' }); }
  private get nextButton() { return this.page.getByRole('navigation').filter({ hasText: 'Next' }); }
 private get nextButton2() { return this.page.getByRole('button', { name: 'Next enabled' }); }
  private get catalogSearch() { return this.page.getByRole('textbox', { name: 'Search Access' }); }
  private get cartBadge() { return this.page.locator('#reviewAccessCount'); }
  private get globalCommentButton() { return this.page.getByRole('button', { name: 'global Comment for add' });}
  private get justificationBox() { return this.page.getByRole('textbox', { name: 'Type your comment here' });}
 private get saveButton() { return this.page.getByRole('button', { name: 'Save' });}
  private get endDateInput() { return this.page.getByLabel(/end date|remove date/i); }
  private get submitButton() { return this.page.getByRole('button', { name: /^submit/i }); }
  private get confirmation() { return this.page.getByText(/Request \d+ submitted successfully\./); }
  private get validationError() { return this.page.getByRole('alert'); }

  
  private catalogCard(application: string, entitlement: string): Locator {
    return this.page
      .getByTestId('catalog-item')
      .filter({ hasText: entitlement })
      .filter({ hasText: application });
  }

  async open(): Promise<void> {
     await this.manageUserAccess.click();
  }

  private beneficiaryOption(username: string): Locator {
    return this.page.getByRole('option', { name: new RegExp(escapeRegExp(username), 'i') });
  }

  async selectBeneficiary(username: string): Promise<void> {
    await this.step(`Select beneficiary ${username}`, async () => {
     // await this.openRequestForOthers();
      await this.beneficiarySearch.fill(username);
      await this.beneficiaryOption(username).first().click();
    });
  }

  async expectBeneficiaryNotAvailable(username: string): Promise<void> {
    await this.step(`Verify ${username} cannot be selected as beneficiary`, async () => {
      await this.beneficiarySearch.fill(username);
      await expect(this.beneficiaryOption(username)).toHaveCount(0);
    });
  }

  private userCard(username: string): Locator {
    const exactLogin = new RegExp(`User Login:\\s*${escapeRegExp(username)}(?!\\S)`, 'i');
    return this.page
      .locator('.panel-heading.bg-light')
      .filter({ hasText: exactLogin });
  }

  async selectUser(username: string): Promise<void> {
    await this.step(`select user ${username}`, async () => {
      await this.searchUser.fill(username);
      await this.searchUser.press('Enter');
      await this.waitForIdle();
      //Select checkbox
      const card = this.userCard(username);
      console.log(card)
      //[TO DO]
      //await expect(card, `exactly one user card with User Login "${username}"`).toHaveCount(1);
       await this.page.getByRole('checkbox', { name: username }).click();
      await this.nextButton.click();
      await this.waitForIdle();
    });
  }


  async addEntitlement(username: string,application: string, entitlement: string): Promise<void> {
    await this.step(`Add ${application} / ${entitlement} to cart`, async () => {
      console.log(entitlement);
      await this.catalogSearch.fill(entitlement);
      await this.catalogSearch.press('Enter');
      await this.waitForIdle();
       const card = this.userCard(entitlement);
       await this.page.getByRole('checkbox', { name: entitlement }).click();
    //  await this.catalogCard(application, entitlement).getByRole('button', { name: /add to cart/i }).click();

  
  });
  }

    async clickOnNext(): Promise<void> {
    await this.step('click on Next Button', async () => {
      await this.nextButton2.click();
      await this.waitForIdle();
  
  });
  }


async expectAlreadyAssigned(actor: Actor,
  dataset: DatasetRow,
  registry: RequestRegistry,
  displayName:string
  ): Promise<void> {
    await this.step(`Verify entitlement is flagged as already assigned`, async () => {

  const page = actor.pages.requestAccess;
    await page.open();
  //   console.log(dataset.beneficiary);
  //   console.log(dataset.requester); 
  //   console.log(dataset.items); 
  //   //  const ds = caseData.ds;  
  //   // const user = repo.getUser(ds.requester);   

  //  console.log('displaye nae is ' + displayName);
    await page.selectUser(displayName);
    
    for (const item of dataset.items) {
       await page.addEntitlement(dataset.beneficiary,item.application, item.entitlement);  
    }

     await expect(this.page.locator('#infoModal')).toContainText('Cannot Add Access ItemThe item you are trying to select is already assigned.');
      //Close the popup Window
     await this.page.getByRole('button', { name: 'Close dialog' }).click();
    });
  }

  async expectCartCount(expected: number): Promise<void> {
    await expect(this.cartBadge).toHaveText(String(expected));
  }

  async enterJustification(text: string): Promise<void> {
    await this.globalCommentButton.click();
    await this.justificationBox.fill(text);
    await this.saveButton.click();
  }

  async setEndDate(isoDate: string): Promise<void> {
    await this.endDateInput.fill(isoDate);
  }

  async expectValidationError(pattern: RegExp): Promise<void> {
    await expect(this.validationError).toContainText(pattern);
  }

  // Update as per new massage after submission
  async getSubmittedRequestNumber(): Promise<string | null> {
  const message = await this.page
    .getByText(/Request submitted successfully/i)
    .textContent();

  if (!message) {
    return null;
  }

  const match = message.match(/ID for this request is\s+(\d+)/i);

  return match?.[1] ?? null;
}

  // /** Submits the cart and returns the generated request ID. */
  // async submit(): Promise<string> {
  //   return this.step('Submit request', async () => {
  //     await this.submitButton.click();
  //     const requestNumber = await this.getSubmittedRequestNumber();
  //     return requestNumber;
  //   });
  // }

    /**
   * Submits the cart and returns the generated request number.
   * The number can take up to a minute to appear, so it is read again every `timeout.requestNumberPoll` ms,
   * for at most `timeout.requestNumber` ms.
   */
  async submit(): Promise<string> {
    return this.step('Submit request', async () => {
      await this.submitButton.click();

      let requestNumber = '';
      await expect(async () => {
        requestNumber = ((await this.getSubmittedRequestNumber()) ?? '').toString().trim();
        expect(requestNumber, 'request number shown after Submit').toMatch(/\d/);
      }, 'Request number was not shown after Submit').toPass({
         timeout: REQUEST_NUMBER_TIMEOUT_MS,
        intervals: [REQUEST_NUMBER_POLL_MS],
      });

      return requestNumber;
    });
  }
}



export function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
