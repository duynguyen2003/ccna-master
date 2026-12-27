const test = require('node:test');
const assert = require('node:assert/strict');
const engine = require('@ccna/shared/simulation/networkEngine');
const lab = require('@ccna/shared/labs/eigrp01');
const { taskFocusFor } = require('./taskCoaching');
const { captureSnapshot } = require('./snapshot');
const { projectContext } = require('./context');
const { evidenceFor } = require('./evidence');
const { verifyOutput } = require('./outputVerifier');
const { examples } = require('../contracts/ai-lab/v1/fixtures/build-cases.cjs');

const attempt = () => ({
  id: 'attempt-test',
  lab,
  definition: lab,
  deviceState: engine.initial(lab.initialState),
});
const request = (level) => ({
  intent: 'NEXT_STEP',
  taskId: 'eigrp-as-r2',
  selectedDeviceId: 'R2',
  requestedHintLevel: level,
});

test('task/device binding rejects a different router; diagnosis does not inherit task focus', () => {
  assert.throws(
    () => taskFocusFor(attempt(), { ...request(1), selectedDeviceId: 'R1' }, 1),
    /AI_INVALID_REQUEST/
  );
  assert.throws(
    () => taskFocusFor(attempt(), { ...request(1), taskId: 'invented' }, 1),
    /AI_INVALID_REQUEST/
  );
  assert.equal(taskFocusFor(attempt(), { ...request(1), intent: 'DIAGNOSE' }, 1), null);
});

test('three disclosure levels use frozen checks, no solution commands at level 1 or filled parameters at level 2', () => {
  const a = attempt();
  assert.deepEqual(taskFocusFor(a, request(1), 1).commands, []);
  const syntax = taskFocusFor(a, request(2), 2).commands;
  assert.equal(syntax[0].command, 'router eigrp <AS>');
  assert.equal(syntax[0].template, true);
  const full = taskFocusFor(a, request(3), 3);
  assert.equal(full.commands[0].command, 'router eigrp 1');
  assert.equal(full.commands[0].mode, 'GLOBAL_CONFIG');
  assert.equal(full.deviceId, 'R2');
  assert.match(full.verification, /R2.*AS 1/);
  assert.doesNotMatch(full.guidance, /delay|metric/);
  const custom = structuredClone(a);
  custom.definition.gradingSpec.checks.find((c) => c.id === request(3).taskId).asNumber = 7;
  assert.equal(taskFocusFor(custom, request(3), 3).commands[0].command, 'router eigrp 7');
});

test('all EIGRP tasks expose parser-backed commands at level 3 without mutating the attempt', () => {
  const a = attempt();
  const before = structuredClone(a);
  for (const check of lab.gradingSpec.checks) {
    const focus = taskFocusFor(
      a,
      { intent: 'NEXT_STEP', taskId: check.id, selectedDeviceId: check.deviceId },
      3
    );
    assert.ok(focus.commands.length, check.id);
    for (const command of focus.commands) assert.equal(command.deviceId, check.deviceId);
  }
  assert.deepEqual(a, before);
});

