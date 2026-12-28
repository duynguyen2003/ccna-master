// QA-02 browser journey on the real stack (see stack.cjs). One long test on purpose: the
// steps share one database and the backend allows 10 sign-ins per 15 minutes per address.
const { test, expect } = require('@playwright/test');
const { control, person, waitUntil } = require('./helpers.cjs');

const A_QUESTION = 'Vì sao gói trả lời cần đường về?';
const A_PRIVATE = 'Câu hỏi riêng của học viên A về đường về';
const FAKE_ANSWER = 'A return route is needed';
const GOLDEN = [
  'enable',
  'configure terminal',
  'interface GigabitEthernet0/0',
  'ip address 192.0.2.1 255.255.255.0',
  'no shutdown',
  'exit',
  'interface GigabitEthernet0/1',
  'ip address 198.51.100.1 255.255.255.0',
  'no shutdown',
  'end',
  'copy running-config startup-config',
];

async function register(page, who) {
  await page.goto('/register');
  await page.locator('#register-fullname').fill(who.fullName);
  await page.locator('#register-email').fill(who.email);
  await page.locator('#register-password').fill(who.password);
  await page.locator('#register-confirm').fill(who.password);
  await page.locator('form button[type="submit"]').click();
  await expect(page).toHaveURL(/\/login/);
}

async function login(page, who) {
  if (!/\/login/.test(page.url())) await page.goto('/login');
  await page.locator('#login-email').fill(who.email);
  await page.locator('#login-password').fill(who.password);
  await page.locator('form button[type="submit"]').click();
  await expect(page).not.toHaveURL(/\/login/);
  await expect.poll(() => page.evaluate(() => localStorage.getItem('accessToken'))).toBeTruthy();
}

async function logout(page) {
  await page.goto('/roadmap');
  await page.getByRole('button', { name: 'Menu người dùng' }).click();
  await page.getByRole('button', { name: 'Đăng xuất' }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('accessToken'))).toBeNull();
}

async function openLab(page, title) {
  await page.goto('/labs');
  const card = page.locator('.lab-card, article, li').filter({ hasText: title }).first();
  await card.getByRole('button', { name: /Mở CLI Lab/ }).click();
  await expect(page).toHaveURL(/\/labs\/\d+$/);
  await expect(page.getByRole('region', { name: 'Phòng thực hành mạng' })).toBeVisible();
  await dismissTour(page);
}

async function skipTourForGood(context) {
  await context.addInitScript(() =>
    localStorage.setItem(
      'ccna.cli-lab.onboarding.v1',
      JSON.stringify({ dismissed: true, updatedAt: Date.now() })
    )
  );
}

async function dismissTour(page) {
  const skip = page
    .getByRole('region', { name: 'Hướng dẫn bắt đầu' })
    .getByRole('button', { name: 'Bỏ qua' });
  if (await skip.isVisible().catch(() => false)) await skip.click();
}

async function openAssistant(page) {
  const tab = page.getByRole('button', { name: 'Mở tab Trợ lý AI' });
  if ((await tab.getAttribute('aria-pressed')) !== 'true') await tab.click();
  await expect(page.getByRole('log', { name: 'Lịch sử trợ lý AI' })).toBeVisible();
}

async function ask(page, text) {
  await openAssistant(page);
  const start = page.getByRole('button', { name: 'Bắt đầu: Giải thích khái niệm' });
  if (await start.isVisible().catch(() => false)) await start.click();
  const box = page.locator('form[aria-label="Gửi câu hỏi cho trợ lý"] textarea');
  await box.fill(text);
  const sent = page.waitForResponse(
    (r) => /\/ai\/requests$/.test(r.url()) && r.request().method() === 'POST'
  );
  await box.press('Enter');
  expect((await sent).status()).toBe(202);
}

async function typeCommands(page, deviceId, commands) {
  await page.getByRole('button', { name: `Mở terminal ${deviceId}` }).click();
  const terminal = page.getByLabel('Cisco CLI terminal');
  for (const command of commands) {
    await terminal.click();
    const done = page.waitForResponse(
      (r) =>
        /\/lab-attempts\/[^/]+\/(actions|commands)$/.test(r.url()) &&
        r.request().method() === 'POST'
    );
    await page.keyboard.type(command);
    await page.keyboard.press('Enter');
    expect((await done).ok(), command).toBe(true);
  }
}

