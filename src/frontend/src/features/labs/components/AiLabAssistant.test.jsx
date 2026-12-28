import React from 'react';
import { createPortal } from 'react-dom';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import AiLabPanel from '@ccna/agent-ui/panel';
import AssistantLoader from '@ccna/agent-ui/loader';
import DropdownSelect from '../../../components/ui/DropdownSelect';
import AnimatedCopyButton from '../../../components/ui/AnimatedCopyButton';
import { capabilities, ids, quota, request, result } from '@ccna/agent-ui/fixtures';

const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
};
// Decorative progress indicators have no accessible role.
// eslint-disable-next-line testing-library/no-node-access
const thinkingIndicator = (node) =>
  node.closest('.ai-lab-activity')?.querySelector('.ai-lab-thinking-spinner') ?? null;
// eslint-disable-next-line testing-library/no-node-access
const activityFor = (node) => node.closest('.ai-lab-activity');
// eslint-disable-next-line testing-library/no-node-access
const messageAvatar = (node) => node.querySelector('.ai-lab-avatar .ai-droid');
let api;
const props = {
  CopyButton: AnimatedCopyButton,
  baseUrl: '/api',
  token: 'synthetic',
  userId: 1,
  attemptId: ids.attempt,
  revision: 3,
  devices: [{ id: 'R1' }, { id: 'PC1' }],
  selectedDeviceId: 'R1',
  onClose: jest.fn(),
};
beforeEach(() => {
  Object.defineProperty(window, 'crypto', {
    configurable: true,
    value: { randomUUID: () => ids.client },
  });
  sessionStorage.clear();
  api = {
    capabilities: jest.fn().mockResolvedValue(capabilities),
    quota: jest.fn().mockResolvedValue({ quota }),
    history: jest.fn().mockResolvedValue({
      conversationId: ids.conversation,
      conversationEpoch: 0,
      items: [],
      nextCursor: null,
    }),
    create: jest.fn().mockResolvedValue(request()),
    recover: jest.fn(),
    read: jest.fn(),
    cancel: jest.fn(),
    feedback: jest
      .fn()
      .mockImplementation(async (_, messageId, input) => ({ messageId, helpful: input.helpful })),
  };
});

test.each(['complete', 'error'])(
  'embedded assistant retains drafts while hidden and reports real activity through %s',
  async (outcome) => {
    const pending = deferred();
    api.create.mockReturnValue(pending.promise);
    const activity = jest.fn();
    const view = render(
      <AiLabPanel {...props} api={api} embedded visible onActivityChange={activity} />
    );
    const input = await screen.findByRole('textbox');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Gửi câu hỏi' })).toBeEnabled());
    fireEvent.change(input, { target: { value: 'Vì sao cần kiểm tra route?' } });
    view.rerender(
      <AiLabPanel {...props} api={api} embedded visible={false} onActivityChange={activity} />
    );
    view.rerender(<AiLabPanel {...props} api={api} embedded visible onActivityChange={activity} />);
    expect(screen.getByRole('textbox')).toBe(input);
    expect(input).toHaveValue('Vì sao cần kiểm tra route?');
    expect(api.capabilities).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('separator', { name: 'Chiều rộng trợ lý' })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Gửi câu hỏi' }));
    await waitFor(() => expect(activity).toHaveBeenLastCalledWith(true));
    expect(screen.getByRole('complementary')).toHaveAttribute('data-ai-state', 'working');
    expect(
      thinkingIndicator(screen.getByRole('status', { name: 'Trạng thái trợ lý' }))
    ).toBeInTheDocument();
    view.rerender(
      <AiLabPanel {...props} api={api} embedded visible={false} onActivityChange={activity} />
    );
    await act(async () => {
      if (outcome === 'complete') pending.resolve(request('COMPLETED', { result }));
      else
        pending.reject(
          Object.assign(new Error('Busy service'), { code: 'AI_CAPACITY_EXHAUSTED', status: 503 })
        );
    });
    await waitFor(() => expect(activity).toHaveBeenLastCalledWith(false));
    const finishedStatus = screen.getByRole('status', { name: 'Trạng thái trợ lý' });
    expect(thinkingIndicator(finishedStatus)).toBeNull();
    expect(screen.getByRole('complementary')).toHaveAttribute(
      'data-ai-state',
      outcome === 'complete' ? 'idle' : 'error'
    );
    expect(
      await screen.findByText(
        outcome === 'complete' ? 'Đã trả lời.' : 'Trợ lý đang bận. Hãy thử lại sau khoảng một phút.'
      )
    ).toBeInTheDocument();
  }
);

test('switching workspace tabs preserves the loaded panel, answer, draft and hint level', async () => {
  const load = jest.fn().mockResolvedValue({ default: AiLabPanel });
  function Tabs() {
    const [active, setActive] = React.useState(true);
    const [headerTarget, setHeaderTarget] = React.useState(null);
    return (
      <>
        <button onClick={() => setActive(false)}>Mục tiêu</button>
        <button onClick={() => setActive(true)}>Mở trợ lý</button>
        <header>{active && <div ref={setHeaderTarget} />}</header>
        <section hidden={!active}>
          <AssistantLoader load={load} embedded>
            {(Panel) => (
              <Panel
                {...props}
                api={api}
                embedded
                visible={active}
                headerTarget={headerTarget}
                renderHeaderAction={createPortal}
              />
            )}
          </AssistantLoader>
        </section>
      </>
    );
  }
  render(<Tabs />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Gửi câu hỏi' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Gửi câu hỏi' }));
  const reply = await screen.findByRole('article', { name: 'Gợi ý từ hệ thống' });
  const feedback = within(reply).getByLabelText('Đánh giá câu trả lời');
  const end = new Event('animationend', { bubbles: true });
  Object.defineProperty(end, 'animationName', { value: 'ai-lab-reply-actions-in' });
  fireEvent(feedback, end);
  expect(reply).not.toHaveAttribute('data-reveal-reply');
  const input = screen.getByRole('textbox');
  fireEvent.change(input, { target: { value: 'Câu hỏi tiếp theo đang soạn' } });
  fireEvent.change(screen.getByRole('combobox', { name: 'Mức gợi ý' }), { target: { value: '2' } });
  for (let turn = 0; turn < 3; turn++) {
    fireEvent.click(screen.getByRole('button', { name: 'Mục tiêu', exact: true }));
    fireEvent.click(screen.getByRole('button', { name: 'Mở trợ lý', exact: true }));
    expect(screen.getByRole('article', { name: 'Gợi ý từ hệ thống' })).toBe(reply);
    expect(reply).not.toHaveAttribute('data-reveal-reply');
    expect(screen.getByRole('textbox')).toBe(input);
    expect(input).toHaveValue('Câu hỏi tiếp theo đang soạn');
    expect(screen.getByRole('combobox', { name: 'Mức gợi ý' })).toHaveValue('2');
    expect(screen.queryByText('Đang tải trợ lý…')).not.toBeInTheDocument();
  }
  expect(load).toHaveBeenCalledTimes(1);
  expect(api.capabilities).toHaveBeenCalledTimes(1);
  expect(api.create).toHaveBeenCalledTimes(1);
});

