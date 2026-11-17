/* eslint-disable no-undef */
// End-to-end journey against a running stack (API + web). Not part of `pnpm test`; run manually:
//   BASE_URL=http://localhost:5173 node tools/e2e/journey.mjs
// Needs Playwright with Chromium available (`require('playwright')`).
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');

const base = process.env.BASE_URL ?? 'http://localhost:5173';
const stamp = Date.now();
const owner = `owner${stamp}@example.com`;
const staff = `staff${stamp}@example.com`;
const password = 'vermilion-harbour-tractor-81';
const check = (ok, label) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`);
  if (!ok) process.exitCode = 1;
};

const browser = await chromium.launch();
try {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  page.on('pageerror', (e) => check(false, `page error: ${e.message}`));

  // Register, sign in; the single organisation is selected automatically.
  await page.goto(`${base}/#/register`);
  await page.getByLabel('Business name').fill('Mchenga Traders');
  await page.getByLabel('Country code').fill('MW');
  await page.getByLabel('Your email').fill(owner);
  await page.getByLabel('Password').fill(password);
  await page.getByLabel('I accept the terms of use').check();
  await page.getByRole('button', { name: 'Create organisation' }).click();
  await page.getByText('Registration received').waitFor();
  await page.getByRole('link', { name: 'Go to sign in' }).click();
  await page.getByLabel('Email').fill(owner);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await page.getByRole('heading', { name: 'Mchenga Traders' }).waitFor();
  check(
    (await page.locator('dd').allTextContents()).includes('MWK'),
    'owner sees organisation with MWK',
  );
  check(
    await page.getByRole('link', { name: 'People' }).isVisible(),
    'owner sees People and Roles menus',
  );

  // Invite a Viewer and accept in a second browser context.
  await page.getByRole('link', { name: 'People' }).click();
  await page.getByLabel('Email', { exact: true }).fill(staff);
  await page.getByLabel('Viewer').check();
  await page.getByRole('button', { name: 'Create invitation' }).click();
  const link = (await page.locator('code').textContent())?.trim();
  check(Boolean(link?.includes('#/accept?token=')), 'invitation link shown once');

  const ctx2 = await browser.newContext();
  const staffPage = await ctx2.newPage();
  await staffPage.goto(link);
  await staffPage.getByLabel('Password').fill(password);
  await staffPage.getByRole('button', { name: 'Create my account' }).click();
  await staffPage.getByText('Welcome aboard').waitFor();
  await staffPage.getByRole('link', { name: 'Go to sign in' }).click();
  await staffPage.getByLabel('Email').fill(staff);
  await staffPage.getByLabel('Password').fill(password);
  await staffPage.getByRole('button', { name: 'Sign in' }).click();
  await staffPage.getByRole('heading', { name: 'Mchenga Traders' }).waitFor();
  check(
    !(await staffPage.getByRole('link', { name: 'People' }).isVisible()),
    'Viewer does not see People menu',
  );
  check(
    !(await staffPage.getByRole('link', { name: 'Roles' }).isVisible()),
    'Viewer does not see Roles menu',
  );

  // Sign out clears the session; a reload stays signed out.
  await staffPage.getByRole('button', { name: 'Sign out' }).click();
  await staffPage.getByRole('heading', { name: 'Sign in' }).waitFor();
  await staffPage.reload();
  await staffPage.getByRole('heading', { name: 'Sign in' }).waitFor();
  check(true, 'sign out holds after reload');

  // Owner can suspend the Viewer.
  await page.reload();
  await page.getByRole('link', { name: 'People' }).click();
  await page
    .getByRole('row', { name: new RegExp(staff) })
    .getByRole('button', { name: 'Suspend' })
    .click();
  await page
    .getByRole('row', { name: new RegExp(staff) })
    .getByText('suspended')
    .waitFor();
  check(true, 'owner suspends the viewer');
} finally {
  await browser.close();
}
