import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import useAiLabAssistant from '../hooks/useAiLabAssistant.js';
import AiLabActivity from './AiLabActivity.jsx';
import AiMessage, { AiMessageAvatar } from './AiMessage.jsx';
import AiIcon from './AiIcon.jsx';
import DroidAvatar, { assistantIsWorking } from './DroidAvatar.jsx';
import usePanelWidth from '../hooks/usePanelWidth.js';
import useMobile from '../hooks/useMobile.js';
import { AssistantClock } from './AssistantLoader.jsx';
import '../styles/AiLab.css';
import '../styles/AiLabSurface.css';

const intents = [
  ['NEXT_STEP', 'Gợi ý bước tiếp theo', 'Gợi ý', 'next'],
  ['DIAGNOSE', 'Phân tích kết nối', 'Kết nối', 'diagnose'],
  ['EXPLAIN_CONCEPT', 'Giải thích khái niệm', 'Giải thích', 'concept'],
];
const errors = {
  AI_INVALID_REQUEST: 'Kiểm tra lại câu hỏi, thiết bị và mức gợi ý trước khi gửi.',
  AI_STALE_CONTEXT: 'Cấu hình đã thay đổi. Kiểm tra lựa chọn rồi gửi lại.',
  AI_CONVERSATION_CHANGED: 'Phiên trợ lý đã thay đổi. Hãy mở lại trợ lý.',
  AI_RECOVERY_RECONFIRM: 'Phiên phục hồi đã thay đổi. Xác nhận bắt đầu câu hỏi mới.',
  AI_IDEMPOTENCY_CONFLICT: 'Mã câu hỏi đã gắn với nội dung khác. Hãy bắt đầu câu hỏi mới.',
  AI_QUOTA_EXHAUSTED: 'Bạn đã dùng hết lượt trợ giúp.',
  AI_USER_RATE_LIMITED: 'Bạn gửi hơi nhanh. Hãy đợi rồi thử lại.',
  AI_CONCURRENT_LIMIT: 'Bạn có một câu hỏi đang được xử lý. Hãy đợi câu hỏi đó hoàn tất.',
  AI_NOT_ELIGIBLE: 'Trợ lý chưa được bật cho tài khoản hoặc bài lab này.',
  AI_DISABLED: 'Trợ lý hiện chưa sẵn sàng. Bạn vẫn có thể thực hành.',
  AI_CAPACITY_EXHAUSTED: 'Trợ lý đang bận. Hãy thử lại sau khoảng một phút.',
  AI_BUDGET_PAUSED: 'Trợ lý tạm dừng do giới hạn sử dụng chung.',
  AI_UNAUTHENTICATED: 'Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại.',
  AI_RESOURCE_NOT_FOUND: 'Không còn quyền truy cập hội thoại này. Hãy mở lại phiên lab.',
  AI_REQUEST_NOT_FOUND:
    'Chưa tìm thấy câu hỏi đã gửi. Thử tìm lại hoặc xác nhận bắt đầu câu hỏi mới.',
  AI_INVALID_RESPONSE: 'Phản hồi chưa đúng định dạng. Nội dung chưa được hiển thị.',
};
// These states have their own notice below instead of the generic error box.
const ownNotice = ['AI_PROXY_ERROR', 'AI_DISABLED', 'AI_USER_RATE_LIMITED', 'AI_QUOTA_EXHAUSTED'];
const readOnlyLabels = {
  replay: 'Chế độ xem lại · chỉ đọc, không gửi câu hỏi mới',
  submitted: 'Bài đã nộp · chỉ đọc, không gửi câu hỏi mới',
};
const resetTime = (value) => {
  const date = value ? new Date(value) : null;
  if (!date || Number.isNaN(+date)) return null;
  const time = date.toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' });
  const day = date.toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit' });
  return `${time} ngày ${day}`;
};