const storageText = (page) =>
  page.evaluate(() =>
    JSON.stringify([
      Object.entries(localStorage),
      Object.entries(sessionStorage),
      document.body.innerText,
    ])
  );

test('register, learn, lab, AI, fix, submit, review, reload, switch account, offline', async ({
  page,
  context,
}) => {
  await skipTourForGood(context);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const a = person('ui-a');
  const b = person('ui-b');
  const { labId } = await control('/health');
  const labTitle = 'IPv4 và trạng thái interface';
  let attemptA;
  let vendorBefore;

  await test.step('A registers, logs in and opens the course', async () => {
    await register(page, a);
    await login(page, a);
    await page.goto('/roadmap');
    await expect(page.getByText('QA-02 Nhập môn mạng').first()).toBeVisible();
    await page.goto('/course/qa02-c1');
    await expect(page.getByText('QA-02 Nhập môn mạng').first()).toBeVisible();
  });

  await test.step('A opens the CLI lab from the lab list', async () => {
    await openLab(page, labTitle);
    expect(page.url()).toMatch(new RegExp(`/labs/${labId}$`));
  });

  await test.step('A asks; while the answer is on its way the terminal keeps working', async () => {
    // The fake vendor holds the answer back. A queued question with no worker expires after
    // 10 s by design (GATE-01 §4.2), so the wait here is a running request, not a paused worker.
    vendorBefore = (await control('/vendor/stats')).generateContent;
    await control('/vendor/delay/12000', 'POST');
    await ask(page, A_QUESTION);
    await expect(page.getByRole('button', { name: 'Hủy yêu cầu' })).toBeVisible();
    await typeCommands(page, 'R1', GOLDEN.slice(0, 5));
    const rows = await control('/db/requests');
    attemptA = rows.at(-1).attemptId;
    expect(['QUEUED', 'RUNNING']).toContain(rows.at(-1).status);
  });

  await test.step('the waiting question survives a reload', async () => {
    await page.reload();
    await expect(page.getByRole('region', { name: 'Phòng thực hành mạng' })).toBeVisible();
    await openAssistant(page);
    await expect(page.getByText(A_QUESTION).first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Hủy yêu cầu' })).toBeVisible();
  });

  await test.step('the answer arrives through the Python service, once', async () => {
    await expect(page.getByText(FAKE_ANSWER).first()).toBeVisible({ timeout: 45000 });
    // The lab changed after the question, so the answer is marked as based on older state.
    await expect(
      page.getByRole('note').filter({ hasText: 'Dựa trên cấu hình' }).first()
    ).toBeVisible();
    const stats = await control('/vendor/stats');
    expect(stats.generateContent - vendorBefore).toBe(1);
    await control('/vendor/delay/0', 'POST');
  });

  await test.step('offline: the panel says so, the draft stays, and it recovers', async () => {
    const box = page.locator('form[aria-label="Gửi câu hỏi cho trợ lý"] textarea');
    await box.fill('Bản nháp lúc mất mạng');
    await context.setOffline(true);
    await expect(page.getByText(/Mất kết nối\. Terminal vẫn chạy/)).toBeVisible();
    await expect(page.getByRole('button', { name: 'Gửi câu hỏi' })).toBeDisabled();
    await expect(box).toHaveValue('Bản nháp lúc mất mạng');
    await context.setOffline(false);
    await expect(page.getByText(/Mất kết nối\. Terminal vẫn chạy/)).toBeHidden();
    await expect(box).toHaveValue('Bản nháp lúc mất mạng');
    await expect(page.getByRole('button', { name: 'Gửi câu hỏi' })).toBeEnabled();
    await box.fill('');
  });

  await test.step('A asks again, logs out before the answer, B logs in (T-AUTH-06)', async () => {
    await control('/vendor/delay/15000', 'POST');
    await ask(page, A_PRIVATE);
    await logout(page);
    await register(page, b);
    await login(page, b);
    await openLab(page, labTitle);
    // Logging out ends A's session, so the answer still on its way is settled without being
    // delivered (REVOKED, quota and reserved cost returned). Either way B must see nothing of A.
    const late = await waitUntil(
      async () => {
        const rows = (await control('/db/requests')).filter((r) => r.attemptId === attemptA);
        const last = rows.at(-1);
        return rows.length === 2 && !['QUEUED', 'RUNNING'].includes(last.status) && last;
      },
      { timeout: 45000, message: "A's late answer" }
    );
    expect(['REVOKED', 'COMPLETED']).toContain(late.status);
    await control('/vendor/delay/0', 'POST');
    await openAssistant(page);
    await page.waitForTimeout(3000);
    const seen = await storageText(page);
    expect(seen).not.toContain(A_QUESTION);
    expect(seen).not.toContain(A_PRIVATE);
    expect(seen).not.toContain(FAKE_ANSWER);
    expect(seen).not.toContain(attemptA);
    await expect(page.getByRole('button', { name: 'Bắt đầu: Giải thích khái niệm' })).toBeVisible();
    // B opening A's session by address gets nothing either.
    const peek = await page.evaluate(
      async ([id]) =>
        (
          await fetch(`http://localhost:5000/api/lab-attempts/${id}`, {
            headers: { Authorization: `Bearer ${localStorage.getItem('accessToken')}` },
          })
        ).status,
      [attemptA]
    );
    expect(peek).toBe(404);
    await logout(page);
  });

  await test.step('A comes back, sees own history, finishes, submits and reviews', async () => {
    await login(page, a);
    await openLab(page, labTitle);
    await openAssistant(page);
    await expect(page.getByText(A_QUESTION).first()).toBeVisible();
    await expect(page.getByText(FAKE_ANSWER).first()).toBeVisible();
    await typeCommands(page, 'R1', GOLDEN.slice(5));
    const before = await control('/vendor/stats');
    const graded = page.waitForResponse(
      (r) => /\/submit$/.test(r.url()) && r.request().method() === 'POST'
    );
    await page.getByRole('button', { name: 'Chấm bài' }).click();
    expect((await graded).ok()).toBe(true);
    await expect(page.getByText('Cấu hình đã đạt yêu cầu.').first()).toBeVisible();
    await page.getByRole('button', { name: /^Mục tiêu/ }).click();
    const explained = page.waitForResponse(
      (r) => /\/explain$/.test(r.url()) && r.request().method() === 'POST'
    );
    await page.getByRole('button', { name: 'Giải thích kết quả' }).click();
    expect((await explained).ok()).toBe(true);
    await expect(page.getByText('Giải thích từ kết quả chấm').first()).toBeVisible();
    // Explaining a grade never calls the model.
    expect((await control('/vendor/stats')).generateContent).toBe(before.generateContent);
  });

  await test.step('review an earlier step read-only, without sending live context', async () => {
    let asked = 0;
    page.on('request', (r) => {
      if (/\/ai\/requests$/.test(r.url()) && r.method() === 'POST') asked++;
    });
    await page.getByRole('button', { name: /Lịch sử thao tác/ }).click();
    const history = page.getByRole('region', { name: 'Xem lại thao tác' });
    await history.getByLabel('Thao tác xem lại').fill('3');
    await history.getByRole('button', { name: 'Xem trạng thái' }).click();
    await expect(page.getByText('Đang xem lại · chỉ đọc')).toBeVisible();
    await expect(page.locator('form[aria-label="Gửi câu hỏi cho trợ lý"]')).toHaveCount(0);
    await history.getByRole('button', { name: 'Quay lại hiện tại' }).click();
    await expect(page.getByText('Đang xem lại · chỉ đọc')).toBeHidden();
    expect(asked).toBe(0);
  });

  await test.step('after a reload the graded session and its history are still A’s', async () => {
    // Re-entering a passed lab starts a new practice session (labPolicy.canPractice), so the
    // graded session is read back by id: still PASSED, history intact, owned by A.
    await page.reload();
    await expect(page.getByRole('region', { name: 'Phòng thực hành mạng' })).toBeVisible();
    const graded = await page.evaluate(
      async ([id]) => {
        const headers = {
          Authorization: `Bearer ${localStorage.getItem('accessToken')}`,
          'X-AI-Contract-Version': '1.0.0',
        };
        const attempt = await fetch(`http://localhost:5000/api/lab-attempts/${id}`, { headers });
        const history = await fetch(`http://localhost:5000/api/lab-attempts/${id}/ai/messages`, {
          headers,
        });
        return {
          status: attempt.status,
          body: await attempt.json(),
          historyStatus: history.status,
          history: await history.text(),
        };
      },
      [attemptA]
    );
    expect(graded.status).toBe(200);
    expect(graded.body.data.status).toBe('PASSED');
    expect(graded.body.data.isOwner).toBe(true);
    expect(graded.historyStatus).toBe(200);
    expect(graded.history).toContain(A_QUESTION);
    await logout(page);
  });

  expect(errors).toEqual([]);
});
