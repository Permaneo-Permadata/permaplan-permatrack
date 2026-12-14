import React from 'react';

interface MarkdownRenderProps {
  content: string;
  onClickTicketCode?: (code: string) => void;
}

const TICKET_CODE_REGEX = /\b([A-Z]{2,6}-\d{1,5})\b/g;

function renderInline(
  text: string,
  onClickTicketCode?: (code: string) => void
): React.ReactNode[] {
  const tokens: React.ReactNode[] = [];
  // Split by inline code `...` and bold **...** and ticket codes
  const combined = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|\b[A-Z]{2,6}-\d{1,5}\b)/g;
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let keyIdx = 0;

  while ((match = combined.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push(text.slice(lastIndex, match.index));
    }
    const val = match[0];
    keyIdx += 1;
    if (val.startsWith('`') && val.endsWith('`')) {
      tokens.push(
        <code key={keyIdx} className="pm-inline-code">
          {val.slice(1, -1)}
        </code>
      );
    } else if (val.startsWith('**') && val.endsWith('**')) {
      tokens.push(<strong key={keyIdx}>{val.slice(2, -2)}</strong>);
    } else if (val.startsWith('*') && val.endsWith('*')) {
      tokens.push(<em key={keyIdx}>{val.slice(1, -1)}</em>);
    } else if (TICKET_CODE_REGEX.test(val)) {
      TICKET_CODE_REGEX.lastIndex = 0;
      if (onClickTicketCode) {
        tokens.push(
          <button
            key={keyIdx}
            type="button"
            className="pm-cite-pill"
            onClick={() => onClickTicketCode(val)}
          >
            🎫 {val}
          </button>
        );
      } else {
        tokens.push(
          <span key={keyIdx} className="pm-code-tag">
            {val}
          </span>
        );
      }
    } else {
      tokens.push(val);
    }
    lastIndex = combined.lastIndex;
  }

  if (lastIndex < text.length) {
    tokens.push(text.slice(lastIndex));
  }
  return tokens;
}

export const MarkdownView: React.FC<MarkdownRenderProps> = ({
  content,
  onClickTicketCode,
}) => {
  if (!content || !content.trim()) {
    return (
      <p className="pm-muted-italic">
        Sem descrição cadastrada. Clique em Escrever para documentar escopo, critérios de aceite e SLAs.
      </p>
    );
  }

  const lines = content.replace(/\r\n/g, '\n').split('\n');
  const elements: React.ReactNode[] = [];
  let listBuffer: React.ReactNode[] = [];
  let inCodeBlock = false;
  let codeLines: string[] = [];

  const flushList = (idx: number) => {
    if (listBuffer.length > 0) {
      elements.push(
        <ul key={`ul-${idx}`} className="pm-md-list">
          {listBuffer}
        </ul>
      );
      listBuffer = [];
    }
  };

  lines.forEach((rawLine, idx) => {
    const line = rawLine.trimEnd();

    if (line.startsWith('```')) {
      flushList(idx);
      if (inCodeBlock) {
        elements.push(
          <pre key={`pre-${idx}`} className="pm-md-pre">
            <code>{codeLines.join('\n')}</code>
          </pre>
        );
        codeLines = [];
        inCodeBlock = false;
      } else {
        inCodeBlock = true;
      }
      return;
    }

    if (inCodeBlock) {
      codeLines.push(rawLine);
      return;
    }

    if (!line.trim()) {
      flushList(idx);
      return;
    }

    if (line.startsWith('### ')) {
      flushList(idx);
      elements.push(
        <h4 key={`h4-${idx}`} className="pm-md-h4">
          {renderInline(line.slice(4), onClickTicketCode)}
        </h4>
      );
      return;
    }

    if (line.startsWith('## ')) {
      flushList(idx);
      elements.push(
        <h3 key={`h3-${idx}`} className="pm-md-h3">
          {renderInline(line.slice(3), onClickTicketCode)}
        </h3>
      );
      return;
    }

    if (line.startsWith('# ')) {
      flushList(idx);
      elements.push(
        <h2 key={`h2-${idx}`} className="pm-md-h2">
          {renderInline(line.slice(2), onClickTicketCode)}
        </h2>
      );
      return;
    }

    if (line.startsWith('> ')) {
      flushList(idx);
      elements.push(
        <blockquote key={`bq-${idx}`} className="pm-md-callout">
          {renderInline(line.slice(2), onClickTicketCode)}
        </blockquote>
      );
      return;
    }

    const checkMatch = /^-\s*\[([ xX])\]\s+(.*)$/.exec(line);
    if (checkMatch) {
      const checked = checkMatch[1].toLowerCase() === 'x';
      listBuffer.push(
        <li key={`li-${idx}`} className="pm-md-check-item">
          <span className={`pm-md-check-box ${checked ? 'checked' : ''}`}>
            {checked ? '✓' : ''}
          </span>
          <span className={checked ? 'pm-strike-muted' : ''}>
            {renderInline(checkMatch[2], onClickTicketCode)}
          </span>
        </li>
      );
      return;
    }

    if (line.startsWith('- ') || line.startsWith('* ')) {
      listBuffer.push(
        <li key={`li-${idx}`}>
          {renderInline(line.slice(2), onClickTicketCode)}
        </li>
      );
      return;
    }

    flushList(idx);
    elements.push(
      <p key={`p-${idx}`} className="pm-md-p">
        {renderInline(line, onClickTicketCode)}
      </p>
    );
  });

  flushList(lines.length + 1);
  if (inCodeBlock && codeLines.length > 0) {
    elements.push(
      <pre key="pre-end" className="pm-md-pre">
        <code>{codeLines.join('\n')}</code>
      </pre>
    );
  }

  return <div className="pm-markdown-body">{elements}</div>;
};
