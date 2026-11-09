import { test, expect } from '@playwright/test';
import { loginAs, logout } from './helpers/auth';

test.describe('E2E Journey 1: Authentication and Strict Role Isolation', () => {
  test('1.1 Unauthenticated requests to protected dashboards redirect to /login', async ({ page }) => {
    // Attempt visiting /admin
    await page.goto('/admin');
    await expect(page).toHaveURL(/\/login(\?next=%2Fadmin)?/);

    // Attempt visiting /coordinator
    await page.goto('/coordinator');
    await expect(page).toHaveURL(/\/login(\?next=%2Fcoordinator)?/);

    // Attempt visiting /judge
    await page.goto('/judge');
    await expect(page).toHaveURL(/\/login(\?next=%2Fjudge)?/);

    // Attempt visiting /participant
    await page.goto('/participant');
    await expect(page).toHaveURL(/\/login(\?next=%2Fparticipant)?/);
  });

  test('Spoofed deployment headers and mock tokens cannot unlock admin access', async ({ request }) => {
    const demo = await request.post('/api/auth/demo-session', {
      headers: { 'x-vercel-id': 'spoofed' },
      data: { role: 'admin' },
    });
    expect(demo.status()).toBe(404);

    const admin = await request.get('/api/admin/users', {
      headers: { authorization: 'Bearer mock_session_admin' },
    });
    expect(admin.status()).toBe(401);
  });

  test('1.2 Participant authentication lands on /participant and is blocked from staff roles', async ({ page }) => {
    await loginAs(page, 'lead_team-a01@commercium.io');
    await expect(page).toHaveURL(/\/participant/);
    await expect(page.getByText('lead_team-a01@commercium.io', { exact: true })).toBeVisible();

    // Attempt unauthorized access to /admin
    await page.goto('/admin');
    await expect(page).toHaveURL(/\/login\?error=unauthorized|\/participant/);
    await expect(page.getByText('admin@commercium.io', { exact: true })).not.toBeVisible();

    // Attempt unauthorized access to /coordinator
    await page.goto('/coordinator');
    await expect(page).toHaveURL(/\/login\?error=unauthorized|\/participant/);
    await expect(page.getByText('coord1@commercium.io', { exact: true })).not.toBeVisible();

    // Attempt unauthorized access to /judge
    await page.goto('/judge');
    await expect(page).toHaveURL(/\/login\?error=unauthorized|\/participant/);
    await expect(page.getByText('judge1@commercium.io', { exact: true })).not.toBeVisible();
  });

  test('1.3 Judge authentication lands on /judge and cannot access admin dashboard', async ({ page }) => {
    await loginAs(page, 'judge1@commercium.io');
    await expect(page).toHaveURL(/\/judge/);
    await expect(page.getByText('judge1@commercium.io', { exact: true })).toBeVisible();

    // Attempt unauthorized access to /admin
    await page.goto('/admin');
    await expect(page).toHaveURL(/\/login\?error=unauthorized|\/judge/);
    await expect(page.getByText('admin@commercium.io', { exact: true })).not.toBeVisible();
  });

  test('1.4 Coordinator authentication lands on /coordinator and cannot access judge desk', async ({ page }) => {
    await loginAs(page, 'coord1@commercium.io');
    await expect(page).toHaveURL(/\/coordinator/);
    await expect(page.getByText('coord1@commercium.io', { exact: true })).toBeVisible();

    // Attempt unauthorized access to /judge
    await page.goto('/judge');
    await expect(page).toHaveURL(/\/login\?error=unauthorized|\/coordinator/);
    await expect(page.getByText('judge1@commercium.io', { exact: true })).not.toBeVisible();
  });

  test('1.5 Administrator authentication lands on /admin and has platform oversight', async ({ page }) => {
    await loginAs(page, 'admin@commercium.io');
    await expect(page).toHaveURL(/\/admin/);
    await expect(page.getByText('admin@commercium.io', { exact: true })).toBeVisible();
  });
});
