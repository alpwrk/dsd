import { Fragment, useMemo } from 'react';
import { ExternalLink } from 'lucide-react';
import { CopyButton } from './ui';

type Block =
  | { type: 'heading'; level: number; text: string }
  | { type: 'code'; lang: string; code: string }
  | { type: 'list'; items: string[] }
  | { type: 'hr' }
  | { type: 'paragraph'; text: string };

function safeUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.startsWith('https://') || trimmed.startsWith('http://')) {
    return trimmed;
  }
  return null;
}

function parseBlocks(markdown: string): Block[] {
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    // Fenced code blocks
    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim();
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      blocks.push({ type: 'code', lang, code: codeLines.join('\n') });
      continue;
    }

    // Indented 4-space code block (common in Docker Hub READMEs like itzg/minecraft-server)
    if (line.startsWith('    ') && !trimmed.startsWith('-') && !trimmed.startsWith('*')) {
      const codeLines: string[] = [];
      while (i < lines.length && (lines[i].startsWith('    ') || lines[i].trim() === '')) {
        if (lines[i].startsWith('    ')) codeLines.push(lines[i].slice(4));
        else codeLines.push('');
        i++;
      }
      while (codeLines.length > 0 && codeLines[codeLines.length - 1] === '') codeLines.pop();
      if (codeLines.length > 0) {
        blocks.push({ type: 'code', lang: '', code: codeLines.join('\n') });
        continue;
      }
    }

    // Horizontal rule
    if (/^(-{3,}|\*{3,}|_{3,})$/.test(trimmed)) {
      blocks.push({ type: 'hr' });
      i++;
      continue;
    }

    // Headings
    const headingMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      blocks.push({ type: 'heading', level: headingMatch[1].length, text: headingMatch[2].trim() });
      i++;
      continue;
    }

    // Unordered or ordered lists
    if (/^([-*+]|\d+\.)\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length) {
        const cur = lines[i].trim();
        const m = cur.match(/^([-*+]|\d+\.)\s+(.+)$/);
        if (m) {
          items.push(m[2].trim());
          i++;
        } else if (cur && (lines[i].startsWith('  ') || lines[i].startsWith('\t')) && items.length > 0) {
          items[items.length - 1] += ` ${cur}`;
          i++;
        } else {
          break;
        }
      }
      blocks.push({ type: 'list', items });
      continue;
    }

    // Paragraph
    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i];
      const ct = cur.trim();
      if (!ct || ct.startsWith('```') || /^(#{1,4})\s+/.test(ct) || /^([-*+]|\d+\.)\s+/.test(ct) || /^(-{3,}|\*{3,}|_{3,})$/.test(ct)) {
        break;
      }
      paraLines.push(ct);
      i++;
    }
    if (paraLines.length > 0) {
      blocks.push({ type: 'paragraph', text: paraLines.join(' ') });
    } else {
      i++;
    }
  }
  return blocks;
}