test('returning to a browser tab revalidates without showing an initial loader or losing content', async () => {
  api.capabilities.mockResolvedValue({ ...capabilities, conversationId: ids.conversation });
  render(<AiLabPanel {...props} api={api} embedded />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Gửi câu hỏi' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Gửi câu hỏi' }));
  const reply = await screen.findByRole('article', { name: 'Gợi ý từ hệ thống' });
  const historyBefore = api.history.mock.calls.length;
  const input = screen.getByRole('textbox');
  fireEvent.change(input, { target: { value: 'Bản nháp trước khi đổi tab' } });
  const refresh = deferred();
  api.capabilities.mockReturnValueOnce(refresh.promise);
  const visibility = jest.spyOn(document, 'visibilityState', 'get');
  try {
    visibility.mockReturnValue('hidden');
    fireEvent(document, new Event('visibilitychange'));
    visibility.mockReturnValue('visible');
    fireEvent(document, new Event('visibilitychange'));
    await waitFor(() => expect(api.capabilities).toHaveBeenCalledTimes(2));
    expect(screen.getByRole('article', { name: 'Gợi ý từ hệ thống' })).toBe(reply);
    expect(input).toHaveValue('Bản nháp trước khi đổi tab');
    expect(screen.queryByText('Đang tải trợ lý…')).not.toBeInTheDocument();
    await act(async () => refresh.resolve({ ...capabilities, conversationId: ids.conversation }));
    await waitFor(() => expect(api.history).toHaveBeenCalledTimes(historyBefore + 1));
    expect(screen.getByRole('textbox')).toBe(input);
    expect(api.create).toHaveBeenCalledTimes(1);
  } finally {
    visibility.mockRestore();
  }
});

test('the standalone header avatar focuses the composer without creating an AI request', async () => {
  render(<AiLabPanel {...props} api={api} />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Gửi câu hỏi' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Đặt câu hỏi cho Trợ lý AI' }));
  expect(screen.getByRole('textbox')).toHaveFocus();
  expect(api.create).not.toHaveBeenCalled();
  expect(screen.getByRole('complementary')).toHaveAttribute('data-ai-state', 'idle');
});

test('embedded assistant uses the host title without a footer options menu', async () => {
  const view = render(<AiLabPanel {...props} api={api} embedded focusRequest={1} />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Gửi câu hỏi' })).toBeEnabled());
  expect(
    screen.queryByRole('button', { name: 'Đặt câu hỏi cho Trợ lý AI' })
  ).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Đóng trợ lý AI' })).not.toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Trợ lý AI' })).not.toBeInTheDocument();
  expect(screen.getByRole('complementary')).toHaveAccessibleName('Trợ lý AI');
  expect(screen.queryByText('Tùy chọn')).not.toBeInTheDocument();
  const input = screen.getByRole('textbox');
  fireEvent.change(input, { target: { value: 'Giữ câu hỏi đang soạn' } });
  view.rerender(<AiLabPanel {...props} api={api} embedded focusRequest={2} />);
  expect(input).toHaveFocus();
  expect(input).toHaveValue('Giữ câu hỏi đang soạn');
  expect(api.capabilities).toHaveBeenCalledTimes(1);
  expect(api.create).not.toHaveBeenCalled();
});

test('Escape closes the embedded assistant when no confirmation is open', async () => {
  const close = jest.fn();
  render(<AiLabPanel {...props} api={api} embedded onClose={close} />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Gửi câu hỏi' })).toBeEnabled());
  expect(screen.queryByText('Tùy chọn')).not.toBeInTheDocument();
  fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Escape' });
  expect(close).toHaveBeenCalledTimes(1);
});

test('server progress stays on the task device and composer Enter submits while Shift/IME do not', async () => {
  const pending = request('RUNNING', {
    progress: {
      streamVersion: 3,
      phase: 'ANALYZING',
      deviceId: 'R2',
      unitStatus: 'RESERVED',
      reasonCode: null,
      deadlineAt: new Date(Date.now() + 60000).toISOString(),
    },
  });
  api.create.mockResolvedValue(pending);
  render(<AiLabPanel {...props} api={api} />);
  const input = await screen.findByRole('textbox');
  await waitFor(() => expect(screen.getByRole('button', { name: 'Gửi câu hỏi' })).toBeEnabled());
  fireEvent.change(input, { target: { value: 'Giúp tôi hiểu bước này' } });
  fireEvent.keyDown(input, { key: 'Enter', shiftKey: true });
  fireEvent.keyDown(input, { key: 'Enter', isComposing: true });
  expect(api.create).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: 'Enter' });
  expect(await screen.findByText('Đang phân tích nhiệm vụ trên R2…')).toBeInTheDocument();
  expect(api.create).toHaveBeenCalledTimes(1);
  expect(input.style.height).not.toBe('');
});

