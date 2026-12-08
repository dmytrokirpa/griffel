export type Specificity = [number, number, number];

const LEGACY_PSEUDO_ELEMENTS = new Set(['before', 'after', 'first-line', 'first-letter']);
const FORGIVING_PSEUDOS = new Set(['is', 'not', 'has', 'matches']);

type Token =
  | { type: 'combinator'; value: string }
  | { type: 'type'; value: string }
  | { type: 'pseudo-element'; value: string }
  | { type: 'condition'; value: string; specificity: Specificity };

function readIdentifier(selector: string, start: number): number {
  let i = start;

  while (i < selector.length && /[\w-]/.test(selector[i])) {
    i++;
  }

  return i;
}

function readParens(selector: string, start: number): number {
  // `start` points to "("
  let depth = 0;

  for (let i = start; i < selector.length; i++) {
    if (selector[i] === '(') {
      depth++;
    } else if (selector[i] === ')') {
      depth--;

      if (depth === 0) {
        return i + 1;
      }
    }
  }

  return selector.length;
}

function splitSelectorList(selectorList: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let current = '';

  for (const char of selectorList) {
    if (char === '(' || char === '[') {
      depth++;
    } else if (char === ')' || char === ']') {
      depth--;
    }

    if (char === ',' && depth === 0) {
      parts.push(current);
      current = '';
      continue;
    }

    current += char;
  }

  parts.push(current);

  // A leading space is a descendant combinator (" .icon" styles a descendant), keep it on the first part
  return parts.map((part, index) => (index === 0 ? part.trimEnd() : part.trim())).filter(Boolean);
}

function maxSpecificity(list: Specificity[]): Specificity {
  return list.reduce<Specificity>((max, s) => (compareSpecificity(s, max) > 0 ? s : max), [0, 0, 0]);
}

function tokenize(selector: string): Token[] {
  const tokens: Token[] = [];
  let i = 0;

  while (i < selector.length) {
    const char = selector[i];

    if (char === '&') {
      i++;
      continue;
    }

    if (/\s|>|\+|~/.test(char)) {
      let combinator = '';

      while (i < selector.length && /\s|>|\+|~/.test(selector[i])) {
        combinator += selector[i];
        i++;
      }

      const trimmed = combinator.trim();
      tokens.push({ type: 'combinator', value: trimmed === '' ? ' ' : trimmed });
      continue;
    }

    if (char === '#') {
      const end = readIdentifier(selector, i + 1);
      tokens.push({ type: 'condition', value: selector.slice(i, end), specificity: [1, 0, 0] });
      i = end;
      continue;
    }

    if (char === '.') {
      const end = readIdentifier(selector, i + 1);
      tokens.push({ type: 'condition', value: selector.slice(i, end), specificity: [0, 1, 0] });
      i = end;
      continue;
    }

    if (char === '[') {
      const end = selector.indexOf(']', i);
      const stop = end === -1 ? selector.length : end + 1;
      tokens.push({ type: 'condition', value: selector.slice(i, stop), specificity: [0, 1, 0] });
      i = stop;
      continue;
    }

    if (char === ':') {
      const isElement = selector[i + 1] === ':';
      const nameStart = i + (isElement ? 2 : 1);
      const nameEnd = readIdentifier(selector, nameStart);
      const name = selector.slice(nameStart, nameEnd).toLowerCase();
      const end = selector[nameEnd] === '(' ? readParens(selector, nameEnd) : nameEnd;
      const value = selector.slice(i, end);

      if (isElement || LEGACY_PSEUDO_ELEMENTS.has(name)) {
        tokens.push({ type: 'pseudo-element', value: '::' + name + selector.slice(nameEnd, end) });
      } else if (name === 'where') {
        tokens.push({ type: 'condition', value, specificity: [0, 0, 0] });
      } else if (FORGIVING_PSEUDOS.has(name) && selector[nameEnd] === '(') {
        const inner = selector.slice(nameEnd + 1, end - 1);
        tokens.push({
          type: 'condition',
          value,
          specificity: maxSpecificity(splitSelectorList(inner).map(getSelectorSpecificity)),
        });
      } else {
        tokens.push({ type: 'condition', value, specificity: [0, 1, 0] });
      }

      i = end;
      continue;
    }

    if (char === '*') {
      tokens.push({ type: 'type', value: '*' });
      i++;
      continue;
    }

    const end = readIdentifier(selector, i);

    if (end === i) {
      // Unknown character, skip it to avoid an infinite loop
      i++;
      continue;
    }

    tokens.push({ type: 'type', value: selector.slice(i, end).toLowerCase() });
    i = end;
  }

  return tokens;
}

/**
 * Specificity of a nested selector, relative to the element that has the class (the class itself is not counted).
 */
export function getSelectorSpecificity(selector: string): Specificity {
  const specificity: Specificity = [0, 0, 0];

  for (const token of tokenize(selector)) {
    if (token.type === 'condition') {
      specificity[0] += token.specificity[0];
      specificity[1] += token.specificity[1];
      specificity[2] += token.specificity[2];
    } else if (token.type === 'type' && token.value !== '*') {
      specificity[2] += 1;
    } else if (token.type === 'pseudo-element') {
      specificity[2] += 1;
    }
  }

  return specificity;
}

export function compareSpecificity(a: Specificity, b: Specificity): number {
  return a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
}

/**
 * Removes conditions (pseudo-classes, attributes, classes, ids) from a nested selector, keeping only what decides
 * which element is styled: combinators, type selectors and pseudo-elements.
 *
 * `:hover` and `:focus-visible` both style the element itself (subject `""`), `:hover > span` styles a child span
 * (subject `>span`).
 */
export function getSelectorSubject(selector: string): string {
  return splitSelectorList(selector)
    .map(part =>
      tokenize(part)
        .map((token, index, tokens) => {
          if (token.type === 'condition') {
            return '';
          }

          // "> .icon" styles any child with a class: keep an explicit "*" so it doesn't look like the element itself
          if (token.type === 'combinator') {
            const next = tokens.slice(index + 1).find(t => t.type !== 'condition');

            return next === undefined || next.type === 'combinator' ? token.value + '*' : token.value;
          }

          return token.value;
        })
        .join('')
        .replace(/\s+/g, ' ')
        .replace(/ ?([>+~]) ?/g, '$1')
        .trim(),
    )
    .join(',');
}
