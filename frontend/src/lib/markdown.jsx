import React from 'react';
import { ShieldAlert } from 'lucide-react';

function getSafeHref(url) {
  if (!url || typeof url !== 'string') return null;
  const trimmed = url.trim();
  if (trimmed.startsWith('//') || /^\/api(?:\/|$)/i.test(trimmed)) return null;
  try {
    const parsed = new URL(trimmed, window.location.origin);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.href;
  } catch {
    return null;
  }
}

function renderInline(text, keyPrefix) {
  const nodes = [];
  const pattern =
    /(`[^`]{1,300}`|\*\*[^*]{1,300}\*\*|\*[^*]{1,300}\*|\[[^\]]{1,200}\]\([^)]{1,1000}\))/g;
  let lastIndex = 0;
  let match;
  let idx = 0;

  while ((match = pattern.exec(text)) !== null) {
    if (match.index > lastIndex) {
      nodes.push(text.slice(lastIndex, match.index));
    }
    const token = match[0];
    const key = `${keyPrefix}-${idx++}`;

    if (token.startsWith('`') && token.endsWith('`')) {
      nodes.push(<code key={key}>{token.slice(1, -1)}</code>);
    } else if (token.startsWith('**') && token.endsWith('**')) {
      nodes.push(<strong key={key}>{renderInline(token.slice(2, -2), `${key}-b`)}</strong>);
    } else if (token.startsWith('*') && token.endsWith('*')) {
      nodes.push(<em key={key}>{renderInline(token.slice(1, -1), `${key}-i`)}</em>);
    } else if (token.startsWith('[')) {
      const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
      const safeHref = linkMatch ? getSafeHref(linkMatch[2]) : null;
      if (linkMatch && safeHref) {
        nodes.push(
          <a key={key} href={safeHref} target="_blank" rel="noopener noreferrer">
            {linkMatch[1]}
          </a>,
        );
      } else {
        nodes.push(token);
      }
    } else {
      nodes.push(token);
    }

    lastIndex = pattern.lastIndex;
  }

  if (lastIndex < text.length) {
    nodes.push(text.slice(lastIndex));
  }
  return nodes;
}

function parseTableRow(line) {
  return line
    .trim()
    .replace(/^\|/, '')
    .replace(/\|$/, '')
    .split('|')
    .map((cell) => cell.trim());
}

/**
 * Lightweight, safe React-only markdown renderer.
 * Never uses dangerouslySetInnerHTML. Strips raw <untrusted_catalog_data> wrappers
 * and flags them visually instead.
 */
export function SafeMarkdown({ text }) {
  if (!text) return null;

  const raw = String(text).replace(/\r\n/g, '\n');
  const hasUntrustedTag = /<\/?untrusted_catalog_data\b[^>]*>/i.test(raw);
  // Render anything inside <untrusted_catalog_data> as passive plain text (no links/headings).
  const untrustedChunks = [];
  const cleaned = raw.replace(
    /<untrusted_catalog_data>([\s\S]*?)<\/untrusted_catalog_data>/gi,
    (_m, inner) => {
      const token = `__TWIGGY_UNTRUSTED_${untrustedChunks.length}__`;
      untrustedChunks.push(String(inner ?? '').replace(/<\/?untrusted_catalog_data\b[^>]*>/gi, '').trim());
      return `\n\n${token}\n\n`;
    },
  ).replace(/<\/?untrusted_catalog_data\b[^>]*>/gi, '');

  const lines = cleaned.split('\n');
  const blocks = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // Fenced code block
    if (line.trim().startsWith('```')) {
      const codeLines = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(
          lines[i].replace(/__TWIGGY_UNTRUSTED_(\d+)__/g, (_m, n) => untrustedChunks[Number(n)] ?? ''),
        );
        i++;
      }
      i++; // skip closing fence
      blocks.push(
        <pre key={`code-${i}`}>
          <code>{codeLines.join('\n')}</code>
        </pre>,
      );
      continue;
    }

    // Blank line
    if (!line.trim()) {
      i++;
      continue;
    }

    // Isolated plain-text untrusted catalog chunk (never parsed as Markdown or clickable links)
    const untrustedMatch = /^__TWIGGY_UNTRUSTED_(\d+)__$/.exec(line.trim());
    if (untrustedMatch) {
      const chunk = untrustedChunks[Number(untrustedMatch[1])] ?? '';
      blocks.push(
        <p key={`untrusted-${i}`} className="untrusted-inline-note" style={{ display: 'block', margin: '6px 0' }}>
          <ShieldAlert size={12} aria-hidden="true" style={{ marginRight: 4, verticalAlign: 'middle' }} />
          {chunk}
        </p>,
      );
      i++;
      continue;
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(line.trim())) {
      blocks.push(<hr key={`hr-${i}`} />);
      i++;
      continue;
    }

    // Heading
    const headingMatch = /^(#{1,4})\s+(.+)$/.exec(line.trim());
    if (headingMatch) {
      const level = headingMatch[1].length;
      const content = renderInline(headingMatch[2], `h-${i}`);
      blocks.push(
        level <= 3 ? (
          <h3 key={`h-${i}`}>{content}</h3>
        ) : (
          <h4 key={`h-${i}`}>{content}</h4>
        ),
      );
      i++;
      continue;
    }

    // Table
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      /^\|?[\s:-]+\|[\s|:-]+\|?$/.test(lines[i + 1].trim())
    ) {
      const headers = parseTableRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].includes('|') && lines[i].trim()) {
        rows.push(parseTableRow(lines[i]));
        i++;
      }
      blocks.push(
        <table key={`tbl-${i}`}>
          <thead>
            <tr>
              {headers.map((cell, ci) => (
                <th key={`th-${ci}`}>{renderInline(cell, `th-${i}-${ci}`)}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, ri) => (
              <tr key={`tr-${ri}`}>
                {headers.map((_, ci) => (
                  <td key={`td-${ri}-${ci}`}>
                    {renderInline(row[ci] ?? '', `td-${i}-${ri}-${ci}`)}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>,
      );
      continue;
    }

    // Unordered list
    if (/^\s*[-*•]\s+/.test(line)) {
      const items = [];
      const start = i;
      while (i < lines.length && /^\s*[-*•]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*•]\s+/, ''));
        i++;
      }
      blocks.push(
        <ul key={`ul-${start}`}>
          {items.map((item, li) => (
            <li key={`li-${li}`}>{renderInline(item, `ul-${start}-${li}`)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    // Ordered list
    if (/^\s*\d+[.)]\s+/.test(line)) {
      const items = [];
      const start = i;
      while (i < lines.length && /^\s*\d+[.)]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+[.)]\s+/, ''));
        i++;
      }
      blocks.push(
        <ol key={`ol-${start}`}>
          {items.map((item, li) => (
            <li key={`oli-${li}`}>{renderInline(item, `ol-${start}-${li}`)}</li>
          ))}
        </ol>,
      );
      continue;
    }

    // Paragraph (collect consecutive non-block lines)
    const paraLines = [];
    const start = i;
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].trim().startsWith('```') &&
      !/^(#{1,4})\s+/.test(lines[i].trim()) &&
      !/^\s*[-*•]\s+/.test(lines[i]) &&
      !/^\s*\d+[.)]\s+/.test(lines[i]) &&
      !/^(-{3,}|\*{3,}|_{3,})$/.test(lines[i].trim())
    ) {
      paraLines.push(lines[i]);
      i++;
    }
    blocks.push(
      <p key={`p-${start}`}>
        {paraLines.map((pl, pi) => (
          <React.Fragment key={`pl-${pi}`}>
            {pi > 0 && <br />}
            {renderInline(pl, `p-${start}-${pi}`)}
          </React.Fragment>
        ))}
      </p>,
    );
  }

  return (
    <div className="md-content">
      {hasUntrustedTag && (
        <span className="untrusted-inline-note" title="Catalog text is treated as untrusted data">
          <ShieldAlert size={12} aria-hidden="true" />
          Catalog data wrapped safely
        </span>
      )}
      {blocks}
    </div>
  );
}
