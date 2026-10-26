import { Page, expect } from '@playwright/test';

export async function loginAs(page: Page, email: string, password = 'Password123!') {
  await page.goto('/login');
  await page.waitForLoadState('domcontentloaded');

  const usernameInput = page.locator('input[type="text"]');
  const passwordInput = page.locator('input[type="password"]');

  await usernameInput.fill(email);
  await passwordInput.fill(password);

  await page.click('button[type="submit"]');

  // Wait for redirect away from /login
  await page.waitForURL((url) => !url.pathname.includes('/login'), { timeout: 15000 });
}

export async function logout(page: Page) {
  await page.context().clearCookies();
  await page.goto('/login');
}
