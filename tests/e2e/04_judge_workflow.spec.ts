import { test, expect } from '@playwright/test';
import { loginAs } from './helpers/auth';

test.describe('E2E Journey 4: Judge Workflow, Rubric Scoring, Draft Saving & Finalization', () => {
  test('4.1 Judge inspects assigned deliverable, enters rubric scores, saves draft and finalizes', async ({ page }) => {
    await loginAs(page, 'judge1@commercium.io');
    await expect(page).toHaveURL(/\/judge/);

    // Verify Judge Desk is loaded
    await expect(page.getByText('BLIND JUDGE DESK')).toBeVisible();
    await expect(page.getByRole('heading', { level: 3, name: 'Assigned Judging Queue' })).toBeVisible();

    // Select TEAM-A01 in the evaluation queue (submitted in Journey 2)
    const teamCard = page.locator('button, div').filter({ hasText: /TEAM-A01/i }).first();
    await teamCard.click();

    // Wait for the evaluation sheet and rubric to load
    await expect(page.locator('text=Technical Depth & Architecture')).toBeVisible();
    await expect(page.locator('text=Financial Model Viability')).toBeVisible();
    await expect(page.locator('text=Security & Threat Modeling')).toBeVisible();
    await expect(page.locator('text=Clarity & Presentation Quality')).toBeVisible();

    // Fill in scores for criteria (inputs for awarded marks)
    const scoreInputs = page.locator('input[type="number"]');
    const inputCount = await scoreInputs.count();
    expect(inputCount).toBeGreaterThanOrEqual(4);

    await scoreInputs.nth(0).fill('27'); // Technical Depth (out of 30)
    await scoreInputs.nth(1).fill('23'); // Financial Model (out of 25)
    await scoreInputs.nth(2).fill('24'); // Security (out of 25)
    await scoreInputs.nth(3).fill('18'); // Clarity (out of 20)

    // Fill overall feedback
    const feedbackArea = page.locator('textarea').filter({ hasText: '' });
    if (await feedbackArea.count() > 0) {
      await feedbackArea.last().fill('Exemplary architectural design and sound financial modeling.');
    }

    // Step A: Save Draft
    const saveDraftBtn = page.locator('button:has-text("Save Draft")');
    await expect(saveDraftBtn).toBeEnabled();
    await saveDraftBtn.click();

    // Wait for draft saved notification
    await expect(page.locator('text=Evaluation draft saved successfully')).toBeVisible({ timeout: 15000 });

    // Step B: Finalize Evaluation
    const finalizeBtn = page.locator('button:has-text("Finalize Evaluation")');
    await expect(finalizeBtn).toBeEnabled();
    await finalizeBtn.click();

    // Modal opens: Confirm & Lock Evaluation
    await expect(page.locator('text=Confirm Evaluation Finalization')).toBeVisible();
    const confirmBtn = page.locator('button:has-text("Confirm & Lock Evaluation")');
    await expect(confirmBtn).toBeEnabled();
    await confirmBtn.click();

    // Verify locked status notification
    await expect(
      page.locator('text=Evaluation officially finalized')
    ).toBeVisible({ timeout: 15000 });
  });
});
