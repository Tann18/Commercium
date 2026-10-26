import { test, expect } from '@playwright/test';
import { loginAs } from './helpers/auth';

test.describe('E2E Journey 8: Score-Discrepancy Analytics & Browser-Activity Incident Reviews', () => {
  test('8.1 Admin inspects cross-judge score discrepancies and verifies advisory invariant', async ({ page }) => {
    await loginAs(page, 'admin@commercium.io');
    await expect(page).toHaveURL(/\/admin/);

    // Switch to Score Discrepancy Analytics tab
    await page.click('button:has-text("Score Discrepancies")');
    await expect(page.locator('text=Cross-Judge Score-Discrepancy Analytics')).toBeVisible();

    // Verify Advisory invariant notice
    await expect(
      page.locator('text=Flags are strictly advisory review signals and do not mutate official rankings')
    ).toBeVisible();

    // Verify discrepancy table loads with seeded team
    await expect(page.getByText('Nexus Protocol').first()).toBeVisible({ timeout: 15000 });
  });

  test('8.2 Coordinator inspects browser-activity telemetry and verifies non-punitive review', async ({ page }) => {
    await loginAs(page, 'coord1@commercium.io');
    await expect(page).toHaveURL(/\/coordinator/);

    // Switch to Activity & Incident Review tab
    await page.click('button:has-text("Activity & Incident Review")');
    await expect(page.locator('text=Browser Activity & Incident Review Desk')).toBeVisible();

    // Verify advisory invariant statement
    await expect(
      page.locator('text=Transparent browser-visibility observations')
    ).toBeVisible();

    // Verify incident review table contains Nexus Protocol (TEAM-A02) with recorded telemetry
    await expect(page.locator('text=Nexus Protocol')).toBeVisible({ timeout: 15000 });
  });
});
