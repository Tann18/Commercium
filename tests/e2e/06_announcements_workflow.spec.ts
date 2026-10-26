import { test, expect } from '@playwright/test';
import { loginAs, logout } from './helpers/auth';

test.describe('E2E Journey 6: Official Announcements Lifecycle & Scoped Audience Delivery', () => {
  const roomAnnouncementTitle = 'Chamber Alpha Exclusive Strategy Briefing';
  const roomAnnouncementBody = 'All teams in Chamber Alpha please note the revised submission guidelines.';

  test('6.1 Coordinator drafts and publishes a room-scoped announcement', async ({ page }) => {
    await loginAs(page, 'coord1@commercium.io');
    await expect(page).toHaveURL(/\/coordinator/);

    // Navigate to Announcements tab
    await page.click('button:has-text("Announcements")');
    await expect(page.locator('text=Room Announcements Desk')).toBeVisible();

    // Fill announcement form
    const titleInput = page.locator('input[placeholder*="Schedule Update"]');
    await titleInput.fill(roomAnnouncementTitle);

    const bodyInput = page.locator('textarea[placeholder*="authoritative competition"]');
    await bodyInput.fill(roomAnnouncementBody);

    // Publish Immediately
    const publishBtn = page.locator('button:has-text("Save & Publish Immediately")');
    await expect(publishBtn).toBeEnabled();
    await publishBtn.click();

    // Verify confirmation and appearance in announcements list
    await expect(page.locator(`text=${roomAnnouncementTitle}`).first()).toBeVisible({ timeout: 15000 });
  });

  test('6.2 Participant in assigned room sees the published announcement', async ({ page }) => {
    // Participant in Chamber Alpha
    await loginAs(page, 'lead_team-a01@commercium.io');
    await expect(page).toHaveURL(/\/participant/);

    // Verify the scoped announcement is visible in Official Announcements
    await expect(page.locator('text=Official Announcements')).toBeVisible();
    await expect(page.locator(`text=${roomAnnouncementTitle}`).first()).toBeVisible({ timeout: 15000 });

    // Verify global announcement is also visible
    await expect(page.locator('text=Welcome to Commercium Grand Innovation Cup 2026').first()).toBeVisible();
  });

  test('6.3 Participant in an unrelated room cannot see private room announcement', async ({ page }) => {
    // Participant in Chamber Beta
    await loginAs(page, 'lead_team-b01@commercium.io');
    await expect(page).toHaveURL(/\/participant/);

    // Verify global announcement IS visible
    await expect(page.locator('text=Welcome to Commercium Grand Innovation Cup 2026')).toBeVisible();

    // Verify Chamber Beta's announcement IS visible
    await expect(page.locator('text=Chamber Beta AI Cluster Specification Notice')).toBeVisible();

    // Verify Chamber Alpha's scoped announcement is strictly NOT visible (audience isolation)
    await expect(page.locator(`text=${roomAnnouncementTitle}`)).not.toBeVisible();
  });
});
