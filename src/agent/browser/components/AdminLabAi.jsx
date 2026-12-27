import React, { useEffect, useState } from 'react';
import '../styles/AdminLabAi.css';

const steps = {
  panel: 'Mở khung trợ lý',
  accepted: 'Gửi câu hỏi',
  viewed: 'Xem câu trả lời',
  recovered: 'Bài chuyển sang đạt trong 15 phút',
};
const reasonLabels = {
  TOO_VAGUE: 'Chưa rõ cách làm',
  WRONG_FACT: 'Thông tin chưa đúng',
  WRONG_DEVICE: 'Nhầm thiết bị',
  UNSUPPORTED_COMMAND: 'Lệnh chưa hỗ trợ',
  TOO_MUCH_SOLUTION: 'Lộ quá nhiều lời giải',
  STALE: 'Cấu hình đã cũ',
  SLOW: 'Phản hồi chậm',
  OTHER: 'Lý do khác',
  NONE: 'Không chọn lý do',
};
const warningText = {
  SMALL_SAMPLE: 'Mẫu còn nhỏ (dưới 20 lượt làm bài), chưa nên kết luận từ các tỷ lệ này.',
  SMALL_FEEDBACK_SAMPLE:
    'Dưới 30 đánh giá. Người tự nguyện chấm có thể khác số đông, nên tỷ lệ hữu ích còn dao động.',
  CLIENT_EVENTS_MISSING:
    'Thiếu một số sự kiện từ trình duyệt (mất mạng hoặc đóng tab sớm), nên có bước bị đếm thấp.',
  UNATTRIBUTED_EVENTS: 'Một số sự kiện không còn gắn được người học vì dữ liệu gốc đã xóa.',
  EXPORT_FAILING: 'Có sự kiện xuất lỗi đang chờ thử lại.',
  EXPORT_BACKLOG: 'Có sự kiện chờ xuất quá 5 phút, số liệu đang trễ.',
};
const percent = (part, whole) => (whole ? `${Math.round((part / whole) * 100)}%` : '–');

