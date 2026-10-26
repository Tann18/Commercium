import { test, expect } from '@playwright/test';
import { loginAs } from './helpers/auth';

test.describe('E2E Journey 3: Coordinator Operations, Room Isolation & Case Management', () => {
  test('3.1 Coordinator accesses assigned room and inspects submission tracker', async ({ page }) => {
    await loginAs(page, 'coord1@commercium.io');
    await expect(page).toHaveURL(/\/coordinator/);

    // Verify assigned room is selected
    await expect(page.locator('text=Chamber Alpha (FinTech)').first()).toBeVisible();

    // Verify Live Submission Monitor tab
    await expect(page.locator('button:has-text("Live Submission Monitor")')).toBeVisible();

    // Check submission tracking table contains teams in Chamber Alpha
    await expect(page.locator('text=TEAM-A01')).toBeVisible();
    await expect(page.locator('text=TEAM-A02')).toBeVisible();
    await expect(page.locator('text=Quantum Ledger')).toBeVisible();
    await expect(page.locator('text=Nexus Protocol')).toBeVisible();
  });

  test('3.2 Coordinator navigates to Case Management and inspects released case', async ({ page }) => {
    await loginAs(page, 'coord1@commercium.io');
    await expect(page).toHaveURL(/\/coordinator/);

    // Click Case Management tab
    await page.click('button:has-text("Case Management")');

    // Verify Case Document in table
    await expect(page.locator('text=FinTech Case Brief & Architectural Specs')).toBeVisible();
  });

  test('3.3 Coordinator inspects Round Configuration tab and settings', async ({ page }) => {
    await loginAs(page, 'coord1@commercium.io');
    await expect(page).toHaveURL(/\/coordinator/);

    // Click Round Configuration tab
    await page.click('button:has-text("Round Configuration")');

    // Verify round settings elements
    await expect(page.getByRole('heading', { level: 3, name: /Round 1/i })).toBeVisible();
    await expect(page.getByRole('heading', { level: 4, name: 'Authoritative Timetable' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Save Round Configuration' })).toBeVisible();
  });
});
