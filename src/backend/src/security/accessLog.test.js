const { test } = require('node:test');
const assert = require('node:assert/strict');
const { accessLogEntry } = require('./accessLog');

const request = (path) => ({
  method: 'GET',
  path,
  ip: '203.0.113.9',
  get: (name) => (name === 'user-agent' ? 'TestBrowser/1.0' : undefined),
});

test('AI assistant requests log the route shape only, without ids, IP or browser', () => {
  const entry = accessLogEntry(
    request(
      '/api/lab-attempts/0f8fad5b-d9cb-469f-a165-70867728950e/ai/conversations/7c9e6679-7425-40de-944b-e07fc1f90ae7'
    ),
    200,
    12,
    new Date('2026-12-28T00:00:00Z')
  );
  assert.deepEqual(entry, {
    timestamp: '2026-12-28T00:00:00.000Z',
    method: 'GET',
    statusCode: 200,
    duration: '12ms',
    path: '/api/lab-attempts/:id/ai/conversations/:id',
  });
  assert.equal(JSON.stringify(entry).includes('203.0.113.9'), false);
});

test('mounted routers and query strings do not leak ids', () => {
  const entry = accessLogEntry(
    {
      ...request('/messages'),
      originalUrl:
        '/api/lab-attempts/0f8fad5b-d9cb-469f-a165-70867728950e/ai/messages?cursor=SECRET_CURSOR',
    },
    200,
    3
  );
  assert.equal(entry.path, '/api/lab-attempts/:id/ai/messages');
});

test('other requests keep the existing fields', () => {
  const entry = accessLogEntry(request('/api/learning/courses'), 200, 5);
  assert.equal(entry.path, '/api/learning/courses');
  assert.equal(entry.ip, '203.0.113.9');
  assert.equal(entry.userAgent, 'TestBrowser/1.0');
});
