import React from 'react';

export default function LabScoreFooter({ score = null, passingScore = 70, children }) {
  const graded = score != null;
  const percent = Math.max(0, Math.min(100, Number(score) || 0));
  return (
    <footer className="lab-objectives-footer" aria-label="Điểm và giải thích kết quả">
      <div className="lab-objectives-score">
        <strong>{graded ? `${score}/100 điểm` : 'Chưa chấm'}</strong>
        {graded && (
          <div
            className="lab-objectives-score__bar"
            role="progressbar"
            aria-label="Điểm bài thực hành"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={percent}
          >
            <span style={{ width: `${percent}%` }} />
          </div>
        )}
        <span>Đạt: {passingScore}/100</span>
      </div>
      {children}
    </footer>
  );
}
