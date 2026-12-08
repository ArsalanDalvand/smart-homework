import { selectAssessmentByTid } from '../../models/assessment.js';

import { expect, test } from './fixtures.js';

test.describe('Assessment integrity dashboard and staff dark mode', () => {
  test('manages settings, AI canary references, async analysis, blind mode, and CSV exports', async ({
    page,
    courseInstance,
  }) => {
    const assessment = await selectAssessmentByTid({
      course_instance_id: courseInstance.id,
      tid: 'hw1-automaticTestSuite',
    });
    const integrityUrl = `/pl/course_instance/${courseInstance.id}/instructor/assessment/${assessment.id}/integrity`;

    await page.goto(integrityUrl);

    await expect(
      page.getByRole('heading', { name: 'یکپارچگی، ضدتقلب و تحلیل تکلیف' }),
    ).toBeVisible();
    await expect(page.getByText('راهنمای آموزشی (Flag & Verify)')).toBeVisible();

    // Open Settings & AI Canary modal, update Scoring Preset + Syllabus Policy, and persist
    await page.getByRole('button', { name: /تنظیمات و قناری AI/ }).click();
    const modal = page.getByRole('dialog');
    await expect(modal).toBeVisible();

    await modal.getByLabel('Type Hints').check();
    await modal.getByRole('button', { name: 'ذخیره تنظیمات تکلیف' }).click();
    await expect(modal).toBeHidden();

    // Re-open modal, verify persistence, add & delete a DB-backed AI canary reference
    await page.getByRole('button', { name: /تنظیمات و قناری AI/ }).click();
    await expect(modal).toBeVisible();
    await expect(modal.getByLabel('Type Hints')).toBeChecked();

    const canaryLabel = `E2E-Canary-${Date.now()}`;
    await modal.getByPlaceholder(/برچسب/).fill(canaryLabel);
    await modal
      .getByPlaceholder(/Paste Python reference/)
      .fill('def solve(n):\n    return n * 2\n');
    await modal.getByRole('button', { name: 'افزودن کد مرجع / قناری' }).click();
    await expect(modal.getByText(canaryLabel)).toBeVisible();

    const canaryRow = modal.getByRole('row', { name: new RegExp(canaryLabel) });
    await canaryRow.getByRole('button', { name: 'حذف' }).click();
    await expect(modal.getByText(canaryLabel)).toBeHidden();
    await modal.getByRole('button', { name: 'Close' }).click();

    // Trigger async analysis and wait for completion
    await page.getByRole('button', { name: 'اجرای تحلیل جدید' }).click();
    await expect(page.getByText(/آخرین تحلیل:/)).toBeVisible({ timeout: 30_000 });

    // Toggle Blind Review Mode and Student Rollup view
    const blindSwitch = page.getByLabel('حالت بررسی ناشناس (Blind Mode)');
    await blindSwitch.check();
    await expect(blindSwitch).toBeChecked();
    await page.getByRole('button', { name: /تجمیع دانشجو/ }).click();
    await expect(page.getByRole('columnheader', { name: 'بیشینه ریسک' })).toBeVisible();

    // Verify UTF-8 BOM CSV exports include upgraded columns
    const signalsCsvRes = await page.request.get(`${integrityUrl}/export.csv?type=signals`);
    expect(signalsCsvRes.ok()).toBe(true);
    const signalsCsv = await signalsCsvRes.text();
    expect(signalsCsv.startsWith('\uFEFF')).toBe(true);
    expect(signalsCsv).toContain('raw_risk_score');
    expect(signalsCsv).toContain('data_coverage');
    expect(signalsCsv).toContain('axis_incremental');
    expect(signalsCsv).toContain('review_status');

    const pairsCsvRes = await page.request.get(`${integrityUrl}/export.csv?type=pairs`);
    expect(pairsCsvRes.ok()).toBe(true);
    const pairsCsv = await pairsCsvRes.text();
    expect(pairsCsv.startsWith('\uFEFF')).toBe(true);
    expect(pairsCsv).toContain('shared_fp_count');
    expect(pairsCsv).toContain('is_suppressed');
  });

  test('renders course-wide integrity overview and persists staff dark mode toggle', async ({
    page,
    courseInstance,
  }) => {
    await page.goto(`/pl/course_instance/${courseInstance.id}/instructor/instance_admin/integrity`);

    await expect(
      page.getByRole('heading', { name: 'داشبورد کلان یکپارچگی و رصد آموزشی کل ترم' }),
    ).toBeVisible();

    // Switch tabs to verify Repeat Pairs and Question Health render cleanly
    await page.getByRole('tab', { name: /شبکه تکرار کل ترم/ }).click();
    await expect(page.getByRole('columnheader', { name: 'تأییدشده / مشکوک' })).toBeVisible();

    // Toggle staff dark mode and confirm persistence across reload
    const initialTheme = await page.evaluate(() =>
      document.documentElement.getAttribute('data-bs-theme'),
    );
    const themeToggle = page.locator('[data-sh-theme-toggle]');
    await expect(themeToggle).toBeVisible();
    await themeToggle.click();

    const toggledTheme = await page.evaluate(() =>
      document.documentElement.getAttribute('data-bs-theme'),
    );
    expect(toggledTheme).not.toBe(initialTheme);

    await page.reload();
    const persistedTheme = await page.evaluate(() =>
      document.documentElement.getAttribute('data-bs-theme'),
    );
    expect(persistedTheme).toBe(toggledTheme);
  });
});