function AiLabPanelScope({
  baseUrl,
  token,
  userId,
  attemptId,
  revision,
  devices = [],
  selectedDeviceId = '',
  taskId,
  taskDeviceId,
  taskTitle,
  theme = 'dark',
  onClose,
  onSelectDevice,
  onWidthChange,
  onUnauthorized,
  Dialog,
  Select = 'select',
  CopyButton,
  api,
  embedded = false,
  visible = true,
  focusRequest = 0,
  onActivityChange,
  headerTarget,
  renderHeaderAction,
  readOnly = null,
  onExitReadOnly,
}) {
  const { state, controller } = useAiLabAssistant({
    baseUrl,
    token,
    userId,
    attemptId,
    onUnauthorized,
    api,
  });
  const mobile = useMobile();
  const modal = mobile && !embedded;
  const sizing = usePanelWidth(mobile || embedded, onWidthChange);
  const titleId = useId();
  const [intent, setIntent] = useState('NEXT_STEP');
  const [message, setMessage] = useState('');
  const defaultSource = selectedDeviceId || devices[0]?.id || '';
  const deviceIds = devices.map((d) => d.id).join(',');
  const [source, setSource] = useState(defaultSource);
  const [target, setTarget] = useState('');
  const [level, setLevel] = useState(1);
  useEffect(() => {
    setLevel(1);
  }, [taskId, taskDeviceId]);
  const [validation, setValidation] = useState('');
  const [newMessages, setNewMessages] = useState(false);
  const [resetConfirm, setResetConfirm] = useState(false);
  const keepConversation = useRef(null);
  const resetOrigin = useRef(null);
  useEffect(() => {
    if (resetConfirm) keepConversation.current?.focus();
  }, [resetConfirm]);
  const question = useRef(null);
  useEffect(() => {
    if (state.request?.requestId) setMessage('');
  }, [state.request?.requestId]);
  const list = useRef(null);
  const panel = useRef(null);
  const stick = useRef(true);
  const anchor = useRef(null);
  const revealed = useRef(null);
  const rootClass = `cli-lab-theme ai-lab-root cli-lab-stitch cli-lab-stitch--${theme}${modal ? ' ai-lab-root--modal' : ''}${embedded ? ' ai-lab-root--embedded' : ''}`;
  const working = assistantIsWorking(state);
  useEffect(() => {
    onActivityChange?.(working);
  }, [working, onActivityChange]);
  const blocked = state.phase === 'blocked';
  const errorCode = state.error?.code || (state.budgetPaused ? 'AI_BUDGET_PAUSED' : null);
  const serviceBlocked =
    state.budgetPaused || ['AI_DISABLED', 'AI_CAPACITY_EXHAUSTED'].includes(errorCode);
  const quotaBlocked = state.quota?.remaining === 0 || errorCode === 'AI_QUOTA_EXHAUSTED';
  const aiDisabled = errorCode === 'AI_DISABLED';
  const costsTurn = Boolean(state.quota && !state.quota.unlimited);
  const canAsk =
    !readOnly &&
    state.online &&
    state.capabilities?.eligible &&
    !state.pending &&
    !state.resetting &&
    !blocked &&
    !serviceBlocked &&
    !quotaBlocked &&
    state.phase !== 'loading';
  useEffect(() => {
    if (!visible) return undefined;
    const trigger = document.activeElement;
    if (!modal && !embedded) panel.current?.querySelector('.ai-lab-close')?.focus();
    return () => {
      if (!modal && !embedded && trigger?.isConnected) trigger.focus();
    };
  }, [modal, visible, embedded]);
  // Returning to a browser tab revalidates the existing snapshot in the background.
  const loading = state.phase === 'loading' && !state.capabilities;
  useEffect(() => {
    if (!embedded || !visible || loading) return;
    question.current?.focus();
  }, [embedded, visible, focusRequest, loading]);
  useEffect(() => {
    setSource(defaultSource);
  }, [defaultSource, deviceIds]);
  useEffect(() => {
    if (target === source) setTarget('');
  }, [source, target]);
  useLayoutEffect(() => {
    const node = list.current;
    if (!node) return;
    if (anchor.current && state.loadingOlder) return;
    if (anchor.current) {
      node.scrollTop = anchor.current.top + node.scrollHeight - anchor.current.height;
      anchor.current = null;
    } else if (stick.current) {
      node.scrollTop = node.scrollHeight;
      // A long new answer is read from its first line, not from its toolbar.
      const id = state.request?.result?.messageId;
      const reply = id && node.querySelector(`[data-message-id="${id}"]`);
      if (reply && revealed.current !== id) {
        revealed.current = id;
        const top = reply.getBoundingClientRect().top - node.getBoundingClientRect().top;
        if (top < 0) {
          node.scrollTop += top - 8;
          stick.current = false;
        }
      }
    } else setNewMessages(true);
  }, [
    state.messages,
    state.request?.result?.messageId,
    state.loadingOlder,
    state.optimisticQuestion,
    state.pending,
    state.request?.status,
  ]);
  const entries = [...state.messages];
  if (
    state.optimisticQuestion &&
    !entries.some(
      (item) => item.role === 'USER' && item.requestId === state.optimisticQuestion.requestId
    )
  )
    entries.push(state.optimisticQuestion);
  const request = state.request;
  const eligible = Boolean(state.capabilities?.eligible);
  useEffect(() => {
    // The server keeps one event per learner, attempt and 10 minutes.
    if (visible && eligible && !readOnly)
      controller.markPanelOpened?.(embedded ? 'embedded' : 'panel');
  }, [controller, visible, eligible, embedded, readOnly]);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (visible && state.pending) controller.markFeedbackVisible?.();
      if (visible && request?.result) controller.markResultVisible?.(request.result.messageId);
    });
    return () => cancelAnimationFrame(frame);
  }, [controller, state.pending, request?.result, visible]);
  useLayoutEffect(() => {
    const input = question.current;
    if (!input) return;
    const resize = () => {
      input.style.height = 'auto';
      input.style.height = `${Math.min(100, Math.max(24, input.scrollHeight))}px`;
    };
    resize();
    if (typeof ResizeObserver === 'undefined') return;
    let width = input.getBoundingClientRect().width;
    const observer = new ResizeObserver(() => {
      const next = input.getBoundingClientRect().width;
      if (next !== width) {
        width = next;
        resize();
      }
    });
    observer.observe(input);
    return () => observer.disconnect();
  }, [message, intent, state.pending, mobile]);
  useEffect(() => {
    const node = list.current;
    if (!node || typeof ResizeObserver === 'undefined') return;
    let height = node.scrollHeight;
    const observer = new ResizeObserver(() => {
      if (anchor.current) return;
      const next = node.scrollHeight;
      if (stick.current) node.scrollTop = next;
      else if (next > height) setNewMessages(true);
      height = next;
    });
    observer.observe(node);
    for (const child of node.children) observer.observe(child);
    return () => observer.disconnect();
  }, [state.messages, state.request?.result?.messageId, state.pending]);
  const progress = request?.progress;
  const progressText = {
    QUEUED: 'Đã nhận câu hỏi. Đang chờ phân tích…',
    RUNNING: 'Đang xử lý câu hỏi…',
    PREPARING_CONTEXT: progress?.deviceId
      ? `Đang chuẩn bị ngữ cảnh cho ${progress.deviceId}…`
      : 'Đang chuẩn bị ngữ cảnh…',
    ANALYZING: progress?.deviceId
      ? `Đang phân tích nhiệm vụ trên ${progress.deviceId}…`
      : 'Đang phân tích câu hỏi…',
    FINALIZING: 'Đang hoàn tất kết quả…',
  }[progress?.phase];
  if (request?.result && !entries.some((item) => item.messageId === request.result.messageId))
    entries.push({
      role: 'ASSISTANT',
      messageId: request.result.messageId,
      requestId: request.requestId,
      result: request.result,
      responseMode: request.responseMode,
      sourceRevision: request.sourceRevision,
    });
  const send = (event) => {
    event.preventDefault();
    if (!canAsk) return;
    const input = { intent };
    if (message.trim()) input.message = message;
    if (intent === 'EXPLAIN_CONCEPT' && !message.trim()) {
      setValidation('Nhập khái niệm hoặc câu hỏi cần giải thích.');
      return;
    }
    if (intent === 'DIAGNOSE') {
      if (!source || !target) {
        setValidation('Chọn thiết bị nguồn và thiết bị đích.');
        return;
      }
      input.selectedDeviceId = source;
      input.target = { deviceId: target };
    } else if (intent === 'NEXT_STEP' && taskDeviceId) input.selectedDeviceId = taskDeviceId;
    else if (source) input.selectedDeviceId = source;
    if (intent !== 'EXPLAIN_CONCEPT') {
      input.requestedHintLevel = level;
      if (intent === 'NEXT_STEP' && taskId) input.taskId = taskId;
    }
    setValidation('');
    stick.current = true;
    void controller.send(input, revision);
  };
  const statusText = loading
    ? 'Đang tải trợ lý…'
    : !state.online
      ? state.pending
        ? 'Có mạng lại sẽ tìm câu này trước, không gửi lần hai.'
        : ''
      : state.phase === 'sending'
        ? 'Đang gửi câu hỏi…'
        : state.pending && !state.error
          ? progressText ||
            (request?.status === 'RUNNING'
              ? 'Đang phân tích. Bạn vẫn có thể dùng terminal.'
              : 'Đã nhận câu hỏi. Đang chờ phân tích…')
          : request?.status === 'CANCELLED'
            ? 'Đã hủy yêu cầu.'
            : request?.status === 'FAILED'
              ? 'Không thể hoàn tất câu hỏi này.'
              : entries.at(-1)?.role === 'USER' && !request && !serviceBlocked && !readOnly
                  ? 'Chưa có phản hồi cho câu hỏi gần nhất. Bạn có thể gửi câu hỏi mới.'
                  : '';
  const announceReply = !statusText && request?.status === 'COMPLETED';
  const activity = state.activity;
  const showActivity =
    Boolean(activity?.steps.length) &&
    (working || (announceReply && request.result && activity.requestId === request.requestId));
  const status = (
    <div
      className={
        loading
          ? 'ai-assistant-loading-status'
          : announceReply
            ? 'ai-lab-sr-only'
            : 'ai-lab-status' + (working ? ' ai-lab-status--working' : '')
      }
      role="status"
      aria-label="Trạng thái trợ lý"
      aria-live="polite"
    >
      {statusText && (
        <span
          key={(progress?.phase || state.phase) + ':' + (progress?.deviceId || '')}
          className={'ai-lab-status-text' + (working ? ' t-shimmer' : '')}
          data-text={working ? statusText : undefined}
        >
          {statusText}
        </span>
      )}
      {announceReply && 'Đã trả lời.'}
    </div>
  );

  const showComposer = !blocked && !readOnly && (!serviceBlocked || state.pending || aiDisabled);
  const expired = !state.pending && request?.status === 'EXPIRED' && !errorCode && !readOnly;
  const unknownOutcome =
    !state.pending && request?.status === 'OUTCOME_UNKNOWN' && !errorCode && !readOnly;
  const canResend = expired && controller.canRepeat(request.requestId);
  // A question without an answer never kept a turn: only an LLM answer consumes one.
  const answered = new Set(
    entries.filter((item) => item.role === 'ASSISTANT').map((item) => item.requestId)
  );
  const lastQuestion = [...entries].reverse().find((item) => item.role === 'USER');
  const unansweredNote = (entry) =>
    entry.role === 'USER' &&
    !answered.has(entry.requestId) &&
    !(entry.requestId && entry.requestId === request?.requestId) &&
    !(state.pending && entry === lastQuestion) &&
    entry !== state.optimisticQuestion
      ? 'Chưa có câu trả lời · không trừ lượt'
      : undefined;
  const askedAt = (requestId) =>
    entries.find((item) => item.role === 'USER' && item.requestId === requestId)?.createdAt;
  const retryAfter = state.error?.retryAfterMs
    ? `${Math.max(1, Math.ceil(state.error.retryAfterMs / 1000))} giây`
    : 'một lát';
  const quotaReset = resetTime(state.error?.resetAt || state.quota?.resetAt);
  const openReset = (event) => {
    resetOrigin.current = event.currentTarget;
    setResetConfirm(true);
  };
  const dismissReset = () => {
    setResetConfirm(false);
    resetOrigin.current?.focus();
  };
  const newChat = (
    <button
      type="button"
      className="ai-lab-new-chat"
      aria-label="Hội thoại mới"
      title="Hội thoại mới"
      disabled={
        !state.capabilities?.conversationId || !state.online || state.resetting || Boolean(readOnly)
      }
      onClick={openReset}
    >
      <svg
        width="18"
        height="18"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M12 4H5a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2h13a2 2 0 0 0 2-2v-7M16 3a2.12 2.12 0 0 1 3 3L10 15l-4 1 1-4Z" />
      </svg>
    </button>
  );
  const content = (
    <aside
      className={rootClass}
      data-theme={theme}
      data-ai-panel="true"
      data-ai-state={working ? 'working' : errorCode ? 'error' : 'idle'}
      style={mobile || embedded ? undefined : { '--ai-lab-panel-width': `${sizing.width}px` }}
      aria-label={embedded ? 'Trợ lý AI' : undefined}
      aria-labelledby={embedded ? undefined : titleId}
      ref={panel}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          if (resetConfirm) {
            if (!state.resetting) dismissReset();
            return;
          }
          onClose();
        }
      }}
    >
      {!mobile && !embedded && <div className="ai-lab-resize" {...sizing.separator} />}
      {embedded && headerTarget && renderHeaderAction?.(newChat, headerTarget)}
      {!embedded && (
        <header className="ai-lab-header">
          <div className="ai-lab-heading">
            <DroidAvatar
              size={32}
              busy={working}
              visible={visible}
              onActivate={() => question.current?.focus()}
            />
            <h2 id={titleId}>Trợ lý AI</h2>
          </div>
          {newChat}
          {!modal && (
            <button
              type="button"
              className="ai-lab-close"
              aria-label="Đóng trợ lý AI"
              onClick={onClose}
            >
              <AiIcon name="close" size={20} />
            </button>
          )}
        </header>
      )}
      {resetConfirm && (
        <div className="ai-lab-reset-confirm" role="group" aria-label="Xác nhận đặt lại hội thoại">
          <p>
            Xóa câu hỏi và câu trả lời trong hội thoại này? Câu hỏi đang xử lý sẽ dừng hiển thị kết
            quả. Nội dung được xóa khỏi máy chủ ngay, không khôi phục lại được.
          </p>
          <button
            type="button"
            disabled={state.resetting}
            aria-busy={Boolean(state.resetting)}
            onClick={async () => {
              if (await controller.resetConversation()) {
                setResetConfirm(false);
                requestAnimationFrame(() => question.current?.focus());
              }
            }}
          >
            Xóa và bắt đầu lại
          </button>
          <button
            ref={keepConversation}
            type="button"
            disabled={state.resetting}
            onClick={dismissReset}
          >
            Giữ hội thoại
          </button>
        </div>
      )}
      {readOnly && (
        <div className="ai-lab-banner ai-lab-banner--readonly" role="note">
          <AiIcon name="device" size={14} />
          <span>{readOnlyLabels[readOnly] || readOnlyLabels.replay}</span>
        </div>
      )}
      {!state.online && (
        <div className="ai-lab-banner ai-lab-banner--off" role="status">
          <span className="ai-lab-banner__dot ai-lab-banner__dot--live" aria-hidden="true" />
          <span>Mất kết nối. Terminal vẫn chạy; câu bạn đang soạn được giữ trong tab này.</span>
        </div>
      )}
      {state.online && aiDisabled && (
        <div className="ai-lab-banner ai-lab-banner--off" role="status">
          <span className="ai-lab-banner__dot" aria-hidden="true" />
          <span>Trợ lý AI đang tạm tắt. Bạn vẫn thực hành và chấm bài bình thường.</span>
          <button
            type="button"
            onClick={() => {
              void controller.retry();
            }}
          >
            Thử lại
          </button>
        </div>
      )}
      {taskTitle && !readOnly && (
        <div className="ai-lab-task-context" title={taskTitle}>
          <AiIcon name="device" size={15} />
          {taskDeviceId && <span className="ai-lab-device-chip">{taskDeviceId}</span>}
          <span>{taskTitle}</span>
        </div>
      )}
      <div
        className="ai-lab-history"
        role="log"
        aria-live="polite"
        aria-relevant="additions text"
        aria-busy={Boolean(state.pending) || state.loadingOlder || state.phase === 'loading'}
        tabIndex={0}
        aria-label="Lịch sử trợ lý AI"
        ref={list}
        onScroll={() => {
          const node = list.current;
          stick.current = node.scrollHeight - node.scrollTop - node.clientHeight < 48;
          if (stick.current) setNewMessages(false);
        }}
      >
        {state.nextCursor && (
          <button
            type="button"
            disabled={state.loadingOlder}
            onClick={() => {
              anchor.current = { height: list.current.scrollHeight, top: list.current.scrollTop };
              void controller.loadOlder();
            }}
          >
            Câu hỏi trước
          </button>
        )}
        {loading && <AssistantClock />}
        {state.historyError && (
          <p role="alert">
            Chưa tải được lịch sử.{' '}
            <button
              type="button"
              onClick={() => {
                void controller.reloadHistory();
              }}
            >
              Tải lại lịch sử
            </button>
          </p>
        )}
        {readOnly && !entries.length && !loading && !blocked && (
          <p className="ai-lab-muted">Chưa có câu hỏi nào trong phiên này.</p>
        )}
        {!entries.length && !loading && !blocked && !state.pending && !readOnly && (
          <div className="ai-lab-empty">
            <span className="ai-lab-empty-avatar">
              <DroidAvatar size={42} appearance="flower" visible={visible} animate decorative />
            </span>
            <h3>Bạn đang vướng ở đâu?</h3>
            <p>Hỏi về bước đang làm hoặc kết nối giữa các thiết bị.</p>
            <div className="ai-lab-suggestions">
              {intents
                .filter(([id]) => state.capabilities?.intents.includes(id))
                .map(([id, label, , icon]) => (
                  <button
                    type="button"
                    key={id}
                    aria-label={`Bắt đầu: ${label}`}
                    disabled={!canAsk}
                    onClick={() => {
                      setIntent(id);
                      setValidation('');
                      question.current?.focus();
                    }}
                  >
                    <AiIcon name={icon} />
                    <span>{label}</span>
                    <AiIcon name="next" size={16} />
                  </button>
                ))}
            </div>
            <p className="ai-lab-empty-note">
              Câu hỏi và trạng thái bài lab được gửi tới dịch vụ AI để trả lời. Hội thoại chỉ bạn xem
              được và tự xóa sau 90 ngày không hỏi thêm; bạn có thể xóa sớm bằng nút Hội thoại mới.
            </p>
          </div>
        )}
        {entries.map((entry) => (
          <AiMessage
            CopyButton={CopyButton}
            Select={Select}
            key={entry.messageId}
            message={entry}
            visible={visible}
            animateReply={
              visible &&
              entry.messageId === request?.result?.messageId &&
              Boolean(activity?.steps.length)
            }
            currentRevision={Math.max(revision, request?.currentRevision ?? revision)}
            askedAt={entry.role === 'ASSISTANT' ? askedAt(entry.requestId) : undefined}
            costsTurn={costsTurn}
            readOnly={Boolean(readOnly)}
            note={unansweredNote(entry)}
            feedback={state.feedback[entry.result?.messageId]}
            onFeedback={(input) => {
              void controller.feedback(entry.result.messageId, input);
            }}
            onSelectDevice={onSelectDevice}
            canMoreHint={Boolean(
              entry.result?.focus &&
              entry.result.focus.taskId === taskId &&
              entry.result.focus.deviceId === (taskDeviceId || source) &&
              entry.sourceRevision === revision
            )}
            onRegenerate={
              controller.canRepeat(entry.requestId)
                ? () => {
                    stick.current = true;
                    void controller.repeat(entry.requestId, revision);
                  }
                : undefined
            }
            onRecheck={() => {
              void controller.send(
                {
                  intent: 'NEXT_STEP',
                  requestedHintLevel: level,
                  ...(taskDeviceId || source ? { selectedDeviceId: taskDeviceId || source } : {}),
                  ...(taskId ? { taskId } : {}),
                },
                revision
              );
            }}
            onMoreHint={() => {
              const next = Math.min(3, entry.result.answer.hintLevel + 1);
              setLevel(next);
              void controller.send(
                {
                  intent: 'NEXT_STEP',
                  requestedHintLevel: next,
                  ...(entry.result.focus?.deviceId
                    ? { selectedDeviceId: entry.result.focus.deviceId }
                    : {}),
                  ...(entry.result.focus?.taskId ? { taskId: entry.result.focus.taskId } : {}),
                },
                revision
              );
            }}
            onAddContext={() => {
              setIntent('DIAGNOSE');
              question.current?.focus();
            }}
            canAsk={canAsk}
          >
            {showActivity && !working && entry.messageId === request?.result?.messageId && (
              <AiLabActivity working={working} steps={activity.steps} visible={visible}>
                {status}
              </AiLabActivity>
            )}
          </AiMessage>
        ))}
        {showActivity && working && (
          <div
            className="ai-lab-message ai-lab-message--pending"
            aria-label="Câu trả lời đang xử lý"
          >
            <AiMessageAvatar busy={working} visible={visible} />
            <div className="ai-lab-message__body">
              <AiLabActivity working={working} steps={activity.steps} visible={visible}>
                {status}
              </AiLabActivity>
            </div>
          </div>
        )}
        {!showActivity && status}
      </div>
      {newMessages && (
        <button
          type="button"
          className="ai-lab-new"
          onClick={() => {
            stick.current = true;
            setNewMessages(false);
            list.current.scrollTop = list.current.scrollHeight;
          }}
        >
          Tin mới ↓
        </button>
      )}
      {errorCode === 'AI_PROXY_ERROR' && (
        <div className="ai-lab-error ai-lab-error--proxy" role="alert">
          <strong>Máy chủ đang trả lời bất thường</strong>
          <p>
            {state.pending
              ? 'Chưa biết câu hỏi đã được nhận hay chưa. Hệ thống không tự gửi lại để tránh tốn lượt.'
              : 'Chưa đọc được phản hồi của trợ lý. Câu hỏi không bị gửi lại.'}
          </p>
          {state.online && (
            <div className="ai-lab-notice__actions">
              <button
                type="button"
                onClick={() => {
                  void controller.checkStatus();
                }}
              >
                Kiểm tra trạng thái
              </button>
            </div>
          )}
          {state.pending?.clientRequestId && (
            <p className="ai-lab-request-code">
              Mã yêu cầu: {state.pending.clientRequestId.slice(0, 8)}
            </p>
          )}
        </div>
      )}
      {errorCode === 'AI_USER_RATE_LIMITED' && (
        <div className="ai-lab-notice ai-lab-notice--info" role="status">
          <strong>Bạn gửi hơi nhanh</strong>
          <p>Hãy đợi {retryAfter} rồi gửi. Lượt của bạn không bị trừ.</p>
        </div>
      )}
      {expired && (
        <div className="ai-lab-notice ai-lab-notice--warn" role="status">
          <strong>Câu hỏi chưa được xử lý kịp</strong>
          <p>
            Trợ lý chưa kịp nhận câu hỏi, có thể do máy chủ đang khởi động lại. Bạn không mất lượt
            nào.{canResend ? '' : ' Hãy gửi lại câu hỏi khi sẵn sàng.'}
          </p>
          <div className="ai-lab-notice__actions">
            {canResend && (
              <button
                type="button"
                className="ai-lab-notice__primary"
                disabled={!canAsk}
                onClick={() => {
                  stick.current = true;
                  void controller.repeat(request.requestId, revision);
                }}
              >
                Gửi lại
              </button>
            )}
            <button type="button" onClick={() => controller.dismissRequest()}>
              Bỏ qua
            </button>
          </div>
        </div>
      )}
      {unknownOutcome && (
        <div className="ai-lab-notice ai-lab-notice--info" role="status">
          <strong>Chưa xác nhận được câu trả lời của AI</strong>
          <p>
            {request.result ? 'Bên trên là gợi ý có sẵn của hệ thống. ' : ''}
            Hệ thống không tự gửi lại câu hỏi, nên bạn không tốn thêm lượt nào vì sự cố này.
          </p>
          <div className="ai-lab-notice__actions">
            <button
              type="button"
              disabled={!state.online}
              onClick={() => {
                void controller.checkStatus();
              }}
            >
              Kiểm tra lại trạng thái
            </button>
          </div>
        </div>
      )}
      {errorCode && !ownNotice.includes(errorCode) && (
        <div className="ai-lab-error" role="alert">
          <strong>Chưa thể hoàn tất</strong>
          <p>
            {state.pending &&
            state.phase === 'uncertain' &&
            ['AI_NETWORK_ERROR', 'AI_HTTP_ERROR'].includes(errorCode)
              ? 'Chưa xác nhận được câu hỏi. Đang tìm yêu cầu đã gửi.'
              : errors[errorCode] || 'Chưa kết nối được trợ lý. Hãy thử lại.'}
          </p>
          {!blocked && state.online && (
            <button
              type="button"
              className="ai-lab-icon-button"
              aria-label={state.budgetPaused ? 'Kiểm tra lại hạn mức' : 'Thử lại'}
              title={state.budgetPaused ? 'Kiểm tra lại hạn mức' : 'Thử lại'}
              onClick={() => {
                void controller.retry();
              }}
            >
              <AiIcon name="replay" />
            </button>
          )}
          {state.pending &&
            ['AI_RECOVERY_RECONFIRM', 'AI_IDEMPOTENCY_CONFLICT', 'AI_REQUEST_NOT_FOUND'].includes(
              errorCode
            ) && (
              <button
                type="button"
                onClick={() => {
                  void controller.newQuestion();
                }}
              >
                Xác nhận câu hỏi mới
              </button>
            )}
        </div>
      )}
      {quotaBlocked && !state.budgetPaused && !readOnly && (
        <div className="ai-lab-notice ai-lab-notice--warn" role="status">
          <strong>Bạn đã dùng hết lượt hôm nay</strong>
          <p>
            {quotaReset ? `Lượt mới có lại lúc ${quotaReset}. ` : ''}Terminal và chấm bài vẫn dùng
            được.
          </p>
        </div>
      )}
      {readOnly && onExitReadOnly && (
        <div className="ai-lab-readonly-actions">
          <button type="button" onClick={onExitReadOnly}>
            Về bài lab đang làm
          </button>
        </div>
      )}
      {blocked && !state.error && (
        <p className="ai-lab-muted">Trợ lý chưa được bật cho phiên này.</p>
      )}
      {showComposer && (
        <form
          className={`ai-lab-composer${intent === 'DIAGNOSE' ? ' ai-lab-composer--diagnose' : ''}`}
          onSubmit={send}
          aria-label="Gửi câu hỏi cho trợ lý"
        >
          <fieldset disabled={!canAsk}>
            <legend className="ai-lab-sr-only">Cách trợ giúp</legend>
            {intent === 'NEXT_STEP' && taskTitle && (
              <p id={`${titleId}-task`} className="ai-lab-sr-only">
                {taskTitle}
              </p>
            )}
            <div className="ai-lab-composer-surface">
              <label className="ai-lab-prompt">
                <span className="ai-lab-sr-only">
                  {intent === 'EXPLAIN_CONCEPT' ? 'Khái niệm cần giải thích' : 'Câu hỏi của bạn'}
                </span>
                <textarea
                  ref={question}
                  value={message}
                  maxLength={2000}
                  rows={1}
                  placeholder={
                    aiDisabled
                      ? 'Trợ lý sẽ nhận câu hỏi khi được bật lại'
                      : intent === 'EXPLAIN_CONCEPT'
                      ? 'Ví dụ: Khi nào cần dùng default gateway?'
                      : intent === 'DIAGNOSE'
                        ? 'Ví dụ: Vì sao PC1 chưa ping được R1?'
                        : 'Mô tả chỗ bạn đang gặp khó…'
                  }
                  aria-invalid={Boolean(validation)}
                  aria-describedby={
                    [
                      intent === 'NEXT_STEP' && taskTitle ? `${titleId}-task` : null,
                      validation ? `${titleId}-validation` : null,
                    ]
                      .filter(Boolean)
                      .join(' ') || undefined
                  }
                  onChange={(event) => {
                    setMessage(event.target.value);
                    setValidation('');
                  }}
                  onKeyDown={(event) => {
                    if (
                      event.key === 'Enter' &&
                      !event.shiftKey &&
                      !event.nativeEvent.isComposing &&
                      event.keyCode !== 229
                    ) {
                      event.preventDefault();
                      event.currentTarget.form?.requestSubmit();
                    }
                  }}
                />
              </label>
              <div className="ai-lab-composer-controls">
                {devices.length > 0 && intent !== 'DIAGNOSE' && (
                  <label className="ai-lab-composer-choice ai-lab-composer-choice--device">
                    <span className="ai-lab-sr-only">Thiết bị</span>
                    <span className="ai-lab-composer-choice__icon">
                      <AiIcon name="device" size={15} />
                    </span>
                    <Select
                      disabled={!canAsk}
                      aria-label="Thiết bị"
                      title={intent === 'NEXT_STEP' && taskTitle ? taskTitle : undefined}
                      {...(typeof Select === 'string'
                        ? {}
                        : {
                            displayLabel:
                              (intent === 'NEXT_STEP' ? taskDeviceId || source : source) || 'Lab',
                          })}
                      value={intent === 'NEXT_STEP' ? taskDeviceId || source : source}
                      onChange={(event) => {
                        setSource(event.target.value);
                        setValidation('');
                        if (intent === 'NEXT_STEP' && event.target.value)
                          onSelectDevice?.(event.target.value);
                      }}
                    >
                      <option value="">Toàn bộ lab</option>
                      {devices.map((device) => (
                        <option key={device.id} value={device.id}>
                          {device.name || device.id}
                        </option>
                      ))}
                    </Select>
                  </label>
                )}
                {intent !== 'EXPLAIN_CONCEPT' && (
                  <label className="ai-lab-composer-choice ai-lab-composer-choice--level ai-lab-hint-level">
                    <span
                      className="ai-lab-composer-choice__icon ai-lab-hint-bars"
                      aria-hidden="true"
                    >
                      {[1, 2, 3].map((value) => (
                        <span key={value} data-active={value <= level} />
                      ))}
                    </span>
                    <span className="ai-lab-sr-only">Mức gợi ý</span>
                    <Select
                      disabled={!canAsk}
                      aria-label="Mức gợi ý"
                      {...(typeof Select === 'string' ? {} : { displayLabel: `Mức ${level}/3` })}
                      value={level}
                      onChange={(event) => setLevel(Number(event.target.value))}
                    >
                      <option value={1}>1 · Định hướng</option>
                      <option value={2}>
                        {intent === 'NEXT_STEP' ? '2 · Cú pháp lệnh' : '2 · Kiểm tra cụ thể'}
                      </option>
                      <option value={3}>
                        {intent === 'NEXT_STEP' ? '3 · Lệnh đầy đủ' : '3 · Chi tiết hơn'}
                      </option>
                    </Select>
                  </label>
                )}
                <label className="ai-lab-composer-choice ai-lab-composer-choice--intent">
                  <span className="ai-lab-sr-only">Cách trợ giúp</span>
                  <span className="ai-lab-composer-choice__icon">
                    <AiIcon name={intents.find(([id]) => id === intent)?.[3]} size={15} />
                  </span>
                  <Select
                    disabled={!canAsk}
                    aria-label="Cách trợ giúp"
                    {...(typeof Select === 'string'
                      ? {}
                      : {
                          displayLabel: intents.find(([id]) => id === intent)?.[2],
                        })}
                    value={intent}
                    onChange={(event) => {
                      setIntent(event.target.value);
                      setValidation('');
                    }}
                  >
                    {intents
                      .filter(
                        ([id]) => !state.capabilities || state.capabilities.intents.includes(id)
                      )
                      .map(([id, label]) => (
                        <option key={id} value={id}>
                          {label}
                        </option>
                      ))}
                  </Select>
                </label>
              </div>
            </div>
            {intent === 'DIAGNOSE' && devices.length > 0 && (
              <div className="ai-lab-route">
                {[
                  ['source', 'Từ', 'Thiết bị nguồn', source, setSource],
                  ['target', 'Đến', 'Thiết bị đích', target, setTarget],
                ].map(([key, label, name, value, choose]) => (
                  <div key={key} className="ai-lab-route__row" role="group" aria-label={name}>
                    <span className="ai-lab-route__label" aria-hidden="true">
                      {label}
                    </span>
                    {devices.map((device) => (
                      <button
                        type="button"
                        key={device.id}
                        className="ai-lab-route__pick"
                        aria-pressed={value === device.id}
                        disabled={!canAsk || (key === 'target' && device.id === source)}
                        onClick={() => {
                          choose(device.id);
                          setValidation('');
                        }}
                      >
                        {device.name || device.id}
                      </button>
                    ))}
                  </div>
                ))}
                <p className="ai-lab-route__summary" aria-live="polite">
                  Phân tích kết nối · {source || '…'} → {target || '…'}
                </p>
              </div>
            )}
          </fieldset>
          {(message.length > 1800 ||
            (state.quota && !state.quota.unlimited && state.quota.remaining <= 3)) && (
            <div className="ai-lab-hint-budget">
              {message.length > 1800 && (
                <span className="ai-lab-character-count">{Array.from(message).length}/2000</span>
              )}
              {state.quota && !state.quota.unlimited && state.quota.remaining <= 3 && (
                <span className="ai-lab-remaining">Còn {state.quota.remaining} lượt hôm nay</span>
              )}
            </div>
          )}
          {validation && (
            <p id={`${titleId}-validation`} className="ai-lab-validation" role="alert">
              {validation}
            </p>
          )}
          <div className="ai-lab-composer__actions">
            {state.pending ? (
              <button
                type="button"
                className="ai-lab-stop"
                aria-label="Hủy yêu cầu"
                title="Hủy yêu cầu"
                aria-busy={state.phase === 'sending'}
                disabled={!state.online}
                onClick={() => {
                  void controller.cancel();
                }}
              >
                <AiIcon name="stop" size={16} />
              </button>
            ) : (
              <button
                type="submit"
                aria-label="Gửi câu hỏi"
                className="ai-lab-send"
                disabled={!canAsk}
                aria-busy={Boolean(state.pending)}
              >
                <AiIcon name="send" size={20} />
              </button>
            )}
          </div>
        </form>
      )}
    </aside>
  );
  return modal && Dialog ? (
    <Dialog
      title="Trợ lý AI"
      className={`ai-lab-dialog cli-lab-editor cli-lab-stitch cli-lab-stitch--${theme}${theme === 'dark' ? ' is-dark' : ''}`}
      onClose={onClose}
    >
      {content}
    </Dialog>
  ) : (
    content
  );
}

export default function AiLabPanel(props) {
  return <AiLabPanelScope key={`${props.token}:${props.userId}:${props.attemptId}`} {...props} />;
}
