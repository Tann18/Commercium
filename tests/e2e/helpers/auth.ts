import { Page, expect, request } from '@playwright/test';

export async function loginAs(page: Page, email: string, password = 'Password123!') {
  await page.goto('/login');
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);

  const login = page.waitForResponse((response) => response.url().endsWith('/api/auth/login'));
  await page.getByRole('button', { name: /^Sign in as/ }).click();
  const deskCode = page.getByLabel('Desk verification code');
  const needsDeskCode = await Promise.race([
    deskCode.waitFor({ state: 'visible' }).then(() => true),
    page.waitForURL((url) => url.pathname !== '/login').then(() => false),
  ]);

  if (needsDeskCode) {
    const result = await (await login).json();
    const staff = await request.newContext({ baseURL: new URL(page.url()).origin });
    try {
      const staffLogin = await staff.post('/api/auth/login', {
        data: { username: 'admin@commercium.io', password: 'Password123!' },
      });
      expect((await staffLogin.json()).role).toBe('ADMIN');

      const rooms = await (await staff.get('/api/rooms')).json();
      const room = rooms.data.find((candidate: { name: string }) => candidate.name === result.roomName);
      expect(room).toBeDefined();
      const checkIns = await (await staff.get('/api/coordinator/verifications', {
        params: { roomId: room.id },
      })).json();
      const checkIn = checkIns.verifications.find(
        (entry: { username: string; status: string }) => entry.username === email && entry.status === 'PENDING'
      );
      expect(checkIn).toBeDefined();
      await deskCode.fill(checkIn.code);
      await page.getByRole('button', { name: 'Verify & Enter' }).click();
    } finally {
      await staff.dispose();
    }
  }

  await page.waitForURL((url) => !url.pathname.includes('/login'), { timeout: 15000 });
}

export async function logout(page: Page) {
  await page.context().clearCookies();
  await page.goto('/login');
}
