import { test, expect } from '@playwright/test';
import { loginAs } from './helpers/auth';

test.describe('E2E Journey 5: Admin Operations, Certified Reporting & Dual-Control Publication', () => {
  test('5.1 Admin inspects operational metrics and room overview', async ({ page }) => {
    await loginAs(page, 'admin@commercium.io');
    await expect(page).toHaveURL(/\/admin/);

    // Verify Admin Console is visible
    await expect(page.getByText('ADMINISTRATION CONSOLE')).toBeVisible();

    // Verify KPI and platform telemetry
    await expect(page.getByText('Platform Operations & System Telemetry')).toBeVisible();
    await expect(page.getByText('Active Rooms').first()).toBeVisible();
  });

  test('5.2 Admin generates and downloads certified Excel and PDF reports', async ({ page }) => {
    await loginAs(page, 'admin@commercium.io');
    await expect(page).toHaveURL(/\/admin/);

    // Switch to Reporting tab
    await page.click('button:has-text("Reports & Data Export (PD-05)")');
    await expect(page.locator('text=Operational & Cryptographic Reporting Engine')).toBeVisible();

    // Trigger Excel download for Certified Standings
    const xlsxButton = page.locator('button:has-text(".XLSX")').first();
    await expect(xlsxButton).toBeEnabled();

    const [downloadXlsx] = await Promise.all([
      page.waitForEvent('download'),
      xlsxButton.click(),
    ]);

    expect(downloadXlsx.suggestedFilename()).toMatch(/\.xlsx$/);

    // Trigger PDF download for Certified Standings
    const pdfButton = page.locator('button:has-text(".PDF")').first();
    await expect(pdfButton).toBeEnabled();

    const [downloadPdf] = await Promise.all([
      page.waitForEvent('download'),
      pdfButton.click(),
    ]);

    expect(downloadPdf.suggestedFilename()).toMatch(/\.pdf$/);

    // Verify report downloaded notification
    await expect(page.locator('text=downloaded successfully')).toBeVisible();
  });

  test('5.3 Admin reviews publication controls and dual-control protocol', async ({ page }) => {
    await loginAs(page, 'admin@commercium.io');
    await expect(page).toHaveURL(/\/admin/);

    // Verify Overview & Operations tab has Dual-Control Result Publication
    await expect(page.getByRole('heading', { level: 3, name: 'Dual-Control Result Publication' })).toBeVisible();
    await expect(page.getByText('CHECK: publisher ≠ verifier')).toBeVisible();
    await expect(page.getByText('Draft Snapshot')).toBeVisible();
    await expect(page.getByText('Verification Sign-off')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Generate Draft' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Verify as Principal 1' })).toBeVisible();
  });
});