function AdminMetrics({ metrics }) {
  const first = metrics.funnel[0]?.attempts || 0;
  const reasons = Object.entries(metrics.feedback.reasons).sort((a, b) => b[1] - a[1]);
  return (
    <section className="ai-admin-metrics" aria-label="Số liệu trợ lý 30 ngày">
      <h3>Số liệu {metrics.window.days} ngày (ẩn danh)</h3>
      <p>
        Cỡ mẫu: {metrics.sample.attempts} lượt làm bài, {metrics.sample.actors} người học.
      </p>
      <table>
        <caption>Đường đi theo lượt làm bài</caption>
        <thead>
          <tr>
            <th scope="col">Bước</th>
            <th scope="col">Lượt</th>
            <th scope="col">So với bước mở khung</th>
          </tr>
        </thead>
        <tbody>
          {metrics.funnel.map((row) => (
            <tr key={row.step}>
              <th scope="row">{steps[row.step] || row.step}</th>
              <td>{row.attempts}</td>
              <td>{percent(row.attempts, first)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        Đánh giá: {metrics.feedback.helpful} hữu ích, {metrics.feedback.unhelpful} chưa hữu ích trên{' '}
        {metrics.feedback.viewedAnswers} câu trả lời đã xem (tỷ lệ chấm{' '}
        {percent(metrics.feedback.total, metrics.feedback.viewedAnswers)}).
      </p>
      {reasons.length > 0 && (
        <ul aria-label="Lý do chưa hữu ích">
          {reasons.map(([code, count]) => (
            <li key={code}>
              {reasonLabels[code] || code}: {count}
            </li>
          ))}
        </ul>
      )}
      {metrics.warnings.length > 0 && (
        <ul className="ai-admin-metrics__warnings" aria-label="Lưu ý về dữ liệu">
          {metrics.warnings.map((code) => (
            <li key={code}>{warningText[code] || code}</li>
          ))}
        </ul>
      )}
    </section>
  );
}

function AdminScope({ baseUrl, token, labId }) {
  const [data, setData] = useState(null);
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  const [saved, setSaved] = useState(false);
  const call = async (signal, body) => {
    const response = await fetch(`${baseUrl}/admin/labs/${encodeURIComponent(labId)}/ai`, {
      method: body ? 'PATCH' : 'GET',
      signal,
      cache: 'no-store',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const json = await response.json();
    if (!response.ok)
      throw new Error(
        response.status === 409
          ? 'Cấu hình đã thay đổi. Tải lại trước khi lưu.'
          : response.status === 403
            ? 'Bạn không có quyền quản trị trợ lý.'
            : response.status === 503
              ? 'Chưa cấu hình trợ lý trên máy chủ.'
              : 'Không tải hoặc lưu được cấu hình trợ lý.'
      );
    return json.data;
  };
  useEffect(() => {
    if (!labId) return;
    const abort = new AbortController();
    setData(null);
    setError('');
    void call(abort.signal)
      .then((next) => {
        if (!abort.signal.aborted) {
          setData(next);
          setEnabled(next.enabled);
        }
      })
      .catch((cause) => {
        if (!abort.signal.aborted) setError(cause.message);
      });
    return () => abort.abort();
    // Scope remounts when authentication or lab changes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [retry]);
  if (!labId) return <p>Lưu bài lab trước khi cấu hình trợ lý AI.</p>;
  const save = async () => {
    setBusy(true);
    setError('');
    setSaved(false);
    try {
      const next = await call(undefined, { enabled, version: data.version });
      setData((value) => ({ ...value, ...next }));
      setSaved(true);
    } catch (cause) {
      setError(cause.message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="ai-admin-lab" aria-label="Quản trị trợ lý AI">
      {error && (
        <div role="alert">
          <p>{error}</p>
          <button type="button" onClick={() => setRetry((value) => value + 1)}>
            Tải lại
          </button>
        </div>
      )}
      {!data && !error && <p role="status">Đang tải cấu hình AI…</p>}
      {data && (
        <>
          <label>
            <input
              type="checkbox"
              checked={enabled}
              disabled={busy || !data.editable}
              onChange={(event) => {
                setEnabled(event.target.checked);
                setSaved(false);
              }}
            />{' '}
            Bật trợ lý AI cho lab này
          </label>
          {!data.configured ? (
            <p>Máy chủ chưa cấu hình trợ lý AI.</p>
          ) : !data.editable ? (
            <p>Trợ lý chỉ hỗ trợ lab CLI.</p>
          ) : !data.available ? (
            <p>Trợ lý đang tắt trên máy chủ. Tài khoản vẫn cần quyền sử dụng khi bật lại.</p>
          ) : null}
          <button
            type="button"
            disabled={busy || !data.editable || data.enabled === enabled}
            aria-busy={busy}
            onClick={save}
          >
            {busy ? 'Đang lưu…' : 'Lưu cấu hình AI'}
          </button>
          <p role="status">{saved ? 'Đã lưu cấu hình AI.' : ''}</p>
          <dl>
            <div>
              <dt>Lượt yêu cầu</dt>
              <dd>{data.requests}</dd>
            </div>
            <div>
              <dt>Chi phí đã ghi nhận</dt>
              <dd>
                {new Intl.NumberFormat('vi-VN', {
                  style: 'currency',
                  currency: 'USD',
                  maximumFractionDigits: 6,
                }).format(Number(data.costMicros) / 1e6)}
              </dd>
            </div>
            <div>
              <dt>Chưa quyết toán</dt>
              <dd>{data.unresolved}</dd>
            </div>
            <div>
              <dt>Hữu ích / Chưa hữu ích</dt>
              <dd>
                {data.helpful} / {data.unhelpful}
              </dd>
            </div>
          </dl>
          {data.metrics && <AdminMetrics metrics={data.metrics} />}
        </>
      )}
    </section>
  );
}
export default function AdminLabAi(props) {
  return <AdminScope key={`${props.token}:${props.labId}`} {...props} />;
}
