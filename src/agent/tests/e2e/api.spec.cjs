// QA-02 HTTP part: the same backend, database, worker and Python service the browser uses.
// Proves at the API that one learner's lab session, questions and answers never reach another.
const { test, expect } = require('@playwright/test');
const { randomUUID } = require('node:crypto');
const { API, CONTRACT, control, person, waitUntil } = require('./helpers.cjs');

test.describe.configure({ mode: 'serial' });

async function account(request, who) {
  const register = await request.post(`${API}/auth/register`, { data: who });
  expect(register.status()).toBe(201);
  const login = await request.post(`${API}/auth/login`, {
    data: { email: who.email, password: who.password },
  });
  expect(login.status()).toBe(200);
  const body = await login.json();
  return {
    token: body.accessToken,
    id: body.user.id,
    headers: { Authorization: `Bearer ${body.accessToken}` },
  };
}

const ai = (attemptId, path = '') => `${API}/lab-attempts/${attemptId}/ai${path}`;
const aiHeaders = (user) => ({ ...user.headers, 'X-AI-Contract-Version': CONTRACT });

let a;
let b;
let attemptA;
let requestA;

test('two learners register, log in and start their own lab session', async ({ request }) => {
  const { labId } = await control('/health');
  a = await account(request, person('api-a'));
  b = await account(request, person('api-b'));
  const startA = await request.post(`${API}/lab-attempts/labs/${labId}/start`, {
    headers: a.headers,
  });
  expect(startA.status()).toBe(201);
  attemptA = (await startA.json()).data;
  expect(attemptA.isOwner).toBe(true);
  const startB = await request.post(`${API}/lab-attempts/labs/${labId}/start`, {
    headers: b.headers,
  });
  expect(startB.status()).toBe(201);
  expect((await startB.json()).data.id).not.toBe(attemptA.id);
});

test('a queued question survives, then one real HTTP round trip answers it', async ({
  request,
}) => {
  const before = await control('/vendor/stats');
  await control('/worker/pause', 'POST');
  const caps = await request.get(ai(attemptA.id, '/capabilities'), { headers: aiHeaders(a) });
  expect(caps.status()).toBe(200);
  const capabilities = (await caps.json()).data;
  const create = await request.post(ai(attemptA.id, '/requests'), {
    headers: aiHeaders(a),
    data: {
      contractVersion: CONTRACT,
      clientRequestId: randomUUID(),
      intent: 'EXPLAIN_CONCEPT',
      message: 'Vì sao gói trả lời cần đường về?',
      expectedRevision: attemptA.state.revision ?? 0,
      conversationEpoch: capabilities.conversationEpoch,
      recoveryEpoch: capabilities.recoveryEpoch,
    },
  });
  expect(create.status(), await create.text()).toBe(202);
  requestA = (await create.json()).data;
  expect(requestA.status).toBe('QUEUED');

  // Learner B cannot see or use A's session in any way, even with an old members value.
  await control(`/db/legacy-member?attempt=${attemptA.id}&user=${b.id}`, 'POST');
  for (const url of [
    `${API}/lab-attempts/${attemptA.id}`,
    ai(attemptA.id, `/requests/${requestA.requestId}`),
    ai(attemptA.id, '/messages'),
    ai(attemptA.id, '/capabilities'),
  ]) {
    const peek = await request.get(url, { headers: aiHeaders(b) });
    expect(peek.status(), url).toBe(404);
    expect(await peek.text()).not.toContain('gói trả lời');
  }
  const intrude = await request.post(ai(attemptA.id, '/requests'), {
    headers: aiHeaders(b),
    data: {
      contractVersion: CONTRACT,
      clientRequestId: randomUUID(),
      intent: 'EXPLAIN_CONCEPT',
      message: 'Đọc phiên của người khác',
      expectedRevision: 0,
      conversationEpoch: 0,
      recoveryEpoch: capabilities.recoveryEpoch,
    },
  });
  expect(intrude.status()).toBe(404);
  const command = await request.post(`${API}/lab-attempts/${attemptA.id}/commands`, {
    headers: b.headers,
    data: { command: 'enable', expectedRevision: 0, deviceId: 'R1' },
  });
  expect(command.status()).toBe(404);

  await control('/worker/resume', 'POST');
  const done = await waitUntil(
    async () => {
      const read = await request.get(ai(attemptA.id, `/requests/${requestA.requestId}`), {
        headers: aiHeaders(a),
      });
      const body = (await read.json()).data;
      return ['COMPLETED', 'FAILED', 'EXPIRED', 'REVOKED'].includes(body.status) && body;
    },
    { timeout: 45000, message: 'AI answer' }
  );
  expect(done.status).toBe('COMPLETED');
  expect(done.result).toBeTruthy();
  const after = await control('/vendor/stats');
  expect(after.generateContent - before.generateContent).toBe(1);

  const history = await request.get(ai(attemptA.id, '/messages'), { headers: aiHeaders(a) });
  expect(history.status()).toBe(200);
  expect(JSON.stringify(await history.json())).toContain('Vì sao gói trả lời cần đường về?');
  const peekAfter = await request.get(ai(attemptA.id, '/messages'), { headers: aiHeaders(b) });
  expect(peekAfter.status()).toBe(404);
});

test('a slow answer keeps running past the 10 s queue limit and still lands once', async ({
  request,
}) => {
  const before = await control('/vendor/stats');
  await control('/vendor/delay/12000', 'POST');
  try {
    const caps = (
      await (await request.get(ai(attemptA.id, '/capabilities'), { headers: aiHeaders(a) })).json()
    ).data;
    const attempt = (
      await (await request.get(`${API}/lab-attempts/${attemptA.id}`, { headers: a.headers })).json()
    ).data;
    const create = await request.post(ai(attemptA.id, '/requests'), {
      headers: aiHeaders(a),
      data: {
        contractVersion: CONTRACT,
        clientRequestId: randomUUID(),
        intent: 'EXPLAIN_CONCEPT',
        message: 'Default gateway dùng để làm gì?',
        expectedRevision: attempt.state.revision ?? 0,
        conversationEpoch: caps.conversationEpoch,
        recoveryEpoch: caps.recoveryEpoch,
      },
    });
    expect(create.status(), await create.text()).toBe(202);
    const id = (await create.json()).data.requestId;
    const read = async () =>
      (
        await (
          await request.get(ai(attemptA.id, `/requests/${id}`), { headers: aiHeaders(a) })
        ).json()
      ).data;
    await new Promise((resolve) => setTimeout(resolve, 11000));
    expect((await read()).status).toBe('RUNNING');
    const done = await waitUntil(
      async () => {
        const body = await read();
        return body.status !== 'RUNNING' && body.status !== 'QUEUED' && body;
      },
      { timeout: 30000, message: 'slow answer' }
    );
    expect(done.status).toBe('COMPLETED');
    const after = await control('/vendor/stats');
    expect(after.generateContent - before.generateContent).toBe(1);
  } finally {
    await control('/vendor/delay/0', 'POST');
  }
});