test('projection carries blocked progress and focused command ceiling; verifier rejects wrong device/topic', () => {
  // Real snapshot/projection plus the shared wire fixture bindings.
  const a = attempt();
  const snapshot = captureSnapshot(a, 'NEXT_STEP');
  snapshot.request = request(1);
  snapshot.taskFocus = taskFocusFor(a, snapshot.request, 1);
  const fixture = structuredClone(examples.analyze);
  assert.ok(fixture, 'shared analyze fixture');
  const prepared = projectContext({
    snapshot,
    sourceProvenance: 'LIVE_SNAPSHOT',
    sourceRevision: snapshot.sourceRevision,
    versions: { simulatorVersion: lab.initialState.simulatorVersion },
  });
  assert.equal(prepared.context.taskFocus.deviceId, 'R2');
  assert.deepEqual(prepared.allowedCommands, []);
  assert.ok(prepared.context.progress.some((p) => p.status === 'blocked'));
  const input = {
    ...fixture,
    ...prepared,
    policy: { ...fixture.policy, effectiveHintLevel: 1 },
    versions: { ...fixture.versions, simulatorVersion: lab.initialState.simulatorVersion },
  };
  input.facts = evidenceFor(input.context, input.request);
  const receipt = {
    contractVersion: input.contractVersion,
    requestId: input.requestId,
    callId: input.callId,
    contextHash: input.contextHash,
    leaseVersion: input.leaseVersion,
    versions: input.versions,
    outcome: 'RECEIVED',
    providerRequestId: null,
    finishReason: 'test',
    usage: { status: 'FINAL', inputTokens: 0, outputTokens: 0, reasoningTokens: 0 },
    output: {
      summary: 'Bắt đầu từ routing process trên R2.',
      claimType: 'INSUFFICIENT_CONTEXT',
      evidenceIds: [],
      nextSteps: [{ text: 'Chọn đúng AS cho routing process.' }],
      verification: 'AS dùng để làm gì?',
      hintLevel: 1,
    },
  };
  assert.equal(verifyOutput(input, receipt), true);
  // A PC may be named as the destination, but never as the place to act.
  const r1 = input.context.devices.find((device) => device.id === 'R1');
  input.context.devices.push({
    ...structuredClone(r1),
    id: 'PC9',
    hostname: 'PC9',
    deviceType: 'PC',
  });
  input.facts = evidenceFor(input.context, input.request);
  receipt.output.summary = 'R2 cần biết đường tới mạng của PC9.';
  assert.equal(verifyOutput(input, receipt), true);
  receipt.output.summary = 'Gói tin đi qua R1 trước khi tới mạng đích.';
  assert.equal(verifyOutput(input, receipt), true);
  receipt.output.nextSteps = [{ text: 'Kiểm tra kết nối tới địa chỉ của PC9.' }];
  assert.equal(verifyOutput(input, receipt), true);
  receipt.output.nextSteps = [{ text: 'Kiểm tra PC9 rồi quay lại.' }];
  assert.throws(() => verifyOutput(input, receipt), /AI_TASK_DEVICE_MISMATCH/);
  receipt.output.nextSteps = [{ text: 'Chọn đúng AS cho routing process.' }];
  receipt.output.summary = 'Đặt lại địa chỉ trên PC9.';
  assert.throws(() => verifyOutput(input, receipt), /AI_TASK_DEVICE_MISMATCH/);
  receipt.output.summary = 'Đọc trạng thái cổng trên R1.';
  assert.throws(() => verifyOutput(input, receipt), /AI_TASK_DEVICE_MISMATCH/);
  receipt.output.summary = 'Điều chỉnh delay và metric trên R2.';
  assert.throws(() => verifyOutput(input, receipt), /AI_TASK_TOPIC_MISMATCH/);
  // Internal ids never reach the learner, even inside otherwise valid prose.
  receipt.output.summary = 'Cổng trên R2 đang tắt theo ev_89d79a44be15a83b9aafd231.';
  assert.throws(() => verifyOutput(input, receipt), /AI_UNSAFE_OUTPUT/);
  receipt.output.summary = 'Bắt đầu từ routing process trên R2.';
  receipt.output.verification = 'Lệnh cmd_fe3eb8e6731fedd13e45c77e làm gì?';
  assert.throws(() => verifyOutput(input, receipt), /AI_UNSAFE_OUTPUT/);
  receipt.output.verification = 'AS dùng để làm gì?';
  receipt.output.summary = 'Bắt đầu từ routing process trên R2.';
  receipt.output.hintLevel = 2;
  assert.throws(() => verifyOutput(input, receipt));
});

test('foundation checks get readable titles and a hint ladder ending in a parser-backed command', () => {
  const checks = [
    { id: 'lan-a-up', type: 'interface_enabled', deviceId: 'R1', interface: 'GigabitEthernet0/0' },
    {
      id: 'lan-a-ip',
      type: 'interface_ip_equals',
      deviceId: 'R1',
      interface: 'GigabitEthernet0/0',
      expectedIp: '192.0.2.1',
      expectedMask: '255.255.255.0',
    },
    { id: 'v10', type: 'vlan_exists', deviceId: 'S2', vlanId: 10 },
    { id: 'v10-name', type: 'vlan_name_equals', deviceId: 'S2', vlanId: 10, expected: 'SALES' },
    {
      id: 'S2-mode',
      type: 'switchport_mode_equals',
      deviceId: 'S2',
      interface: 'GigabitEthernet0/1',
      expected: 'access',
    },
    {
      id: 'S2-access10',
      type: 'switchport_access_vlan_equals',
      deviceId: 'S2',
      interface: 'GigabitEthernet0/1',
      expected: '10',
    },
  ];
  const a = {
    simulatorVersion: '3.0.0',
    definition: { gradingSpec: { checks } },
    deviceState: {
      devices: {
        R1: { deviceType: 'ROUTER', simulatorVersion: '3.0.0' },
        S2: { deviceType: 'SWITCH', simulatorVersion: '3.0.0' },
      },
    },
  };
  const expected = {
    'lan-a-up': 'no shutdown',
    'lan-a-ip': 'ip address 192.0.2.1 255.255.255.0',
    v10: 'vlan 10',
    'v10-name': 'name SALES',
    'S2-mode': 'switchport mode access',
    'S2-access10': 'switchport access vlan 10',
  };
  for (const check of checks) {
    const ask = { intent: 'NEXT_STEP', taskId: check.id, selectedDeviceId: check.deviceId };
    const [one, two, three] = [1, 2, 3].map((level) => taskFocusFor(a, ask, level));
    assert.notEqual(one.title, check.id, check.id);
    assert.deepEqual(one.commands, [], check.id);
    // Level 1 and 2 text never carries the value the grader expects (switchport mode
    // is a two-way choice, both named on purpose).
    const values =
      check.type === 'switchport_mode_equals' ? [] : [check.expectedIp, check.expected];
    for (const value of values.filter(Boolean))
      assert.doesNotMatch(
        [one.title, one.guidance, one.verification, ...two.commands.map((c) => c.command)].join(
          ' '
        ),
        new RegExp(`\\b${value}\\b`),
        check.id
      );
    assert.ok(
      two.commands.every((c) => c.template),
      check.id
    );
    assert.equal(three.commands.at(-1).command, expected[check.id]);
  }
});

