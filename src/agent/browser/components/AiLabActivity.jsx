import React, { useId, useLayoutEffect, useRef, useState } from 'react';
import AiIcon from './AiIcon.jsx';

const phaseLabels = {
  SENDING: 'Gửi câu hỏi',
  QUEUED: 'Đưa vào hàng đợi',
  RUNNING: 'Xử lý câu hỏi',
  PREPARING_CONTEXT: 'Chuẩn bị ngữ cảnh',
  ANALYZING: 'Phân tích',
  FINALIZING: 'Hoàn tất kết quả',
};

export default function AiLabActivity({ steps, working, visible, children }) {
  const contentId = useId();
  const viewport = useRef(null);
  const [open, setOpen] = useState(false);
  const expanded = working || open;
  // The live status above the list already shows the current step.
  const recorded = working ? steps.slice(0, -1) : steps;

  useLayoutEffect(() => {
    const node = viewport.current;
    if (!expanded || !node) return;
    const overflow = node.scrollHeight > node.clientHeight;
    node.dataset.fade = String(working && overflow);
    node.scrollTop = working ? node.scrollHeight : 0;
  }, [expanded, working, recorded.length]);

  return (
    <div
      className="ai-lab-activity"
      data-open={expanded}
      data-working={working}
      data-paused={!visible}
    >
      {working ? (
        <div className="ai-lab-activity-label">
          <span className="ai-lab-thinking-spinner" aria-hidden="true" />
          {children}
        </div>
      ) : (
        <>
          {children}
          <button
            type="button"
            className="ai-lab-activity-toggle"
            aria-expanded={expanded}
            aria-controls={contentId}
            onClick={() => setOpen(!open)}
          >
            <span className="ai-lab-activity-done" aria-hidden="true">
              <AiIcon name="check" size={14} />
            </span>
            <span>Đã kiểm tra ({steps.length} bước)</span>
            <span className="ai-lab-activity-chevron">
              <AiIcon name="chevronDown" size={14} />
            </span>
          </button>
        </>
      )}
      <div
        id={contentId}
        className="ai-lab-activity-fold"
        inert={expanded ? undefined : ''}
        aria-hidden={!expanded || undefined}
      >
        <div className="ai-lab-activity-clip">
          <ol
            className="ai-lab-activity-steps"
            role="list"
            aria-label="Các bước xử lý đã ghi nhận"
            ref={viewport}
            tabIndex={!working && expanded ? 0 : undefined}
          >
            {recorded.map(({ phase, deviceId }) => (
              <li key={phase + ':' + (deviceId ?? '')}>
                <span>
                  {phaseLabels[phase]}
                  {deviceId ? ' · ' + deviceId : ''}
                </span>
              </li>
            ))}
          </ol>
        </div>
      </div>
    </div>
  );
}
