const { randomUUID } = require('node:crypto');

const API = 'http://localhost:5000/api';
const CONTROL = 'http://127.0.0.1:5099';
const CONTRACT = '1.0.0';
const PASSWORD = 'Qa02-Passw0rd!';

const control = async (path, method = 'GET') => {
  const response = await fetch(`${CONTROL}${path}`, { method });
  if (!response.ok) throw new Error(`control ${path} ${response.status}`);
  return response.json();
};

const person = (tag) => ({
  fullName: `Học viên ${tag}`,
  email: `qa02-${tag}-${randomUUID().slice(0, 8)}@example.invalid`,
  password: PASSWORD,
});

async function waitUntil(check, { timeout = 30000, interval = 250, message = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    last = await check();
    if (last) return last;
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
  throw new Error(`Timed out waiting for ${message}`);
}

module.exports = { API, CONTROL, CONTRACT, PASSWORD, control, person, waitUntil };