test('path tasks carry the SIM-01 diagnosis of their destination; the blamed device may be named', () => {
  const { labs } = require('../fixtures/labs/disc03');
  const ipv4 = labs.find((entry) => entry.id === 'AI-IPV4-01');
  const fault = ipv4.cases.find((entry) => entry.id === 'ipv4-04');
  const state = [...ipv4.goldenActions, ...fault.actions].reduce(
    (current, action) => engine.execute(current, action).state,
    engine.initial(ipv4.initialState)
  );
  const a = {
    id: 'attempt-path',
    simulatorVersion: ipv4.simulatorVersion,
    lab: ipv4,
    definition: ipv4,
    deviceState: state,
  };
  const ask = { intent: 'NEXT_STEP', taskId: 'forward-ping', selectedDeviceId: 'PC1' };
  const snapshot = captureSnapshot(a, 'NEXT_STEP');
  snapshot.request = ask;
  snapshot.taskFocus = taskFocusFor(a, ask, 1);
  assert.deepEqual(snapshot.taskFocus.probe, { ipv4: '198.51.100.10' });
  const prepared = projectContext({
    snapshot,
    sourceProvenance: 'LIVE_SNAPSHOT',
    sourceRevision: snapshot.sourceRevision,
    versions: { simulatorVersion: ipv4.simulatorVersion },
  });
  const blamed = evidenceFor(prepared.context, ask).filter(
    (fact) => fact.provenance.source === 'DIAGNOSTIC'
  );
  assert.ok(blamed.some((fact) => fact.deviceId === 'R1' && /shutdown/.test(fact.observation)));
  const fixture = structuredClone(examples.analyze);
  const input = {
    ...fixture,
    ...prepared,
    policy: { ...fixture.policy, effectiveHintLevel: 1 },
    versions: { ...fixture.versions, simulatorVersion: ipv4.simulatorVersion },
  };
  input.facts = evidenceFor(input.context, input.request);
  const receipt = {
    ...['contractVersion', 'requestId', 'callId', 'contextHash', 'leaseVersion', 'versions'].reduce(
      (out, key) => ({ ...out, [key]: input[key] }),
      {}
    ),
    outcome: 'RECEIVED',
    providerRequestId: null,
    finishReason: 'test',
    usage: { status: 'FINAL', inputTokens: 0, outputTokens: 0, reasoningTokens: 0 },
    output: {
      summary: 'Ping từ PC1 đang bị chặn ở một cổng trên đường đi.',
      claimType: 'INSUFFICIENT_CONTEXT',
      evidenceIds: [],
      nextSteps: [{ text: 'Xem trạng thái các cổng trên R1.' }],
      verification: 'Cổng tắt ảnh hưởng gì tới gói tin?',
      hintLevel: 1,
    },
  };
  assert.equal(verifyOutput(input, receipt), true);
  receipt.output.nextSteps = [{ text: 'Đặt lại địa chỉ trên PC2.' }];
  assert.throws(() => verifyOutput(input, receipt), /AI_TASK_DEVICE_MISMATCH/);
  receipt.output.nextSteps = [{ text: 'Dùng switchport mode trunk cho cổng.' }];
  assert.throws(() => verifyOutput(input, receipt), /AI_UNSAFE_OUTPUT/);
  // Tasks without a destination get no diagnosis.
  const plain = taskFocusFor(attempt(), request(1), 1);
  assert.equal(plain.probe, undefined);
  assert.match(plain.guidance, /mode/);
});
