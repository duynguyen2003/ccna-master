const { createHash } = require('node:crypto');
const { parseCommand } = require('@ccna/shared/simulation/cliParser');
const { diagnose } = require('./diagnostics');
const VERSION = 'be05-observations-v2';
const id = (prefix, value) =>
  `${prefix}_${createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 24)}`;

const prefixOf = (mask) =>
  mask
    ? mask
        .split('.')
        .reduce((bits, octet) => bits + Number(octet).toString(2).replace(/0/g, '').length, 0)
    : null;
// A switch port is identified by its VLAN role; other ports by their IPv4 address/prefix.
function addressing(device, port) {
  if (device.deviceType !== 'SWITCH' || !port.switchportMode || port.ipAddress) {
    const prefix = prefixOf(port.subnetMask);
    return `IPv4 ${port.ipAddress ? `${port.ipAddress}${prefix === null ? '' : `/${prefix}`}` : 'chưa đặt'}`;
  }
  return port.switchportMode === 'access'
    ? `VLAN ${port.accessVlan ?? 'chưa đặt'}`
    : port.switchportMode;
}

// A path-dependent task (ping, route to a destination) is coached from the same SIM-01
// diagnosis a DIAGNOSE question would get for that path; unsupported results add nothing.
function taskDiagnostics(context, request) {
  const focus = context.taskFocus;
  if (request?.intent !== 'NEXT_STEP' || !focus?.probe || !focus.deviceId) return null;
  const result = diagnose(context, {
    intent: 'DIAGNOSE',
    selectedDeviceId: focus.deviceId,
    target: { ipv4: focus.probe.ipv4 },
  });
  return ['SUPPORTED_FINDING', 'HYPOTHESIS', 'NO_ISSUE_OBSERVED'].includes(result.status)
    ? result.facts
    : [];
}

// Snapshot observations and separately versioned, scoped SIM-01 conclusions.
function evidenceFor(context, request) {
  const facts = [];
  const add = (kind, reference, observation, extra = {}) => {
    if (facts.length === 64) return;
    facts.push({
      evidenceId: id('ev', [context.sourceRevision, kind, reference, observation]),
      kind,
      ...extra,
      sourceRevision: context.sourceRevision,
      observation,
      confidenceClass: 'OBSERVED',
      scope: 'snapshot-observation',
      provenance: { source: 'SNAPSHOT', reference, version: VERSION },
    });
  };
  for (const device of context.devices) {
    if (
      request?.intent === 'NEXT_STEP' &&
      context.taskFocus?.deviceId &&
      device.id !== context.taskFocus.deviceId
    )
      continue;
    for (const port of device.interfaces)
      add(
        'INTERFACE',
        `devices.${device.id}.interfaces.${port.name}`,
        `${device.id} ${port.name}: ${port.shutdown ? 'shutdown' : 'không shutdown'}; ${addressing(device, port)}.`,
        { deviceId: device.id, interface: port.name }
      );
    for (const route of device.routes)
      add(
        'ROUTE',
        `devices.${device.id}.routes.${id('r', [route.network, route.mask, route.nextHop, route.protocol])}`,
        `${device.id}: route ${route.network} mask ${route.mask}, next hop ${route.nextHop || 'trực tiếp'}, protocol ${route.protocol}.`,
        { deviceId: device.id }
      );
    for (const vlan of device.vlans)
      add(
        'VLAN',
        `devices.${device.id}.vlans.${vlan.vlanId}`,
        `${device.id}: VLAN ${vlan.vlanId}, tên ${vlan.name}.`,
        { deviceId: device.id }
      );
  }
  for (const link of context.links) {
    if (
      request?.intent === 'NEXT_STEP' &&
      context.taskFocus?.deviceId &&
      ![link.a.deviceId, link.b.deviceId].includes(context.taskFocus.deviceId)
    )
      continue;
    add('LINK', `links.${link.id}`, `Link ${link.id}: ${link.enabled ? 'đang nối' : 'đang ngắt'}.`);
  }
  const diagnostics = taskDiagnostics(context, request) || diagnose(context, request).facts;
  return [...facts.slice(0, 64 - diagnostics.length), ...diagnostics];
}

function commandsFor(context, request) {
  if (request?.intent === 'NEXT_STEP' && context.taskFocus) return context.taskFocus.commands;
  const commands = [];
  for (const device of context.devices) {
    if (device.deviceType === 'PC') continue;
    const candidates = [
      'show ip interface brief',
      device.deviceType === 'SWITCH' ? 'show vlan brief' : 'show ip route',
    ];
    for (const command of candidates) {
      const mode = 'PRIVILEGED_EXEC';
      const parsed = parseCommand(
        context.lab.commandProfile,
        { deviceType: device.deviceType, mode },
        command
      );
      if (
        parsed.kind !== 'command' ||
        (!parsed.handler.startsWith('show_') && !parsed.handler.startsWith('network_show_'))
      )
        throw new Error('AI_COMMAND_CATALOG_INVALID');
      if (commands.length < 32)
        commands.push({
          commandId: id('cmd', [context.lab.commandProfile, device.id, mode, command]),
          deviceId: device.id,
          mode,
          command,
        });
    }
  }
  return commands;
}
module.exports = { evidenceFor, commandsFor, VERSION };
