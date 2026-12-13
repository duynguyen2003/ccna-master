// BE-06: "Giải thích kết quả" is written from the grader's public feedback only.
// It never calls a model provider, so it costs nothing and cannot bypass AI quotas.
// Paid explanations go through the assistant request path (admission, quota, worker).

const MAX_FAILED_SHOWN = 5;
const MAX_TEXT = 300;

// Same redaction rules the removed direct Gemini path applied to its input.
function cleanText(value) {
  if (typeof value !== 'string') return '';
  return Array.from(value)
    .filter((c) => c.codePointAt(0) >= 32 || c === '\n')
    .join('')
    .replace(/(?:AQ\.[\w-]{20,}|AIza[\w-]{20,})/g, '[REDACTED]')
    .replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g, '[EMAIL]')
    .replace(/\b(password|secret|token|api[_ -]?key)\s*[:=]\s*\S+/gi, '$1=[REDACTED]')
    .trim()
    .slice(0, MAX_TEXT);
}

// gradingEngine's default failure text is "Chưa đạt <id>. Mong đợi <expected>, hiện tại
// <actual>." and embeds the answer, so only author-written messages are repeated.
function failureMessage(check) {
  const id = cleanText(check.id);
  const message = cleanText(check.message);
  if (!message || /^Chưa đạt [^\n]*?\. Mong đợi /.test(message)) {
    return id ? `Chưa đạt yêu cầu "${id}".` : 'Chưa đạt một yêu cầu.';
  }
  return message;
}

function explainFeedback(feedback) {
  const checks = Array.isArray(feedback?.checks) ? feedback.checks : [];
  const passed = checks.filter((c) => c?.passed === true);
  const blocked = checks.filter((c) => c?.passed !== true && c?.status === 'blocked');
  const failed = checks.filter((c) => c?.passed !== true && c?.status !== 'blocked');
  const score = Number.isFinite(feedback?.score) ? `, ${feedback.score}/100 điểm` : '';
  const lines = [`Kết quả chấm: đạt ${passed.length}/${checks.length} yêu cầu${score}.`];

  if (checks.length === 0) {
    lines.push('Chưa có yêu cầu nào được chấm. Hãy chấm bài lại.');
  } else if (failed.length === 0 && blocked.length === 0) {
    lines.push('Tất cả yêu cầu đã đạt. Bạn có thể xem lại cấu hình bằng các lệnh show để củng cố.');
  } else {
    if (failed.length) {
      lines.push('', 'Yêu cầu chưa đạt:');
      for (const check of failed.slice(0, MAX_FAILED_SHOWN)) {
        const hint = cleanText(check.hint);
        lines.push(`- ${failureMessage(check)}${hint ? ` Gợi ý: ${hint}` : ''}`);
      }
      if (failed.length > MAX_FAILED_SHOWN) {
        lines.push(`- Và ${failed.length - MAX_FAILED_SHOWN} yêu cầu khác chưa đạt.`);
      }
    }
    if (blocked.length) {
      lines.push(
        '',
        `${blocked.length} yêu cầu chưa được chấm vì cần hoàn thành các yêu cầu đứng trước.`
      );
    }
    lines.push(
      '',
      'Bước tiếp theo: sửa lần lượt từng yêu cầu ở trên, kiểm tra lại bằng lệnh show phù hợp rồi chấm bài lần nữa.'
    );
  }

  return { explanation: lines.join('\n'), provider: 'deterministic', source: 'grader-feedback' };
}

module.exports = { explainFeedback, failureMessage, cleanText };
