import React from 'react';

export default function LabInlineCode({ text = '' }) {
  const value = String(text);
  // Only format display text; never interpret or execute lab commands.
  return value
    .split(/(`[^`\n]+`|\brouter (?:eigrp|ospf) \d+\b|\bno shutdown\b)/gu)
    .map((part, index) =>
      part.startsWith('`') || /^(router (eigrp|ospf) \d+|no shutdown)$/u.test(part) ? (
        <code key={index}>{part.startsWith('`') ? part.slice(1, -1) : part}</code>
      ) : (
        part
      )
    );
}
