// QA-02 phone layout on WebKit with iPhone emulation. This is an emulation in CI, not a real
// iPhone: it catches layout and touch-flow breaks, not Safari-on-device quirks.
const { test, expect } = require('@playwright/test');
const { control } = require('./helpers.cjs');

test('phone: open the lab, ask the assistant, get the answer, nothing overflows', async ({
  page,
}) => {
  const session = await control('/auth/session', 'POST');
  await page.addInitScript(
    ([token, user]) => {
      if (!localStorage.getItem('qa02-seeded')) {
        localStorage.setItem('accessToken', token);
        localStorage.setItem('userData', JSON.stringify(user));
        localStorage.setItem('qa02-seeded', '1');
      }
      localStorage.setItem(
        'ccna.cli-lab.onboarding.v1',
        JSON.stringify({ dismissed: true, updatedAt: Date.now() })
      );
    },
    [session.accessToken, session.user]
  );
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));

  await page.goto('/labs');
  const card = page.locator('.lab-card').filter({ hasText: 'IPv4 và trạng thái interface' });
  await card.getByRole('button', { name: /Mở CLI Lab/ }).tap();
  await expect(page.getByRole('region', { name: 'Phòng thực hành mạng' })).toBeVisible();
  const skip = page
    .getByRole('region', { name: 'Hướng dẫn bắt đầu' })
    .getByRole('button', { name: 'Bỏ qua' });
  if (await skip.isVisible().catch(() => false)) await skip.tap();

  const overflow = () =>
    page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  expect(await overflow()).toBeLessThanOrEqual(1);

  await page.getByRole('button', { name: 'Mở khu vực terminal' }).tap();
  await page.getByRole('button', { name: 'Mở terminal R1' }).tap();
  const terminal = page.getByLabel('Cisco CLI terminal');
  await terminal.tap();
  const done = page.waitForResponse(
    (r) =>
      /\/lab-attempts\/[^/]+\/(actions|commands)$/.test(r.url()) && r.request().method() === 'POST'
  );
  await page.keyboard.type('enable');
  await page.keyboard.press('Enter');
  expect((await done).ok()).toBe(true);

  await page.getByRole('button', { name: 'Mở trợ lý trên điện thoại' }).tap();
  const start = page.getByRole('button', { name: 'Bắt đầu: Giải thích khái niệm' });
  await start.tap();
  const box = page.locator('form[aria-label="Gửi câu hỏi cho trợ lý"] textarea');
  await expect(box).toBeInViewport();
  await box.fill('Default gateway dùng để làm gì?');
  await page.getByRole('button', { name: 'Gửi câu hỏi' }).tap();
  await expect(page.getByText('A return route is needed').first()).toBeVisible({ timeout: 45000 });
  await expect(page.getByRole('button', { name: 'Gửi câu hỏi' })).toBeInViewport();
  expect(await overflow()).toBeLessThanOrEqual(1);
  expect(errors).toEqual([]);
});
