export interface AnsiSpan {
  text: string;
  className: string;
}

const FG_COLORS: Record<number, string> = {
  30: 'text-zinc-500',
  31: 'text-rose-400',
  32: 'text-emerald-400',
  33: 'text-amber-300',
  34: 'text-blue-400',
  35: 'text-purple-400',
  36: 'text-cyan-300',
  37: 'text-zinc-200',
  90: 'text-zinc-500',
  91: 'text-rose-300',
  92: 'text-emerald-300',
  93: 'text-amber-200',
  94: 'text-blue-300',
  95: 'text-purple-300',
  96: 'text-cyan-200',
  97: 'text-white',
};

const BG_COLORS: Record<number, string> = {
  40: 'bg-zinc-900',
  41: 'bg-rose-950/70',
  42: 'bg-emerald-950/70',
  43: 'bg-amber-950/70',
  44: 'bg-blue-950/70',
  45: 'bg-purple-950/70',
  46: 'bg-cyan-950/70',
  47: 'bg-zinc-200 text-black',
};

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\u001b\[([0-9;]*)m/g;

export function stripAnsi(text: string): string {
  // eslint-disable-next-line no-control-regex
  return text.replace(/\u001b\[[0-9;?]*[ -/]*[@-~]/g, '');
}

export function parseAnsi(text: string): AnsiSpan[] {
  if (!text.includes('\u001b[')) return [{ text, className: '' }];
  const out: AnsiSpan[] = [];
  let lastIdx = 0;
  let fg = '';
  let bg = '';
  let bold = false;
  let dim = false;
  let underline = false;

  const currentClass = () => {
    const parts: string[] = [];
    if (fg) parts.push(fg);
    if (bg) parts.push(bg);
    if (bold) parts.push('font-semibold');
    if (dim) parts.push('opacity-70');
    if (underline) parts.push('underline');
    return parts.join(' ');
  };

  ANSI_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = ANSI_RE.exec(text)) !== null) {
    if (m.index > lastIdx) {
      out.push({ text: text.slice(lastIdx, m.index), className: currentClass() });
    }
    const codes = m[1] === '' ? [0] : m[1].split(';').map((n) => parseInt(n, 10) || 0);
    for (let i = 0; i < codes.length; i++) {
      const c = codes[i];
      if (c === 0) {
        fg = '';
        bg = '';
        bold = false;
        dim = false;
        underline = false;
      } else if (c === 1) {
        bold = true;
      } else if (c === 2) {
        dim = true;
      } else if (c === 4) {
        underline = true;
      } else if (c === 22) {
        bold = false;
        dim = false;
      } else if (c === 24) {
        underline = false;
      } else if (c === 39) {
        fg = '';
      } else if (c === 49) {
        bg = '';
      } else if (FG_COLORS[c]) {
        fg = FG_COLORS[c];
      } else if (BG_COLORS[c]) {
        bg = BG_COLORS[c];
      } else if (c === 38 || c === 48) {
        // Skip extended 256/truecolor sequences cleanly
        if (codes[i + 1] === 5) i += 2;
        else if (codes[i + 1] === 2) i += 4;
      }
    }
    lastIdx = ANSI_RE.lastIndex;
  }
  if (lastIdx < text.length) {
    out.push({ text: text.slice(lastIdx), className: currentClass() });
  }
  return out;
}