test('streaming progress stays in the content column, pauses its spinner and collapses inside the completed answer', async () => {
  const progress = (version, phase) => ({
    streamVersion: version,
    phase,
    deviceId: 'R1',
    unitStatus: 'RESERVED',
    reasonCode: null,
    deadlineAt: new Date(Date.now() + 60000).toISOString(),
  });
  api.capabilities.mockResolvedValue({ ...capabilities, streaming: true });
  api.create.mockResolvedValue(request('RUNNING', { progress: progress(1, 'PREPARING_CONTEXT') }));
  let channel;
  api.events = jest.fn((_, __, handlers) => {
    channel = handlers;
    return new Promise((resolve) =>
      handlers.signal.addEventListener('abort', resolve, { once: true })
    );
  });
  const view = render(<AiLabPanel {...props} api={api} embedded visible />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Gửi câu hỏi' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Gửi câu hỏi' }));
  await screen.findByText('Đang chuẩn bị ngữ cảnh cho R1…');
  await waitFor(() => expect(api.events).toHaveBeenCalledTimes(1));
  const status = screen.getByRole('status', { name: 'Trạng thái trợ lý' });
  expect(status).toHaveClass('ai-lab-status--working');
  const spinner = thinkingIndicator(status);
  expect(spinner).toBeInTheDocument();
  const avatar = messageAvatar(screen.getByLabelText('Câu trả lời đang xử lý'));
  expect(avatar).toHaveAttribute('data-appearance', 'flower');
  expect(avatar).toHaveAttribute('data-state', 'working');
  expect(avatar).toHaveAttribute('data-paused', 'false');
  expect(activityFor(status)).toHaveAttribute('data-paused', 'false');
  await act(async () =>
    channel.onEvent({ id: '2', data: request('RUNNING', { progress: progress(2, 'ANALYZING') }) })
  );
  expect(status).toHaveTextContent('Đang phân tích nhiệm vụ trên R1…');
  expect(thinkingIndicator(status)).toBe(spinner);
  const timeline = screen.getByRole('list', { name: 'Các bước xử lý đã ghi nhận' });
  expect(within(timeline).getAllByRole('listitem')).toHaveLength(2);
  expect(timeline).toHaveTextContent('Gửi câu hỏi');
  expect(timeline).toHaveTextContent('Chuẩn bị ngữ cảnh · R1');
  view.rerender(<AiLabPanel {...props} api={api} embedded visible={false} />);
  expect(activityFor(status)).toHaveAttribute('data-paused', 'true');
  expect(avatar).toHaveAttribute('data-paused', 'true');
  view.rerender(<AiLabPanel {...props} api={api} embedded visible />);
  expect(avatar).toHaveAttribute('data-paused', 'false');
  expect(api.events).toHaveBeenCalledTimes(1);
  await act(async () => channel.onEvent({ id: '3', data: request() }));
  const finishedStatus = screen.getByRole('status', { name: 'Trạng thái trợ lý' });
  expect(finishedStatus).toHaveTextContent('Đã trả lời.');
  expect(finishedStatus).toHaveClass('ai-lab-sr-only');
  expect(thinkingIndicator(finishedStatus)).toBeNull();
  const reply = screen.getByRole('article', { name: 'Gợi ý từ hệ thống' });
  const steps = within(reply).getByRole('button', { name: 'Đã kiểm tra (3 bước)' });
  expect(steps).toHaveAttribute('aria-expanded', 'false');
  expect(screen.queryByRole('list', { name: 'Các bước xử lý đã ghi nhận' })).toBeNull();
  fireEvent.click(steps);
  expect(steps).toHaveAttribute('aria-expanded', 'true');
  const completedTimeline = within(reply).getByRole('list', { name: 'Các bước xử lý đã ghi nhận' });
  expect(within(completedTimeline).getAllByRole('listitem')).toHaveLength(3);
  expect(completedTimeline).toHaveTextContent('Phân tích · R1');
  fireEvent.click(steps);
  expect(screen.queryByRole('list', { name: 'Các bước xử lý đã ghi nhận' })).toBeNull();
  expect(reply).toHaveAttribute('data-reveal-reply', 'true');
  expect(within(reply).getByText(result.answer.summary)).toHaveClass('ai-lab-reply-accessible');
  expect(within(reply).queryByText('Trợ lý AI')).not.toBeInTheDocument();
  expect(messageAvatar(reply)).toHaveAttribute('data-appearance', 'flower');
  expect(messageAvatar(reply)).toHaveAttribute('data-state', 'default');
  expect(messageAvatar(reply)).toHaveAttribute('data-paused', 'false');
  view.rerender(<AiLabPanel {...props} api={api} embedded visible={false} />);
  expect(messageAvatar(reply)).toHaveAttribute('data-paused', 'true');
  expect(api.create).toHaveBeenCalledTimes(1);
});

test('new chat confirmation keeps the draft until reset is confirmed', async () => {
  api.capabilities.mockResolvedValue({ ...capabilities, conversationId: ids.conversation });
  api.reset = jest.fn().mockResolvedValue({});
  render(<AiLabPanel {...props} api={api} Select={DropdownSelect} />);
  const reset = await screen.findByRole('button', { name: 'Hội thoại mới' });
  await waitFor(() => expect(reset).toBeEnabled());
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Giữ bản nháp này' } });
  fireEvent.click(reset);
  expect(screen.getByRole('group', { name: 'Xác nhận đặt lại hội thoại' })).toBeVisible();
  expect(screen.getByText(/xóa khỏi máy chủ ngay/)).toBeInTheDocument();
  const keep = screen.getByRole('button', { name: 'Giữ hội thoại' });
  expect(keep).toHaveFocus();
  expect(api.reset).not.toHaveBeenCalled();
  fireEvent.click(keep);
  expect(
    screen.queryByRole('group', { name: 'Xác nhận đặt lại hội thoại' })
  ).not.toBeInTheDocument();
  expect(reset).toHaveFocus();
  expect(screen.getByRole('textbox')).toHaveValue('Giữ bản nháp này');
  expect(api.reset).not.toHaveBeenCalled();
});

test('new chat in the host header confirms before resetting and Escape restores focus', async () => {
  api.capabilities.mockResolvedValue({ ...capabilities, conversationId: ids.conversation });
  api.reset = jest.fn().mockResolvedValue({});
  render(<header aria-label="Thao tác trợ lý" />);
  const header = screen.getByRole('banner', { name: 'Thao tác trợ lý' });
  render(
    <AiLabPanel
      {...props}
      api={api}
      embedded
      headerTarget={header}
      renderHeaderAction={createPortal}
    />
  );
  const trigger = await within(header).findByRole('button', { name: 'Hội thoại mới' });
  await waitFor(() => expect(trigger).toBeEnabled());
  fireEvent.click(trigger);
  const confirmation = screen.getByRole('group', { name: 'Xác nhận đặt lại hội thoại' });
  expect(within(confirmation).getByRole('button', { name: 'Giữ hội thoại' })).toHaveFocus();
  expect(api.reset).not.toHaveBeenCalled();
  fireEvent.keyDown(confirmation, { key: 'Escape' });
  expect(trigger).toHaveFocus();
  expect(props.onClose).not.toHaveBeenCalled();
  fireEvent.click(trigger);
  fireEvent.click(screen.getByRole('button', { name: 'Xóa và bắt đầu lại' }));
  await waitFor(() => expect(api.reset).toHaveBeenCalledTimes(1));
  await waitFor(() => expect(screen.getByRole('textbox')).toHaveFocus());
  expect(api.create).not.toHaveBeenCalled();
});

test('cancel stays enabled outside the disabled composer fields while a request is running', async () => {
  api.create.mockResolvedValue(request('RUNNING'));
  api.cancel.mockResolvedValue(request('CANCELLED'));
  render(<AiLabPanel {...props} api={api} Select={DropdownSelect} />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Gửi câu hỏi' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Gửi câu hỏi' }));
  const cancel = await screen.findByRole('button', { name: 'Hủy yêu cầu' });
  expect(cancel).toBeEnabled();
  expect(screen.getByRole('combobox', { name: 'Thiết bị' })).toBeDisabled();
  expect(screen.getByRole('combobox', { name: 'Cách trợ giúp' })).toBeDisabled();
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
  fireEvent.click(cancel);
  await waitFor(() =>
    expect(api.cancel).toHaveBeenCalledWith(ids.attempt, ids.request, expect.anything())
  );
  await waitFor(() => expect(screen.getByRole('button', { name: 'Gửi câu hỏi' })).toBeEnabled());
});

