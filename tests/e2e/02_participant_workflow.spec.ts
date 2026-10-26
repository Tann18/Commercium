import { test, expect } from '@playwright/test';
import { loginAs } from './helpers/auth';

test.describe('E2E Journey 2: Participant Lifecycle, Case Access & Three-Phase S3 Submission', () => {
  test('2.1 Participant accesses portal, verifies team identity and active round release', async ({ page }) => {
    await loginAs(page, 'lead_team-a01@commercium.io');
    await expect(page).toHaveURL(/\/participant/);

    // 1. Verify Team Identity
    await expect(page.getByRole('heading', { name: /Quantum Ledger/i })).toBeVisible();
    await expect(page.getByText('TEAM-A01').first()).toBeVisible();

    // 2. Verify Active Round Title
    await expect(page.getByRole('heading', { name: /Round 1/i })).toBeVisible();

    // 3. Verify Released Case Document
    await expect(page.getByText('FinTech Case Brief & Architectural Specs')).toBeVisible();
  });

  test('2.2 Participant executes three-phase upload lease protocol with live storage promotion', async ({ page }) => {
    await loginAs(page, 'lead_team-a01@commercium.io');
    await expect(page).toHaveURL(/\/participant/);

    // Provide a valid simulated PDF file
    const simulatedPdfBuffer = Buffer.from(
      '%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Count 1/Kids[3 0 R]>>endobj\n3 0 obj<</Type/Page/MediaBox[0 0 612 792]/Parent 2 0 R/Resources<<>>>>endobj\nxref\n0 4\n0000000000 65535 f\n0000000009 00000 n\n0000000052 00000 n\n0000000102 00000 n\ntrailer<</Size 4/Root 1 0 R>>\nstartxref\n178\n%%EOF\n'
    );

    // Set file input
    await page.setInputFiles('#participant-file-input', {
      name: 'Quantum_Architecture_Deck_v1.pdf',
      mimeType: 'application/pdf',
      buffer: simulatedPdfBuffer,
    });

    // Verify ready indication
    await expect(page.getByText('Ready for three-phase lease protocol')).toBeVisible();

    // Click submit button
    const submitBtn = page.locator('button:has-text("Submit Solution")');
    await expect(submitBtn).toBeEnabled();
    await submitBtn.click();

    // Verify confirmation notification
    await expect(
      page.locator('text=successfully accepted')
    ).toBeVisible({ timeout: 25000 });

    // Verify Monotonic Submission Version History
    await expect(page.getByText('Monotonic Submission Version History')).toBeVisible();
    await expect(page.getByText('ACCEPTED').first()).toBeVisible();
    await expect(page.locator('table').getByText('Quantum_Architecture_Deck_v1.pdf').first()).toBeVisible();
  });
});
