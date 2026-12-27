/* global globalThis */
import React, { useState } from 'react';
import AiIcon from './AiIcon.jsx';
import DroidAvatar from './DroidAvatar.jsx';
import useClipboard, { COPY_ERROR } from '../hooks/useClipboard.js';

const claims = {
  SUPPORTED_FINDING: 'Có căn cứ',
  HYPOTHESIS: 'Gợi ý tham khảo',
  NO_ISSUE_OBSERVED: 'Chưa thấy lỗi trong phép kiểm tra',
  INSUFFICIENT_CONTEXT: 'Thiếu dữ liệu',
  UNSUPPORTED: 'Chưa hỗ trợ',
};
const intentLabels = {
  NEXT_STEP: 'Gợi ý bước tiếp theo',
  DIAGNOSE: 'Phân tích kết nối',
  EXPLAIN_CONCEPT: 'Giải thích khái niệm',
  LAB_REVIEW: 'Giải thích kết quả chấm',
};
const modeLabels = {
  USER_EXEC: 'EXEC',
  PRIVILEGED_EXEC: 'EXEC đặc quyền',
  GLOBAL_CONFIG: 'Cấu hình chung',
  INTERFACE_CONFIG: 'Cấu hình cổng',
  ROUTER_CONFIG: 'Cấu hình định tuyến',
};
const reasons = [
  ['TOO_VAGUE', 'Chưa rõ cách làm'],
  ['WRONG_FACT', 'Thông tin chưa đúng'],
  ['WRONG_DEVICE', 'Nhầm thiết bị'],
  ['UNSUPPORTED_COMMAND', 'Lệnh chưa hỗ trợ'],
  ['TOO_MUCH_SOLUTION', 'Lộ quá nhiều lời giải'],
  ['STALE', 'Cấu hình đã cũ'],
  ['SLOW', 'Phản hồi chậm'],
  ['OTHER', 'Lý do khác'],
];

const clock = (value) => {
  const date = value ? new Date(value) : null;
  return date && !Number.isNaN(+date)
    ? date.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })
    : null;
};

// Revisions count every accepted lab action, so this is a count of actions,
// not of configuration edits.
export function staleText(sourceRevision, currentRevision, askedAt) {
  const time = clock(askedAt);
  const changes = currentRevision - sourceRevision;
  return `Dựa trên cấu hình ${time ? `lúc ${time}` : 'trước đó'}. ${
    changes > 0
      ? `Bạn đã thao tác thêm ${changes} lần trên lab từ lúc đó, nên câu trả lời này có thể không còn đúng.`
      : 'Lab đã thay đổi từ lúc bạn hỏi.'
  }`;
}

function HintBars({ level }) {
  return (
    <span className="ai-lab-answer-level" aria-hidden="true">
      {[1, 2, 3].map((value) => (
        <i key={value} data-active={value <= level || undefined} />
      ))}
    </span>
  );
}

function revealReplyText(parts) {
  const tokens = parts.map((text) => text.match(/\S+\s*|\s+/gu) || []);
  const size = Math.max(1, Math.ceil(tokens.reduce((sum, part) => sum + part.length, 0) / 40));
  let delay = 0;
  const chunks = tokens.map((part) => {
    const groups = [];
    for (let index = 0; index < part.length; index += size) {
      groups.push({ text: part.slice(index, index + size).join(''), delay });
      delay += 20;
    }
    return groups;
  });
  return { chunks, actionsAt: Math.max(0, delay - 20) + 140 };
}