function renderInline(text: string): React.ReactNode[] {
  // Handle linked badges [![alt](img)](url), images ![alt](url), links [text](url), inline `code`, **bold**, and bare URLs.
  const pattern = /(\[!\[([^\]]*)\]\(([^)]+)\)\]\(([^)]+)\))|(!\[([^\]]*)\]\(([^)]+)\))|(\[([^\]]+)\]\(([^)]+)\))|(`([^`]+)`)|(\*\*([^*]+)\*\*)|(https?:\/\/[^\s)<>]+)/g;
  const nodes: React.ReactNode[] = [];
  let last = 0;
  let key = 0;

  for (const match of text.matchAll(pattern)) {
    const idx = match.index ?? 0;
    if (idx > last) {
      nodes.push(<Fragment key={key++}>{text.slice(last, idx)}</Fragment>);
    }
    if (match[1]) {
      // Linked image/badge -> render as clean clickable link if label exists
      const label = (match[2] || '').trim();
      const href = safeUrl(match[4]);
      if (href && label) {
        nodes.push(
          <a
            key={key++}
            href={href}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1 border border-white/[0.12] bg-[#0a0a0a] px-1.5 py-0.5 text-[11px] text-[#60a5fa] hover:border-[#2563eb]"
          >
            {label}
            <ExternalLink className="size-2.5" />
          </a>,
        );
      }
    } else if (match[5]) {
      // Standalone image -> show alt text quietly if present
      const alt = (match[6] || '').trim();
      if (alt) {
        nodes.push(<span key={key++} className="text-[#8c8c8c]">[{alt}]</span>);
      }
    } else if (match[8]) {
      const label = match[9];
      const href = safeUrl(match[10]);
      if (href) {
        nodes.push(
          <a
            key={key++}
            href={href}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-0.5 text-[#60a5fa] underline decoration-[#60a5fa]/40 underline-offset-2 hover:text-[#93c5fd]"
          >
            {label}
          </a>,
        );
      } else {
        nodes.push(<Fragment key={key++}>{label}</Fragment>);
      }
    } else if (match[11]) {
      nodes.push(
        <code
          key={key++}
          className="border border-white/[0.08] bg-[#000000] px-1 py-0.5 font-mono text-[11px] text-[#ffffff]"
        >
          {match[12]}
        </code>,
      );
    } else if (match[13]) {
      nodes.push(<strong key={key++} className="font-semibold text-[#ffffff]">{match[14]}</strong>);
    } else if (match[15]) {
      const href = safeUrl(match[15]);
      if (href) {
        nodes.push(
          <a
            key={key++}
            href={href}
            target="_blank"
            rel="noreferrer"
            className="break-all text-[#60a5fa] underline decoration-[#60a5fa]/40 underline-offset-2 hover:text-[#93c5fd]"
          >
            {href}
          </a>,
        );
      } else {
        nodes.push(<Fragment key={key++}>{match[15]}</Fragment>);
      }
    }
    last = idx + match[0].length;
  }

  if (last < text.length) {
    nodes.push(<Fragment key={key++}>{text.slice(last)}</Fragment>);
  }
  return nodes;
}

export function MarkdownView({ content, className }: { content: string; className?: string }) {
  const blocks = useMemo(() => parseBlocks(content), [content]);

  return (
    <div className={className ?? 'space-y-3 text-xs leading-relaxed text-[#d4d4d4]'}>
      {blocks.map((block, idx) => {
        if (block.type === 'hr') {
          return <hr key={idx} className="border-white/[0.08]" />;
        }
        if (block.type === 'heading') {
          const cls =
            block.level === 1
              ? 'border-b border-white/[0.08] pb-1 pt-1 text-sm font-semibold text-[#ffffff]'
              : block.level === 2
                ? 'pt-1 text-[13px] font-semibold text-[#ffffff]'
                : 'text-xs font-semibold text-[#e5e5e5]';
          return (
            <h4 key={idx} className={cls}>
              {renderInline(block.text)}
            </h4>
          );
        }
        if (block.type === 'code') {
          return (
            <div key={idx} className="relative border border-white/[0.09] bg-[#000000]">
              <div className="flex items-center justify-between border-b border-white/[0.06] px-2.5 py-1 text-[10px] text-[#8c8c8c]">
                <span>{block.lang || 'shell'}</span>
                <CopyButton text={block.code} label="Copy" size="xs" variant="ghost" />
              </div>
              <pre className="overflow-x-auto p-3 font-mono text-[11px] leading-relaxed text-[#e5e5e5]">
                {block.code}
              </pre>
            </div>
          );
        }
        if (block.type === 'list') {
          return (
            <ul key={idx} className="list-disc space-y-1 pl-4 text-xs text-[#d4d4d4]">
              {block.items.map((item, j) => (
                <li key={j} className="break-words">
                  {renderInline(item)}
                </li>
              ))}
            </ul>
          );
        }
        const rendered = renderInline(block.text);
        if (rendered.length === 0) return null;
        return (
          <p key={idx} className="break-words text-xs leading-relaxed text-[#d4d4d4]">
            {rendered}
          </p>
        );
      })}
    </div>
  );
}
