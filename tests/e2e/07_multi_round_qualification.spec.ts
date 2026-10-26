import { test, expect } from '@playwright/test';
import { loginAs } from './helpers/auth';

test.describe('E2E Journey 7: Multi-Round Qualification & Progression Workflow', () => {
  test('7.1 Admin inspects qualification policy preview and team standings', async ({ page }) => {
    await loginAs(page, 'admin@commercium.io');
    await expect(page).toHaveURL(/\/admin/);

    // Switch to Multi-Round Advancement tab
    await page.click('button:has-text("Advancement & Qualification")');
    await expect(page.locator('text=Multi-Round Qualification & Team Advancement')).toBeVisible();

    // Verify Policy Configuration Card
    await expect(page.locator('text=Advancement Policy Model:')).toBeVisible();

    // Verify Standings Preview Table
    await expect(page.locator('th:has-text("Team Code")')).toBeVisible();
    await expect(page.locator('th:has-text("Advancement Rationale")')).toBeVisible();

    // Verify qualified status indicator pill
    await expect(page.locator('text=Qualified:').first()).toBeVisible();
  });
});
