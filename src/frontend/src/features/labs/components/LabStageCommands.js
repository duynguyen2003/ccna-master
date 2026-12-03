import React, { useId, useRef, useState } from 'react';
import { Copy, Check } from 'lucide-react';
import { normalizeSteps } from '@ccna/shared/labDefinition';
import useClipboard from '@ccna/agent-ui/clipboard';
import LabInlineCode from './LabInlineCode';

// The lab terminal pastes one draft line at a time, so each command copies alone.
function CommandLine({ command, device, onError, onCopied }) {
  const clipboard = useClipboard(command, onError, onCopied, 1500);
  const copied = clipboard.state === 'copied';
  return (
    <div className="lab-stage__line">
      <pre tabIndex={0}>
        <code>{command}</code>
      </pre>
      <button
        type="button"
        aria-label={`${copied ? 'Đã chép' : 'Chép'} lệnh ${device} ${command}`}
        aria-busy={clipboard.state === 'pending'}
        onClick={clipboard.copy}
      >
        {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
        {copied ? 'Đã chép' : 'Sao chép'}
      </button>
      <span role="status" className="lab-objectives-sr-only">
        {clipboard.status}
      </span>
    </div>
  );
}

function Stage({ stage, onError, onCopied }) {
  const [selectedDevice, setSelectedDevice] = useState(null);
  const tabs = useRef([]);
  const id = useId();
  const grouped = new Map();
  stage.commands.forEach(({ deviceId, command }) => {
    const device = deviceId || 'CLI';
    if (!grouped.has(device)) grouped.set(device, []);
    grouped.get(device).push(command);
  });
  const devices = [...grouped.keys()];
  const active = grouped.has(selectedDevice) ? selectedDevice : devices[0];
  const activeIndex = devices.indexOf(active);
  return (
    <details className="lab-stage">
      <summary>{stage.title}</summary>
      <div className="lab-stage__body">
        {stage.note && (
          <p>
            <LabInlineCode text={stage.note} />
          </p>
        )}
        {devices.length > 1 && (
          <div className="lab-stage__tabs" role="tablist" aria-label={`Thiết bị · ${stage.title}`}>
            {devices.map((device, index) => (
              <button
                key={device}
                ref={(node) => {
                  tabs.current[index] = node;
                }}
                type="button"
                role="tab"
                id={`${id}-tab-${index}`}
                aria-selected={active === device}
                aria-controls={`${id}-commands`}
                tabIndex={active === device ? 0 : -1}
                onClick={() => setSelectedDevice(device)}
                onKeyDown={(event) => {
                  const next =
                    event.key === 'Home'
                      ? 0
                      : event.key === 'End'
                        ? devices.length - 1
                        : event.key === 'ArrowRight'
                          ? (index + 1) % devices.length
                          : event.key === 'ArrowLeft'
                            ? (index + devices.length - 1) % devices.length
                            : null;
                  if (next === null) return;
                  event.preventDefault();
                  setSelectedDevice(devices[next]);
                  tabs.current[next]?.focus();
                }}
              >
                {device}
              </button>
            ))}
          </div>
        )}
        {devices.length > 0 && (
          <div
            className="lab-stage__code"
            id={`${id}-commands`}
            role={devices.length > 1 ? 'tabpanel' : 'group'}
            aria-labelledby={devices.length > 1 ? `${id}-tab-${activeIndex}` : undefined}
            aria-label={devices.length === 1 ? `Lệnh ${active}` : undefined}
          >
            <header>
              <span>{active}</span>
            </header>
            {grouped.get(active).map((command, index) => (
              <CommandLine
                key={`${active}:${index}`}
                command={command}
                device={active}
                onError={onError}
                onCopied={onCopied}
              />
            ))}
          </div>
        )}
      </div>
    </details>
  );
}

export default function LabStageCommands({ steps, onError, onCopied }) {
  const stages = normalizeSteps(steps);
  if (!stages.length) return null;
  return (
    <details className="lab-stages">
      <summary>
        <h3>Các giai đoạn và lệnh mẫu</h3>
        <span>{stages.length} giai đoạn</span>
      </summary>
      <div>
        {stages.map((stage, index) => (
          <Stage key={stage.id || index} stage={stage} onError={onError} onCopied={onCopied} />
        ))}
      </div>
    </details>
  );
}