test('app dropdown adapter renders styled listboxes for intent, device, hints and feedback', async () => {
  api.create.mockResolvedValue(request('COMPLETED', { result }));
  render(<AiLabPanel {...props} api={api} Select={DropdownSelect} />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Gửi câu hỏi' })).toBeEnabled());
  expect(screen.getByRole('combobox', { name: 'Cách trợ giúp' }).textContent).toBe('Gợi ý');
  fireEvent.click(screen.getByRole('combobox', { name: 'Cách trợ giúp' }));
  const closeCalls = props.onClose.mock.calls.length;
  fireEvent.keyDown(screen.getByRole('combobox', { name: 'Cách trợ giúp' }), { key: 'Escape' });
  expect(props.onClose).toHaveBeenCalledTimes(closeCalls);
  expect(screen.getByRole('combobox', { name: 'Thiết bị' })).toHaveAttribute(
    'aria-haspopup',
    'listbox'
  );
  fireEvent.click(screen.getByRole('combobox', { name: 'Cách trợ giúp' }));
  fireEvent.click(await screen.findByRole('option', { name: 'Phân tích kết nối' }));
  fireEvent.click(
    within(screen.getByRole('group', { name: 'Thiết bị đích' })).getByRole('button', {
      name: 'PC1',
    })
  );
  expect(screen.getByRole('combobox', { name: 'Cách trợ giúp' }).textContent).toBe('Kết nối');
  expect(screen.queryByText('Đổi thiết bị · gợi ý mức 1')).not.toBeInTheDocument();
  expect(screen.queryByRole('combobox', { name: 'Thiết bị' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('combobox', { name: 'Mức gợi ý' }));
  fireEvent.click(await screen.findByRole('option', { name: '2 · Kiểm tra cụ thể' }));
  expect(screen.getByRole('combobox', { name: 'Mức gợi ý' }).textContent).toBe('Mức 2/3');
  fireEvent.click(screen.getByRole('button', { name: 'Gửi câu hỏi' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Chưa hữu ích' }));
  fireEvent.click(screen.getByRole('combobox', { name: 'Lý do đánh giá' }));
  fireEvent.click(await screen.findByRole('option', { name: 'Nhầm thiết bị' }));
  fireEvent.click(screen.getByRole('button', { name: 'Gửi đánh giá' }));
  await waitFor(() =>
    expect(api.feedback).toHaveBeenCalledWith(
      ids.attempt,
      expect.any(String),
      { helpful: false, reasonCode: 'WRONG_DEVICE' },
      expect.anything()
    )
  );
});

test('empty → independent pending → safe answer, copy and feedback; no AI command execution', async () => {
  const answer = JSON.parse(JSON.stringify(result));
  answer.answer.summary =
    '<img src="https://evil.invalid/a" onerror="alert(1)"><script>alert(2)</script> [x](javascript:alert(3))';
  const pending = deferred();
  api.create.mockReturnValue(pending.promise);
  const writeText = jest.fn().mockResolvedValue();
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  render(
    <>
      <button>Terminal độc lập</button>
      <AiLabPanel {...props} api={api} />
    </>
  );
  await waitFor(() => expect(screen.getByRole('button', { name: 'Gửi câu hỏi' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Gửi câu hỏi' }));
  expect(screen.getByRole('button', { name: 'Terminal độc lập' })).toBeEnabled();
  expect(await screen.findByText('Đang gửi câu hỏi…')).toBeInTheDocument();
  expect(within(screen.getByRole('log')).getByText('Đang gửi câu hỏi…')).toBeInTheDocument();
  expect(screen.getByRole('article', { name: 'Câu hỏi của bạn' })).toHaveTextContent(
    'Gợi ý bước tiếp theo'
  );
  await act(async () => pending.resolve(request('COMPLETED', { result: answer })));
  const message = await screen.findByRole('article', { name: 'Gợi ý từ hệ thống' });
  expect(within(message).getByText(answer.answer.summary)).toBeInTheDocument();
  // Security assertion also inspects elements which have no accessible role.
  // eslint-disable-next-line testing-library/no-node-access
  expect(message.querySelector('script, img, a[href^="javascript:"]')).toBeNull();
  expect(within(message).queryByRole('button', { name: 'Chạy' })).not.toBeInTheDocument();
  fireEvent.click(within(message).getByRole('button', { name: 'Sao chép' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith('show ip interface brief'));
  fireEvent.click(within(message).getByRole('button', { name: 'Sao chép câu trả lời' }));
  await waitFor(() =>
    expect(writeText).toHaveBeenLastCalledWith(
      [
        answer.answer.summary,
        answer.answer.nextSteps[0].text,
        'show ip interface brief',
        answer.answer.verification,
      ].join('\n\n')
    )
  );
  fireEvent.click(within(message).getByRole('button', { name: 'Hữu ích' }));
  expect(await within(message).findByText('Đã lưu đánh giá.')).toBeInTheDocument();
});

test('inline Markdown, warning metadata and retry preserve the existing response callbacks', async () => {
  const answer = {
    ...result,
    answer: {
      ...result.answer,
      claimType: 'INSUFFICIENT_CONTEXT',
      summary:
        'Kiểm tra `R1` bằng `show ip interface brief` và **địa chỉ IPv4**. <img src=x onerror=alert(1)>',
    },
    focus: {
      taskId: 'task-ipv4',
      deviceId: 'R1',
      title: 'R1 · R1 ping được 4.4.4.4',
      verification: 'Chạy `ping 4.4.4.4` trên R1.',
    },
  };
  api.create.mockResolvedValue(request('COMPLETED', { result: answer }));
  render(<AiLabPanel {...props} api={api} taskId="task-ipv4" taskDeviceId="R1" />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Gửi câu hỏi' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Gửi câu hỏi' }));
  const reply = await screen.findByRole('article', { name: 'Gợi ý từ hệ thống' });
  expect(within(reply).getByText('Thiếu dữ liệu')).toHaveAttribute('data-warning', 'true');
  expect(within(reply).queryByText(answer.focus.title)).not.toBeInTheDocument();
  expect(within(reply).queryByText('Trợ lý AI')).not.toBeInTheDocument();
  expect(
    within(reply)
      .getAllByText('R1')
      .some((node) => node.tagName === 'CODE')
  ).toBe(true);
  expect(within(reply).getByText('địa chỉ IPv4').tagName).toBe('STRONG');
  // eslint-disable-next-line testing-library/no-node-access
  expect(reply.querySelector('img, script')).toBeNull();
  fireEvent.click(within(reply).getByRole('button', { name: 'Tạo lại câu trả lời' }));
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(2));
  expect(api.create.mock.calls[1][1]).toMatchObject({
    intent: 'NEXT_STEP',
    requestedHintLevel: 1,
    selectedDeviceId: 'R1',
    taskId: 'task-ipv4',
  });
});

test('live revision changes mark answer stale without automatically asking again', async () => {
  const view = render(<AiLabPanel {...props} api={api} />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Gửi câu hỏi' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Gửi câu hỏi' }));
  await screen.findByRole('article', { name: 'Gợi ý từ hệ thống' });
  view.rerender(<AiLabPanel {...props} revision={4} api={api} />);
  expect(
    screen.getByText(/Dựa trên cấu hình trước đó. Bạn đã thao tác thêm 1 lần trên lab/)
  ).toBeInTheDocument();
  expect(screen.getByText('Bản cũ')).toBeInTheDocument();
  expect(screen.getByText('Dùng 1 lượt')).toBeInTheDocument();
  expect(api.create).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', { name: 'Kiểm tra lại', exact: true }));
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(2));
  expect(api.create.mock.calls[1][1].expectedRevision).toBe(4);
});

test('diagnose needs a source and target and concept needs a question', async () => {
  render(<AiLabPanel {...props} api={api} />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Gửi câu hỏi' })).toBeEnabled());
  fireEvent.change(screen.getByRole('combobox', { name: 'Cách trợ giúp' }), {
    target: { value: 'DIAGNOSE' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Gửi câu hỏi' }));
  expect(screen.getByRole('alert')).toHaveTextContent('Chọn thiết bị nguồn');
  expect(api.create).not.toHaveBeenCalled();
  const target = screen.getByRole('group', { name: 'Thiết bị đích' });
  expect(within(target).getByRole('button', { name: 'R1' })).toBeDisabled();
  fireEvent.click(within(target).getByRole('button', { name: 'PC1' }));
  expect(within(target).getByRole('button', { name: 'PC1' })).toHaveAttribute(
    'aria-pressed',
    'true'
  );
  expect(screen.getByText('Phân tích kết nối · R1 → PC1')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Gửi câu hỏi' }));
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
  expect(api.create.mock.calls[0][1]).toMatchObject({
    intent: 'DIAGNOSE',
    selectedDeviceId: 'R1',
    target: { deviceId: 'PC1' },
  });
});

test('regenerate repeats the original question and literal asterisks stay visible', async () => {
  const summary = 'Kết quả 256 * (10 + 20) * 2, route S* và O*E2, từ *metric*.';
  api.create.mockResolvedValue(
    request('COMPLETED', { result: { ...result, answer: { ...result.answer, summary } } })
  );
  render(<AiLabPanel {...props} api={api} />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Gửi câu hỏi' })).toBeEnabled());
  fireEvent.change(screen.getByRole('combobox', { name: 'Cách trợ giúp' }), {
    target: { value: 'EXPLAIN_CONCEPT' },
  });
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Metric là gì?' } });
  fireEvent.click(screen.getByRole('button', { name: 'Gửi câu hỏi' }));
  const reply = await screen.findByRole('article', { name: 'Gợi ý từ hệ thống' });
  expect(reply).toHaveTextContent('256 * (10 + 20) * 2, route S* và O*E2, từ metric.');
  fireEvent.click(within(reply).getByRole('button', { name: 'Tạo lại câu trả lời' }));
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(2));
  const second = api.create.mock.calls[1][1];
  expect(second).toMatchObject({ intent: 'EXPLAIN_CONCEPT', message: 'Metric là gì?' });
});

test('new auth/attempt scope has no old content before late network responses settle', async () => {
  const late = deferred();
  api.create.mockReturnValue(late.promise);
  const view = render(<AiLabPanel {...props} api={api} />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Gửi câu hỏi' })).toBeEnabled());
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'PRIVATE_DRAFT_A' } });
  fireEvent.click(screen.getByRole('button', { name: 'Gửi câu hỏi' }));
  const other = { ...api, capabilities: jest.fn().mockResolvedValue(capabilities) };
  view.rerender(<AiLabPanel {...props} userId={2} token="second" api={other} />);
  await act(async () => late.resolve(request()));
  expect(screen.queryByText(result.answer.summary)).not.toBeInTheDocument();
  expect(screen.getByRole('textbox')).toHaveValue('');
});

test('empty-state action focuses the question and concept validation clears on input', async () => {
  render(<AiLabPanel {...props} api={api} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Bắt đầu: Giải thích khái niệm' }));
  // BE-08: the learner sees what goes to the AI and how long the chat is kept.
  expect(screen.getByText(/tự xóa sau 90 ngày không hỏi thêm/)).toBeInTheDocument();
  const question = screen.getByRole('textbox', { name: 'Khái niệm cần giải thích' });
  expect(question).toHaveFocus();
  fireEvent.click(screen.getByRole('button', { name: 'Gửi câu hỏi' }));
  expect(question).toHaveAttribute('aria-invalid', 'true');
  expect(api.create).not.toHaveBeenCalled();
  fireEvent.change(question, { target: { value: 'Default gateway là gì?' } });
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Gửi câu hỏi' }));
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
  expect(api.create.mock.calls[0][1]).toMatchObject({
    intent: 'EXPLAIN_CONCEPT',
    message: 'Default gateway là gì?',
  });
});

test('changing the source clears a diagnosis target that is now the same device', async () => {
  render(<AiLabPanel {...props} api={api} />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Gửi câu hỏi' })).toBeEnabled());
  fireEvent.change(screen.getByRole('combobox', { name: 'Cách trợ giúp' }), {
    target: { value: 'DIAGNOSE' },
  });
  const source = screen.getByRole('group', { name: 'Thiết bị nguồn' });
  const target = screen.getByRole('group', { name: 'Thiết bị đích' });
  fireEvent.click(within(target).getByRole('button', { name: 'PC1' }));
  fireEvent.click(within(source).getByRole('button', { name: 'PC1' }));
  expect(within(target).getByRole('button', { name: 'PC1' })).toHaveAttribute(
    'aria-pressed',
    'false'
  );
  fireEvent.click(screen.getByRole('button', { name: 'Gửi câu hỏi' }));
  expect(api.create).not.toHaveBeenCalled();
});

test('offline keeps draft, and incoming answers never scroll away from older reading', async () => {
  const late = deferred();
  api.create.mockReturnValue(late.promise);
  render(<AiLabPanel {...props} api={api} />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Gửi câu hỏi' })).toBeEnabled());
  fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Draft in this tab' } });
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
  fireEvent(window, new Event('offline'));
  expect(screen.getByRole('textbox')).toHaveValue('Draft in this tab');
  expect(screen.getByRole('button', { name: 'Gửi câu hỏi' })).toBeDisabled();
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  fireEvent(window, new Event('online'));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Gửi câu hỏi' })).toBeEnabled());
  const history = screen.getByLabelText('Lịch sử trợ lý AI');
  Object.defineProperties(history, {
    scrollHeight: { configurable: true, value: 1000 },
    clientHeight: { configurable: true, value: 100 },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Gửi câu hỏi' }));
  history.scrollTop = 200;
  fireEvent.scroll(history);
  await act(async () => late.resolve(request()));
  expect(history.scrollTop).toBe(200);
  expect(screen.getByRole('button', { name: 'Tin mới ↓' })).toBeInTheDocument();
});

test('unlimited local quota renders clearly and permits a question and its reply', async () => {
  const unlimited = { unlimited: true, remaining: null, reserved: 0, resetAt: null };
  api.quota.mockResolvedValue({ quota: unlimited });
  api.create.mockResolvedValue(request('COMPLETED', { quota: unlimited }));
  render(<AiLabPanel {...props} api={api} embedded />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Gửi câu hỏi' })).toBeEnabled());
  expect(screen.queryByText(/Còn .*lượt/)).not.toBeInTheDocument();
  expect(screen.queryByText(/dùng hết lượt/)).not.toBeInTheDocument();
  fireEvent.change(screen.getByRole('textbox'), {
    target: { value: 'Default gateway dùng khi nào?' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Gửi câu hỏi' }));
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
  await screen.findByText(result.answer.summary);
  expect(screen.queryByText(/lượt/)).not.toBeInTheDocument();
});

test('remaining questions appear only when the daily quota is nearly used up', async () => {
  api.quota.mockResolvedValue({ quota: { ...quota, remaining: 2 } });
  render(<AiLabPanel {...props} api={api} embedded />);
  expect(await screen.findByText('Còn 2 lượt hôm nay')).toBeInTheDocument();
});

test('quota/disabled states cannot send; Escape closes the assistant', async () => {
  api.quota.mockResolvedValue({ quota: { ...quota, remaining: 0 } });
  const close = jest.fn();
  render(<AiLabPanel {...props} api={api} onClose={close} />);
  await screen.findByText('Bạn đã dùng hết lượt hôm nay');
  expect(screen.getByText(/Terminal và chấm bài vẫn dùng được/)).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Gửi câu hỏi' })).toBeDisabled();
  fireEvent.keyDown(screen.getByRole('complementary'), { key: 'Escape' });
  expect(close).toHaveBeenCalledTimes(1);
  expect(api.create).not.toHaveBeenCalled();
});

test('shared budget pause blocks new questions and keeps saved replies readable', async () => {
  api.capabilities.mockResolvedValue({ ...capabilities, conversationId: ids.conversation });
  api.quota.mockRejectedValueOnce(
    Object.assign(new Error('Budget paused'), { status: 503, code: 'AI_BUDGET_PAUSED' })
  );
  api.history.mockResolvedValue({
    conversationId: ids.conversation,
    conversationEpoch: 0,
    items: [
      {
        messageId: ids.message,
        requestId: ids.request,
        role: 'ASSISTANT',
        result,
        sourceRevision: 3,
        responseMode: 'LLM',
        createdAt: capabilities.serverTime,
      },
    ],
    nextCursor: null,
  });

  render(<AiLabPanel {...props} api={api} embedded />);
  expect(await screen.findByRole('alert')).toHaveTextContent('giới hạn sử dụng chung');
  expect(await screen.findByText(result.answer.summary)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Gửi câu hỏi' })).not.toBeInTheDocument();
  expect(screen.queryByText(/Còn \d+ lượt/)).not.toBeInTheDocument();

  fireEvent.click(screen.getByRole('button', { name: 'Kiểm tra lại hạn mức' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Gửi câu hỏi' })).toBeEnabled());
  expect(screen.queryByText(/Còn \d+ lượt/)).not.toBeInTheDocument();
  expect(api.create).not.toHaveBeenCalled();
});

test('panel width supports keyboard controls and persists only a numeric preference', async () => {
  const originalWidth = window.innerWidth;
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
  const change = jest.fn();
  render(<AiLabPanel {...props} api={api} onWidthChange={change} />);
  const separator = screen.getByRole('separator', { name: 'Chiều rộng trợ lý' });
  const before = Number(separator.getAttribute('aria-valuenow'));
  fireEvent.keyDown(separator, { key: 'ArrowLeft' });
  await waitFor(() => expect(change).toHaveBeenLastCalledWith(before + 24));
  expect(localStorage.getItem('ccna.ai.panel-width.v1')).toBe(String(before + 24));
  fireEvent.keyDown(separator, { key: 'Home' });
  expect(separator).toHaveAttribute('aria-valuenow', '320');
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
});

test('insufficient context offers a specific action without another model call', async () => {
  api.create.mockResolvedValue(
    request('COMPLETED', {
      result: { ...result, answer: { ...result.answer, claimType: 'INSUFFICIENT_CONTEXT' } },
    })
  );
  render(<AiLabPanel {...props} api={api} />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Gửi câu hỏi' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'Gửi câu hỏi' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Bổ sung thông tin' }));
  expect(screen.getByRole('combobox', { name: 'Cách trợ giúp' })).toHaveValue('DIAGNOSE');
  expect(screen.getByRole('textbox')).toHaveFocus();
  expect(api.create).toHaveBeenCalledTimes(1);
});

test('a smaller viewport constrains the panel without overwriting the preferred desktop width', async () => {
  const originalWidth = window.innerWidth;
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
  localStorage.setItem('ccna.ai.panel-width.v1', '560');
  render(<AiLabPanel {...props} api={api} />);
  const separator = screen.getByRole('separator', { name: 'Chiều rộng trợ lý' });
  expect(separator).toHaveAttribute('aria-valuenow', '480');
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 375 });
  fireEvent(window, new Event('resize'));
  expect(separator).toHaveAttribute('aria-valuenow', '320');
  expect(localStorage.getItem('ccna.ai.panel-width.v1')).toBe('560');
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 });
  fireEvent(window, new Event('resize'));
  expect(separator).toHaveAttribute('aria-valuenow', '480');
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
});

test('assistant defaults to the current device and follows terminal selection without resending', async () => {
  const view = render(<AiLabPanel {...props} selectedDeviceId="" api={api} />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Gửi câu hỏi' })).toBeEnabled());
  expect(screen.getByRole('combobox', { name: 'Thiết bị' })).toHaveValue('R1');
  view.rerender(<AiLabPanel {...props} selectedDeviceId="PC1" api={api} />);
  expect(screen.getByRole('combobox', { name: 'Thiết bị' })).toHaveValue('PC1');
  expect(api.create).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Gửi câu hỏi' }));
  await waitFor(() =>
    expect(api.create).toHaveBeenCalledWith(
      props.attemptId,
      expect.objectContaining({ selectedDeviceId: 'PC1' }),
      expect.anything()
    )
  );
});

test('NEXT_STEP uses the task device, advances levels and cannot escalate an old task on a new device', async () => {
  const focused = {
    ...result,
    focus: {
      taskId: 'as-r2',
      deviceId: 'R2',
      title: 'R2: bật EIGRP AS 1',
      verification: 'Routing process trên R2 dùng AS 1.',
    },
    answer: { ...result.answer, hintLevel: 1, nextSteps: [] },
  };
  api.create.mockResolvedValue(request('COMPLETED', { result: focused }));
  const config = {
    ...props,
    devices: [{ id: 'R1' }, { id: 'R2' }],
    taskId: 'as-r2',
    taskDeviceId: 'R2',
    taskTitle: 'R2: bật EIGRP AS 1',
  };
  const view = render(<AiLabPanel {...config} api={api} />);
  await waitFor(() => expect(screen.getByRole('button', { name: 'Gửi câu hỏi' })).toBeEnabled());
  expect(screen.getByRole('combobox', { name: 'Thiết bị' })).toHaveValue('R2');
  fireEvent.click(screen.getByRole('button', { name: 'Gửi câu hỏi' }));
  const more = await screen.findByRole('button', { name: 'Gợi ý rõ hơn (mức 2)' });
  expect(api.create.mock.calls[0][1]).toMatchObject({
    taskId: 'as-r2',
    selectedDeviceId: 'R2',
    requestedHintLevel: 1,
  });
  fireEvent.click(more);
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(2));
  expect(api.create.mock.calls[1][1]).toMatchObject({
    taskId: 'as-r2',
    selectedDeviceId: 'R2',
    requestedHintLevel: 2,
  });
  view.rerender(
    <AiLabPanel
      {...config}
      taskId="as-r1"
      taskDeviceId="R1"
      taskTitle="R1: bật EIGRP AS 1"
      api={api}
    />
  );
  expect(screen.queryByRole('button', { name: 'Gợi ý rõ hơn (mức 2)' })).not.toBeInTheDocument();
  expect(screen.getByRole('combobox', { name: 'Thiết bị' })).toHaveValue('R1');
  expect(screen.getByRole('combobox', { name: 'Mức gợi ý' })).toHaveValue('1');
});

test.each([false, true])(
  'command actions distinguish a complete command from a syntax template (%s)',
  async (template) => {
    const command = {
      commandId: 'cmd_test',
      deviceId: 'R2',
      mode: 'GLOBAL_CONFIG',
      command: template ? 'router eigrp <AS>' : 'router eigrp 1',
      ...(template ? { template: true } : {}),
    };
    const focused = {
      ...result,
      focus: {
        taskId: 'as-r2',
        deviceId: 'R2',
        title: 'R2: bật EIGRP AS 1',
        verification: 'R2 dùng AS 1.',
      },
      commands: [command],
      answer: {
        ...result.answer,
        hintLevel: template ? 2 : 3,
        nextSteps: template
          ? [{ text: 'Tạo routing process trên R2.', commandId: command.commandId }]
          : [],
      },
    };
    api.create.mockResolvedValue(request('COMPLETED', { result: focused }));
    render(<AiLabPanel {...props} taskId="as-r2" taskDeviceId="R2" api={api} />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Gửi câu hỏi' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Gửi câu hỏi' }));
    await screen.findByText(command.command);
    expect(screen.queryByRole('button', { name: /Đưa vào terminal/ })).not.toBeInTheDocument();
    expect(Boolean(screen.queryByRole('button', { name: 'Sao chép' }))).toBe(!template);
  }
);

describe('FE-03 failure, hint and review states', () => {
  const historyWith = (items) =>
    api.history.mockResolvedValue({
      conversationId: ids.conversation,
      conversationEpoch: 0,
      items,
      nextCursor: null,
    });

  test('an expired question explains the free turn and resends only on request', async () => {
    api.create.mockResolvedValueOnce(request('EXPIRED')).mockResolvedValueOnce(
      request('COMPLETED', {
        requestId: '77777777-7777-4777-8777-777777777777',
        result: { ...result, messageId: '88888888-8888-4888-8888-888888888888' },
      })
    );
    render(<AiLabPanel {...props} api={api} embedded />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Gửi câu hỏi' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Gửi câu hỏi' }));
    expect(await screen.findByText('Câu hỏi chưa được xử lý kịp')).toBeInTheDocument();
    expect(screen.getByText(/Bạn không mất lượt nào/)).toBeInTheDocument();
    expect(api.create).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: 'Gửi lại' }));
    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(2));
    expect(api.create.mock.calls[1][1]).toMatchObject({
      intent: 'NEXT_STEP',
      selectedDeviceId: 'R1',
    });
    expect(await screen.findByText(result.answer.summary)).toBeInTheDocument();
    expect(screen.queryByText('Câu hỏi chưa được xử lý kịp')).not.toBeInTheDocument();
  });

  test('an expired notice can be dismissed without sending', async () => {
    api.create.mockResolvedValueOnce(request('EXPIRED'));
    render(<AiLabPanel {...props} api={api} embedded />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Gửi câu hỏi' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Gửi câu hỏi' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Bỏ qua' }));
    expect(screen.queryByText('Câu hỏi chưa được xử lý kịp')).not.toBeInTheDocument();
    expect(api.create).toHaveBeenCalledTimes(1);
  });

  test('a proxy page offers a status check and the request code, never a new question', async () => {
    api.create.mockRejectedValue(
      Object.assign(new Error('AI_PROXY_ERROR'), { status: 502, code: 'AI_PROXY_ERROR' })
    );
    api.recover.mockResolvedValue(request('COMPLETED', { result }));
    render(<AiLabPanel {...props} api={api} embedded />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Gửi câu hỏi' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Gửi câu hỏi' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Máy chủ đang trả lời bất thường');
    expect(alert).toHaveTextContent('Chưa biết câu hỏi đã được nhận hay chưa');
    expect(alert).toHaveTextContent(`Mã yêu cầu: ${ids.client.slice(0, 8)}`);
    expect(within(alert).queryByRole('button', { name: 'Thử lại' })).not.toBeInTheDocument();
    fireEvent.click(within(alert).getByRole('button', { name: 'Kiểm tra trạng thái' }));
    expect(await screen.findByText(result.answer.summary)).toBeInTheDocument();
    expect(api.create).toHaveBeenCalledTimes(1);
    expect(api.recover).toHaveBeenCalledWith(ids.attempt, ids.client, expect.anything());
  });

  test('an unknown outcome shows the labelled system hint and only re-reads status', async () => {
    api.create.mockResolvedValue(
      request('OUTCOME_UNKNOWN', { responseMode: 'DETERMINISTIC', result })
    );
    api.read.mockResolvedValue(request('OUTCOME_UNKNOWN', { responseMode: 'DETERMINISTIC', result }));
    render(<AiLabPanel {...props} api={api} embedded />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Gửi câu hỏi' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Gửi câu hỏi' }));
    expect(await screen.findByText('Chưa xác nhận được câu trả lời của AI')).toBeInTheDocument();
    expect(screen.getByText('Gợi ý có sẵn của hệ thống, không phải AI')).toBeInTheDocument();
    expect(screen.getByText(/không tốn thêm lượt nào/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Kiểm tra lại trạng thái' }));
    await waitFor(() => expect(api.read).toHaveBeenCalledTimes(1));
    expect(api.create).toHaveBeenCalledTimes(1);
  });

  test('a paused assistant keeps the composer visible but closed, and practice stays usable', async () => {
    api.capabilities.mockRejectedValueOnce(
      Object.assign(new Error('AI_DISABLED'), { status: 503, code: 'AI_DISABLED' })
    );
    render(
      <>
        <button>Terminal độc lập</button>
        <AiLabPanel {...props} api={api} embedded />
      </>
    );
    expect(
      await screen.findByText('Trợ lý AI đang tạm tắt. Bạn vẫn thực hành và chấm bài bình thường.')
    ).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox')).toHaveAttribute(
      'placeholder',
      'Trợ lý sẽ nhận câu hỏi khi được bật lại'
    );
    expect(screen.getByRole('button', { name: 'Gửi câu hỏi' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Terminal độc lập' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Gửi câu hỏi' })).toBeEnabled());
    expect(screen.queryByText(/đang tạm tắt/)).not.toBeInTheDocument();
  });

  test('sending too fast says how long to wait and that no turn was used', async () => {
    api.create.mockRejectedValue(
      Object.assign(new Error('AI_USER_RATE_LIMITED'), {
        status: 429,
        code: 'AI_USER_RATE_LIMITED',
        retryAfterMs: 30000,
      })
    );
    render(<AiLabPanel {...props} api={api} embedded />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Gửi câu hỏi' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'Gửi câu hỏi' }));
    expect(await screen.findByText('Bạn gửi hơi nhanh')).toBeInTheDocument();
    expect(screen.getByText('Hãy đợi 30 giây rồi gửi. Lượt của bạn không bị trừ.')).toBeInTheDocument();
  });

  test('offline shows a banner, keeps the draft and does not send twice', async () => {
    render(<AiLabPanel {...props} api={api} embedded />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Gửi câu hỏi' })).toBeEnabled());
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'Ping vẫn lỗi' } });
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
    fireEvent(window, new Event('offline'));
    expect(
      screen.getByText('Mất kết nối. Terminal vẫn chạy; câu bạn đang soạn được giữ trong tab này.')
    ).toBeInTheDocument();
    expect(screen.getByRole('textbox')).toHaveValue('Ping vẫn lỗi');
    expect(screen.getByRole('button', { name: 'Gửi câu hỏi' })).toBeDisabled();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    fireEvent(window, new Event('online'));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Gửi câu hỏi' })).toBeEnabled());
    expect(screen.queryByText(/Mất kết nối/)).not.toBeInTheDocument();
    expect(api.create).not.toHaveBeenCalled();
  });

  test('stale answers in history name the time asked and keep the label after another question', async () => {
    api.capabilities.mockResolvedValue({ ...capabilities, conversationId: ids.conversation });
    historyWith([
      {
        messageId: '66666666-6666-4666-8666-666666666666',
        requestId: ids.request,
        role: 'USER',
        content: 'NEXT_STEP',
        createdAt: '2026-10-28T09:02:00.000Z',
      },
      {
        messageId: ids.message,
        requestId: ids.request,
        role: 'ASSISTANT',
        result,
        sourceRevision: 3,
        responseMode: 'LLM',
        createdAt: '2026-10-28T09:02:05.000Z',
      },
    ]);
    const asked = new Date('2026-10-28T09:02:00.000Z').toLocaleTimeString('vi-VN', {
      hour: '2-digit',
      minute: '2-digit',
    });
    render(<AiLabPanel {...props} revision={6} api={api} embedded />);
    expect(
      await screen.findByText(
        `Dựa trên cấu hình lúc ${asked}. Bạn đã thao tác thêm 3 lần trên lab từ lúc đó, nên câu trả lời này có thể không còn đúng.`
      )
    ).toBeInTheDocument();
    api.create.mockResolvedValue(
      request('COMPLETED', {
        requestId: '77777777-7777-4777-8777-777777777777',
        sourceRevision: 6,
        currentRevision: 6,
        result: { ...result, messageId: '88888888-8888-4888-8888-888888888888' },
      })
    );
    fireEvent.click(screen.getByRole('button', { name: 'Gửi câu hỏi' }));
    await waitFor(() => expect(api.create).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getAllByText(result.answer.summary)).toHaveLength(2));
    expect(screen.getAllByText('Bản cũ')).toHaveLength(1);
  });

  test('older questions without an answer say that no turn was used', async () => {
    api.capabilities.mockResolvedValue({ ...capabilities, conversationId: ids.conversation });
    historyWith([
      {
        messageId: '66666666-6666-4666-8666-666666666666',
        requestId: ids.request,
        role: 'USER',
        content: 'Vì sao R1 không có route?',
        createdAt: '2026-10-28T08:41:00.000Z',
      },
    ]);
    render(<AiLabPanel {...props} api={api} embedded />);
    expect(await screen.findByText('Chưa có câu trả lời · không trừ lượt')).toBeInTheDocument();
  });

  test('review mode keeps history readable and offers no way to ask or rate', async () => {
    api.capabilities.mockResolvedValue({ ...capabilities, conversationId: ids.conversation });
    api.track = jest.fn().mockResolvedValue({ recorded: true });
    historyWith([
      {
        messageId: ids.message,
        requestId: ids.request,
        role: 'ASSISTANT',
        result,
        sourceRevision: 3,
        responseMode: 'LLM',
        createdAt: capabilities.serverTime,
      },
    ]);
    const exit = jest.fn();
    render(<AiLabPanel {...props} api={api} embedded readOnly="replay" onExitReadOnly={exit} />);
    expect(await screen.findByText(result.answer.summary)).toBeInTheDocument();
    expect(
      screen.getByText('Chế độ xem lại · chỉ đọc, không gửi câu hỏi mới')
    ).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Gửi câu hỏi' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Hữu ích' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Tạo lại câu trả lời' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sao chép câu trả lời' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Về bài lab đang làm' }));
    expect(exit).toHaveBeenCalledTimes(1);
    expect(api.track).not.toHaveBeenCalled();
    expect(api.create).not.toHaveBeenCalled();
  });
});
