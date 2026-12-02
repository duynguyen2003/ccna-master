import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import LabStageCommands from './LabStageCommands';
import LabNextStepCard from './LabNextStepCard';
import LabScoreFooter from './LabScoreFooter';

const steps = [
  {
    id: 'eigrp',
    title: 'Cấu hình EIGRP',
    commands: [
      { deviceId: 'R1', command: 'configure terminal' },
      { deviceId: 'R2', command: 'enable' },
      { deviceId: 'R1', command: 'router eigrp 1' },
      { deviceId: 'R1', command: 'router eigrp 1' },
      { deviceId: null, command: 'show version' },
    ],
  },
];

const openStage = () => {
  fireEvent.click(screen.getByText('Các giai đoạn và lệnh mẫu'));
  fireEvent.click(screen.getByText('Cấu hình EIGRP', { exact: true }));
};

beforeEach(() =>
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: jest.fn().mockResolvedValue() },
  })
);
afterEach(() => jest.useRealTimers());

test('each command copies alone and resets after 1500ms', async () => {
  jest.useFakeTimers();
  const onCopied = jest.fn();
  render(<LabStageCommands steps={steps} onCopied={onCopied} />);
  openStage();
  expect(screen.getAllByRole('button', { name: /^Chép lệnh/ })).toHaveLength(3);
  await act(async () =>
    fireEvent.click(screen.getByRole('button', { name: 'Chép lệnh R1 configure terminal' }))
  );
  expect(navigator.clipboard.writeText).toHaveBeenCalledWith('configure terminal');
  expect(onCopied).toHaveBeenCalledTimes(1);
  expect(
    screen.getByRole('button', { name: 'Đã chép lệnh R1 configure terminal' })
  ).toBeInTheDocument();
  act(() => jest.advanceTimersByTime(1499));
  expect(screen.getByText('Đã chép', { exact: true })).toBeInTheDocument();
  act(() => jest.advanceTimersByTime(1));
  expect(
    screen.getByRole('button', { name: 'Chép lệnh R1 configure terminal' })
  ).toBeInTheDocument();
});

test('device tabs support keyboard selection and a late copy result cannot mark a different device copied', async () => {
  let finish;
  navigator.clipboard.writeText.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    })
  );
  const onCopied = jest.fn();
  render(<LabStageCommands steps={steps} onCopied={onCopied} />);
  openStage();
  fireEvent.click(screen.getByRole('button', { name: 'Chép lệnh R1 configure terminal' }));
  fireEvent.keyDown(screen.getByRole('tab', { name: 'R1' }), { key: 'ArrowRight' });
  expect(screen.getByRole('tab', { name: 'R2' })).toHaveFocus();
  expect(screen.getByRole('tabpanel', { name: 'R2' })).toHaveTextContent('enable');
  await act(async () => finish());
  expect(screen.queryByText('Đã chép', { exact: true })).not.toBeInTheDocument();
  expect(onCopied).not.toHaveBeenCalled();
  fireEvent.keyDown(screen.getByRole('tab', { name: 'R2' }), { key: 'End' });
  expect(screen.getByRole('tab', { name: 'CLI' })).toHaveFocus();
  expect(screen.getByRole('tabpanel', { name: 'CLI' })).toHaveTextContent('show version');
  fireEvent.keyDown(screen.getByRole('tab', { name: 'CLI' }), { key: 'Home' });
  expect(screen.getByRole('tab', { name: 'R1' })).toHaveFocus();
});

test('a stage without device ids renders one CLI block and reports copy failure', async () => {
  navigator.clipboard.writeText.mockRejectedValue(new Error('Permission denied'));
  const onError = jest.fn();
  render(
    <LabStageCommands
      steps={[{ title: 'Quan sát', commands: ['show version', 'show clock'] }]}
      onError={onError}
    />
  );
  fireEvent.click(screen.getByText('Các giai đoạn và lệnh mẫu'));
  fireEvent.click(screen.getByText('Quan sát', { exact: true }));
  expect(screen.queryByRole('tablist')).not.toBeInTheDocument();
  expect(screen.getAllByRole('button', { name: /Chép lệnh CLI/ })).toHaveLength(2);
  await act(async () =>
    fireEvent.click(screen.getByRole('button', { name: 'Chép lệnh CLI show version' }))
  );
  expect(onError).toHaveBeenCalledWith(expect.stringContaining('Không thể sao chép'));
  expect(screen.queryByText('Đã chép', { exact: true })).not.toBeInTheDocument();
});

test('next step keeps hint, device and assistant callbacks and permissions', () => {
  const task = {
    id: 'as',
    title: 'Bật EIGRP AS 1',
    deviceId: 'R2',
    hintCount: 3,
    hints: ['Nhập router eigrp 1 để tiếp tục.'],
  };
  const handlers = {
    onSelect: jest.fn(),
    onToggleHint: jest.fn(),
    onUnlockHint: jest.fn(),
    onAskAssistant: jest.fn(),
  };
  const view = render(
    <LabNextStepCard task={task} hintOpen editable assistantEnabled {...handlers} />
  );
  fireEvent.click(screen.getByRole('button', { name: 'Chuyển đến R2' }));
  expect(handlers.onSelect).toHaveBeenCalledWith(task);
  fireEvent.click(screen.getByRole('button', { name: 'Ẩn gợi ý' }));
  fireEvent.click(screen.getByRole('button', { name: 'Mở gợi ý 2/3' }));
  fireEvent.click(screen.getByRole('button', { name: 'Hỏi trợ lý' }));
  expect(handlers.onToggleHint).toHaveBeenCalledTimes(1);
  expect(handlers.onUnlockHint).toHaveBeenCalledTimes(1);
  expect(handlers.onAskAssistant).toHaveBeenCalledTimes(1);
  expect(screen.getByText('router eigrp 1').tagName).toBe('CODE');
  view.rerender(<LabNextStepCard task={task} hintOpen editable={false} isPreview {...handlers} />);
  expect(screen.queryByRole('button', { name: 'Hỏi trợ lý' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Mở gợi ý 2/3' })).toBeDisabled();
  view.rerender(<LabNextStepCard task={task} hintOpen={false} {...handlers} />);
  expect(screen.getByRole('button', { name: 'Xem gợi ý' })).toHaveAttribute(
    'aria-expanded',
    'false'
  );
  expect(screen.queryByRole('button', { name: 'Mở gợi ý 2/3' })).not.toBeInTheDocument();
});

test('score footer uses provided score and pass threshold rather than completion counts', () => {
  const explain = jest.fn();
  const view = render(
    <LabScoreFooter score={37} passingScore={60}>
      <button onClick={explain}>Giải thích kết quả</button>
    </LabScoreFooter>
  );
  expect(screen.getByText('37/100 điểm')).toBeInTheDocument();
  expect(screen.getByText('Đạt: 60/100')).toBeInTheDocument();
  expect(screen.getByRole('progressbar', { name: 'Điểm bài thực hành' })).toHaveAttribute(
    'aria-valuenow',
    '37'
  );
  fireEvent.click(screen.getByRole('button', { name: 'Giải thích kết quả' }));
  expect(explain).toHaveBeenCalledTimes(1);
  view.rerender(<LabScoreFooter passingScore={60} />);
  expect(screen.getByText('Chưa chấm')).toBeInTheDocument();
  expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
  view.rerender(<LabScoreFooter score={0} passingScore={100} />);
  expect(screen.getByText('0/100 điểm')).toBeInTheDocument();
  expect(screen.getByText('Đạt: 100/100')).toBeInTheDocument();
});
