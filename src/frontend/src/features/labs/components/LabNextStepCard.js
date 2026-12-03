import React from 'react';
import { Sparkles } from 'lucide-react';
import LabInlineCode from './LabInlineCode';

export default function LabNextStepCard({
  task,
  hintText,
  hintOpen,
  onToggleHint,
  onSelect,
  onUnlockHint,
  editable,
  isPreview,
  assistantEnabled,
  onAskAssistant,
}) {
  return (
    <section className="lab-next-step" aria-label="Việc tiếp theo">
      <header className="lab-next-step__header">
        <div>
          <span className="lab-next-step__label">Việc tiếp theo</span>
          {task?.deviceId && (
            <button
              type="button"
              className="lab-device-pill"
              onClick={() => onSelect(task)}
              aria-label={`Chuyển đến ${task.deviceId}`}
            >
              {task.deviceId}
            </button>
          )}
        </div>
        <button
          type="button"
          className="lab-next-step__toggle"
          onClick={onToggleHint}
          aria-expanded={hintOpen}
        >
          {hintOpen ? 'Ẩn gợi ý' : 'Xem gợi ý'}
        </button>
      </header>
      <div className="lab-next-step__body" role="status">
        <h3>{task?.title || 'Các mục tiêu hiện tại đã hoàn thành'}</h3>
        {hintOpen && (
          <div className="lab-next-step__description">
            {task?.hintCount ? (
              <>
                {(task.hints || []).map((hint, index) => (
                  <p key={index}>
                    <LabInlineCode text={hint} />
                  </p>
                ))}
                {(task.hints?.length || 0) < task.hintCount && (
                  <button
                    type="button"
                    className="lab-next-step__unlock"
                    disabled={!editable}
                    onClick={onUnlockHint}
                  >
                    Mở gợi ý {(task.hints?.length || 0) + 1}/{task.hintCount}
                  </button>
                )}
              </>
            ) : (
              <p>
                <LabInlineCode text={task?.hint || hintText} />
              </p>
            )}
          </div>
        )}
      </div>
      {hintOpen && !isPreview && (
        <footer className="lab-next-step__footer">
          <button type="button" disabled={!assistantEnabled} onClick={onAskAssistant}>
            <Sparkles size={14} aria-hidden="true" /> Hỏi trợ lý
          </button>
        </footer>
      )}
    </section>
  );
}
