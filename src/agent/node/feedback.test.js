const test = require('node:test');
const assert = require('node:assert/strict');
const { gradeAttempt } = require('@ccna/shared/simulation/gradingEngine');
const { explainFeedback, failureMessage } = require('./feedback');

const graded = (checks) => ({ score: 40, checks });

test('explanation is deterministic, labelled as grader output and never a model answer', () => {
  const feedback = graded([
    { id: 'r1-ip', passed: true, message: 'Đạt yêu cầu: r1-ip' },
    {
      id: 'route',
      passed: false,
      message: 'Thiếu đường về mạng LAN2.',
      hint: 'Xem show ip route.',
    },
  ]);
  const first = explainFeedback(feedback);
  assert.deepEqual(explainFeedback(feedback), first);
  assert.equal(first.provider, 'deterministic');
  assert.equal(first.source, 'grader-feedback');
  assert.equal('model' in first, false);
  assert.match(first.explanation, /^Kết quả chấm: đạt 1\/2 yêu cầu, 40\/100 điểm\./);
  assert.match(first.explanation, /- Thiếu đường về mạng LAN2\. Gợi ý: Xem show ip route\./);
  assert.doesNotMatch(first.explanation, /\bAI\b|Gemini/);
});

test('default grader messages and hidden fields never leak the expected answer', () => {
  // Real grader output: the default failure message embeds expected and actual values.
  const result = gradeAttempt(
    { devices: { R1: { hostname: 'R1', interfaces: { 'Gi0/0': { ipAddress: '10.9.8.1' } } } } },
    {
      checks: [
        {
          id: 'r1-hostname',
          type: 'hostname_equals',
          deviceId: 'R1',
          expected: 'SECRET-HOST-42',
          points: 10,
        },
      ],
    }
  );
  assert.match(result.checks[0].message, /Mong đợi/);
  const { explanation } = explainFeedback(result);
  assert.doesNotMatch(explanation, /SECRET-HOST-42|Mong đợi|hiện tại/);
  assert.match(explanation, /Chưa đạt yêu cầu "r1-hostname"\./);

  const tampered = explainFeedback(
    graded([{ id: 'x', passed: false, expected: 'HIDDEN-EXPECTED', actual: 'HIDDEN-ACTUAL' }])
  );
  assert.doesNotMatch(tampered.explanation, /HIDDEN-/);
});

test('author messages are redacted, capped and blocked checks are summarised', () => {
  const many = Array.from({ length: 8 }, (_, i) => ({
    id: `c${i}`,
    passed: false,
    message: `Lỗi ${i} token=abc123 contact admin@example.com`,
  }));
  const { explanation } = explainFeedback(
    graded([
      ...many,
      { id: 'b', passed: false, status: 'blocked', message: 'Cần hoàn thành trước: c0.' },
    ])
  );
  assert.doesNotMatch(explanation, /abc123|admin@example\.com/);
  assert.match(explanation, /token=\[REDACTED\]/);
  assert.equal((explanation.match(/^- Lỗi/gm) || []).length, 5);
  assert.match(explanation, /Và 3 yêu cầu khác chưa đạt\./);
  assert.match(explanation, /1 yêu cầu chưa được chấm/);
  assert.equal(failureMessage({ message: 'x'.repeat(900) }).length, 300);
});

test('all-passed and empty feedback still produce readable text without provider calls', () => {
  const original = global.fetch;
  global.fetch = () => assert.fail('explanations must not call a provider');
  try {
    assert.match(
      explainFeedback(graded([{ id: 'a', passed: true }])).explanation,
      /Tất cả yêu cầu đã đạt/
    );
    assert.match(explainFeedback({}).explanation, /Chưa có yêu cầu nào được chấm/);
  } finally {
    global.fetch = original;
  }
});