// Render the supported inline Markdown as React nodes, never provider HTML.
// Character offsets keep the existing reveal timing even across formatted text.
function InlineContent({ text, chunks }) {
  let offset = 0;
  const ranges = (chunks || []).map((chunk) => {
    const start = offset;
    offset += chunk.text.length;
    return { ...chunk, start, end: offset };
  });
  const renderText = (value, start) =>
    !chunks
      ? value
      : ranges
          .filter((range) => range.end > start && range.start < start + value.length)
          .map((range) => (
            <span
              key={`${start}:${range.start}`}
              className="ai-lab-reply-chunk"
              style={{ '--reply-delay': range.delay + 'ms' }}
            >
              {value.slice(Math.max(0, range.start - start), range.end - start)}
            </span>
          ));
  const parts = [];
  let cursor = 0;
  for (const match of text.matchAll(
    /(`[^`\n]+`|\*\*[^*\n]+\*\*|\*[^\s*](?:[^*\n]*[^\s*])?\*(?![\p{L}\p{N}*]))/gu
  )) {
    // Keep literal asterisks such as Cisco "S*" routes and "2*3*4".
    if (
      match[0][0] === '*' &&
      match[0][1] !== '*' &&
      /[\p{L}\p{N}*]/u.test(text[match.index - 1] || '')
    )
      continue;
    if (match.index > cursor) parts.push(renderText(text.slice(cursor, match.index), cursor));
    const delimiter = match[0].startsWith('**') ? 2 : 1;
    const tag = match[0][0] === '`' ? 'code' : delimiter === 2 ? 'strong' : 'em';
    parts.push(
      React.createElement(
        tag,
        { key: match.index },
        renderText(match[0].slice(delimiter, -delimiter), match.index + delimiter)
      )
    );
    cursor = match.index + match[0].length;
  }
  if (cursor < text.length) parts.push(renderText(text.slice(cursor), cursor));
  return <>{parts}</>;
}

function ReplyText({ text, chunks }) {
  if (!chunks) return <InlineContent text={text} />;
  return (
    <>
      <span className="ai-lab-sr-only ai-lab-reply-accessible">
        <InlineContent text={text} />
      </span>
      <span aria-hidden="true">
        <InlineContent text={text} chunks={chunks} />
      </span>
    </>
  );
}

export function AiMessageAvatar({ busy = false, visible = true }) {
  return (
    <span className="ai-lab-avatar" aria-hidden="true">
      <DroidAvatar size={26} appearance="flower" busy={busy} visible={visible} animate decorative />
    </span>
  );
}

// Standalone consumers may supply their own renderer, like Select/Dialog.
// The application supplies its shared Lucide/Motion button.
function NativeCopyButton({ value, label = 'Sao chép', onError, onCopied }) {
  const { state, copy, status } = useClipboard(value, onError, onCopied);
  return (
    <button
      type="button"
      aria-label={label}
      aria-busy={state === 'pending'}
      onClick={copy}
      data-state={state}
      style={{ width: 32, height: 32, minWidth: 32, padding: 0 }}
    >
      <span aria-hidden="true" style={{ color: state === 'copied' ? '#4ade80' : undefined }}>
        <AiIcon name={state === 'copied' ? 'check' : 'copy'} size={16} />
      </span>
      <span role="status" className="ai-lab-sr-only">
        {status}
      </span>
    </button>
  );
}

function Command({ command, CopyButton }) {
  const [status, setStatus] = useState('');
  return (
    <div className="ai-lab-command">
      <div>
        <span>
          <span className="ai-lab-device-chip">{command.deviceId}</span> ·{' '}
          {modeLabels[command.mode] || 'Cisco IOS'}
          {command.interface ? ` · ${command.interface}` : ''}
        </span>
        {!command.template && (
          <CopyButton
            value={command.command}
            label="Sao chép"
            tone="inverse"
            onError={setStatus}
            onCopied={() => setStatus((current) => (current === COPY_ERROR ? '' : current))}
          />
        )}
      </div>
      <pre tabIndex={0}>
        <code>{command.command}</code>
      </pre>
      {command.template && (
        <p className="ai-lab-muted">
          {command.command.includes('<')
            ? 'Cú pháp: tự điền các phần trong dấu < >.'
            : 'Cú pháp lệnh quan sát.'}
        </p>
      )}
      <span role="status">{status}</span>
    </div>
  );
}

export default function AiMessage({
  CopyButton = NativeCopyButton,
  Select = 'select',
  message,
  currentRevision,
  feedback,
  onFeedback,
  onSelectDevice,
  onRecheck,
  onRegenerate,
  canAsk,
  onMoreHint,
  onAddContext,
  canMoreHint,
  animateReply = false,
  visible = true,
  askedAt,
  costsTurn = false,
  readOnly = false,
  note,
  children,
}) {
  const [negative, setNegative] = useState(false);
  const [reason, setReason] = useState('TOO_VAGUE');
  const [copyStatus, setCopyStatus] = useState('');
  const [reveal, setReveal] = useState(
    () => animateReply && !globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches
  );
  if (message.role === 'USER')
    return (
      <article
        className={`ai-lab-message ai-lab-message--user${intentLabels[message.content] ? ' ai-lab-message--quick' : ''}`}
        aria-label="Câu hỏi của bạn"
      >
        <p>{intentLabels[message.content] || message.content}</p>
        {note && <span className="ai-lab-question-note">{note}</span>}
      </article>
    );
  const { result, responseMode, sourceRevision } = message;
  const stale = sourceRevision != null && sourceRevision !== currentRevision;
  const { summary, nextSteps } = result.answer;
  const verification = result.focus?.verification || result.answer.verification;
  const answerText = [
    summary,
    ...nextSteps.flatMap((step) => [
      step.text,
      result.commands.find((command) => command.commandId === step.commandId)?.command,
    ]),
    ...(result.focus
      ? result.commands
          .filter((command) => !nextSteps.some((step) => step.commandId === command.commandId))
          .map((command) => command.command)
      : []),
    verification,
  ]
    .filter(Boolean)
    .join('\n\n');
  const motion = reveal
    ? revealReplyText([summary, ...nextSteps.map((step) => step.text), verification])
    : null;
  return (
    <article
      className="ai-lab-message"
      data-message-id={result.messageId}
      data-response-state="complete"
      data-reveal-reply={reveal || undefined}
      style={motion ? { '--reply-actions-delay': motion.actionsAt + 'ms' } : undefined}
      aria-label={responseMode === 'LLM' ? 'Trả lời từ AI' : 'Gợi ý từ hệ thống'}
      onAnimationEnd={(event) => {
        if (
          event.animationName === 'ai-lab-reply-actions-in' &&
          event.target.classList.contains('ai-lab-feedback')
        ) {
          // CSS animations restart when an ancestor leaves display:none. Retire the
          // completed reveal so reopening a tab shows the existing answer immediately.
          setReveal(false);
        }
      }}
    >
      <AiMessageAvatar visible={visible} />
      <div className="ai-lab-message__body">
        {children}
        <div className="ai-lab-message__meta">
          <span
            data-warning={
              ['INSUFFICIENT_CONTEXT', 'UNSUPPORTED'].includes(result.answer.claimType) || undefined
            }
          >
            {claims[result.answer.claimType]}
          </span>
          {responseMode === 'DETERMINISTIC' && (
            <span data-system="true">Gợi ý có sẵn của hệ thống, không phải AI</span>
          )}
          {stale && <span data-warning="true">Bản cũ</span>}
        </div>
        {stale && (
          <div className="ai-lab-stale" role="note">
            <span>{staleText(sourceRevision, currentRevision, askedAt)}</span>
            {!readOnly && (
              <span className="ai-lab-stale__action">
                <button type="button" disabled={!canAsk} onClick={onRecheck}>
                  Kiểm tra lại
                </button>
                {costsTurn && <span className="ai-lab-cost-note">Dùng 1 lượt</span>}
              </span>
            )}
          </div>
        )}
        {sourceRevision === null && (
          <p className="ai-lab-muted">Kết quả cũ chưa có thông tin phiên bản cấu hình.</p>
        )}
        <p className="ai-lab-prose">
          <ReplyText text={summary} chunks={motion?.chunks[0]} />
        </p>
        {!result.focus &&
          !readOnly &&
          ['INSUFFICIENT_CONTEXT', 'UNSUPPORTED'].includes(result.answer.claimType) && (
            <div className="ai-lab-context-help">
              <p>
                {result.answer.claimType === 'UNSUPPORTED'
                  ? 'Phép kiểm tra này chưa được hỗ trợ. Bạn có thể chọn hai thiết bị để kiểm tra kết nối.'
                  : 'Chọn thiết bị nguồn, thiết bị đích và mô tả kết quả bạn mong đợi để bổ sung ngữ cảnh.'}
              </p>
              <button type="button" disabled={!canAsk} onClick={onAddContext}>
                Bổ sung thông tin
              </button>
            </div>
          )}
        {result.evidence.length > 0 && (
          <details className="ai-lab-evidence">
            <summary>
              Dữ liệu đối chiếu{' '}
              <span className="ai-lab-source-count">{result.evidence.length} nguồn</span>
            </summary>
            <ul>
              {result.evidence.map((entry) => (
                <li key={entry.evidenceId}>
                  {entry.deviceId && (
                    <button type="button" onClick={() => onSelectDevice?.(entry.deviceId)}>
                      Chọn {entry.deviceId}
                    </button>
                  )}
                  <span>
                    {entry.interface ? `${entry.interface} · ` : ''}
                    {entry.observation}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        )}
        {nextSteps.length > 0 && (
          <>
            <p
              className="ai-lab-steps-title ai-lab-reply-stage"
              style={
                motion ? { '--reply-delay': (motion.chunks[1][0]?.delay || 0) + 'ms' } : undefined
              }
            >
              <strong>Bước tiếp theo</strong>
            </p>
            <ol className="ai-lab-steps">
              {nextSteps.map((step, i) => (
                <li key={i}>
                  <p>
                    <ReplyText text={step.text} chunks={motion?.chunks[i + 1]} />
                  </p>
                  {step.commandId && (
                    <Command
                      CopyButton={CopyButton}
                      command={result.commands.find((item) => item.commandId === step.commandId)}
                    />
                  )}
                </li>
              ))}
            </ol>
          </>
        )}
        {result.focus &&
          result.commands
            .filter(
              (command) =>
                !result.answer.nextSteps.some((step) => step.commandId === command.commandId)
            )
            .map((command) => (
              <Command CopyButton={CopyButton} key={command.commandId} command={command} />
            ))}
        <div
          className="ai-lab-verification ai-lab-reply-stage"
          style={
            motion ? { '--reply-delay': (motion.chunks.at(-1)[0]?.delay || 0) + 'ms' } : undefined
          }
        >
          <strong>
            <AiIcon name="check" size={14} /> Kiểm tra lại
          </strong>
          <p>
            <ReplyText text={verification} chunks={motion ? motion.chunks.at(-1) : undefined} />
          </p>
        </div>
        <p className="ai-lab-answer-note">
          <HintBars level={result.answer.hintLevel} />
          Mức gợi ý {result.answer.hintLevel}/3
          {responseMode === 'LLM'
            ? ' · AI có thể sai; hãy đối chiếu với terminal và kết quả chấm.'
            : ''}
        </p>
        <div className="ai-lab-feedback" aria-label="Đánh giá câu trả lời">
          {result.answer.hintLevel < 3 && canMoreHint && !stale && !readOnly && (
            <span className="ai-lab-more-hint-group">
              <button
                type="button"
                className="ai-lab-more-hint"
                disabled={!canAsk}
                onClick={onMoreHint}
              >
                Gợi ý rõ hơn (mức {result.answer.hintLevel + 1})
              </button>
              {costsTurn && <span className="ai-lab-cost-note">Dùng 1 lượt</span>}
            </span>
          )}
          <div className="ai-lab-message-toolbar" aria-label="Thao tác câu trả lời">
            <label className="ai-lab-copy-action">
              <CopyButton
                value={answerText}
                label="Sao chép câu trả lời"
                onError={setCopyStatus}
                onCopied={() => setCopyStatus('')}
              />
              <span>Sao chép</span>
            </label>
            {onRegenerate && !readOnly && (
              <button
                type="button"
                className="ai-lab-message-action"
                aria-label="Tạo lại câu trả lời"
                title="Hỏi lại câu này với cấu hình hiện tại"
                disabled={!canAsk}
                onClick={onRegenerate}
              >
                <AiIcon name="replay" size={15} />
                <span>Tạo lại</span>
              </button>
            )}
            {!readOnly && (
              <>
                <button
                  type="button"
                  className="ai-lab-icon-button"
                  aria-label="Hữu ích"
                  title="Hữu ích"
                  disabled={feedback?.pending}
                  aria-pressed={Boolean(feedback?.saved && feedback.helpful === true)}
                  onClick={() => {
                    setNegative(false);
                    onFeedback({ helpful: true, reasonCode: null });
                  }}
                >
                  <AiIcon name="like" />
                </button>
                <button
                  type="button"
                  className="ai-lab-icon-button"
                  aria-label="Chưa hữu ích"
                  title="Chưa hữu ích"
                  disabled={feedback?.pending}
                  aria-pressed={negative || (feedback?.saved && feedback.helpful === false)}
                  onClick={() => setNegative((value) => !value)}
                >
                  <AiIcon name="dislike" />
                </button>
              </>
            )}
          </div>
          {negative && !readOnly && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                onFeedback({ helpful: false, reasonCode: reason });
              }}
            >
              <label>
                Lý do
                <Select
                  aria-label="Lý do đánh giá"
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  disabled={feedback?.pending}
                >
                  {reasons.map(([id, label]) => (
                    <option value={id} key={id}>
                      {label}
                    </option>
                  ))}
                </Select>
              </label>
              <button type="submit" disabled={feedback?.pending}>
                Gửi đánh giá
              </button>
            </form>
          )}
          <span role="status">
            {feedback?.pending
              ? 'Đang lưu…'
              : feedback?.saved
                ? 'Đã lưu đánh giá.'
                : feedback?.error
                  ? 'Chưa lưu được. Bạn có thể thử lại.'
                  : ''}
          </span>
          {copyStatus && <span role="status">{copyStatus}</span>}
        </div>
      </div>
    </article>
  );
}
