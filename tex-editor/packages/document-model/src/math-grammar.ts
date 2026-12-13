export interface MathValidationResult {
  valid: boolean;
  error?: string;
  position?: number;
}

const FORBIDDEN_COMMANDS = new Set([
  'write18',
  'immediate',
  'input',
  'include',
  'catcode',
  'def',
  'gdef',
  'edef',
  'xdef',
  'newcommand',
  'renewcommand',
  'providecommand',
  'DeclareRobustCommand',
  'usepackage',
  'documentclass',
  'openin',
  'openout',
  'read',
  'write',
  'loop',
  'repeat',
  'href',
  'url',
  'verbatim',
  'csname',
  'endcsname',
  'expandafter',
  'makeatletter',
  'makeatother',
]);

const ALLOWED_COMMANDS = new Set([
  // Fractions, roots, binomials
  'frac', 'dfrac', 'tfrac', 'cfrac', 'sqrt', 'binom', 'tbinom', 'dbinom',
  // Big operators & calculus
  'sum', 'prod', 'coprod', 'int', 'iint', 'iiint', 'oint', 'lim', 'limsup', 'liminf',
  'sup', 'inf', 'max', 'min', 'arg', 'det', 'dim', 'gcd', 'hom', 'ker', 'lg', 'ln', 'log',
  'exp', 'sin', 'cos', 'tan', 'cot', 'sec', 'csc', 'arcsin', 'arccos', 'arctan',
  'sinh', 'cosh', 'tanh', 'coth', 'operatorname', 'partial', 'nabla', 'infty', 'prime',
  // Greek lowercase
  'alpha', 'beta', 'gamma', 'delta', 'epsilon', 'varepsilon', 'zeta', 'eta', 'theta',
  'vartheta', 'iota', 'kappa', 'lambda', 'mu', 'nu', 'xi', 'pi', 'varpi', 'rho',
  'varrho', 'sigma', 'varsigma', 'tau', 'upsilon', 'phi', 'varphi', 'chi', 'psi', 'omega',
  // Greek uppercase
  'Gamma', 'Delta', 'Theta', 'Lambda', 'Xi', 'Pi', 'Sigma', 'Upsilon', 'Phi', 'Psi', 'Omega',
  // Relations & operators
  'cdot', 'cdots', 'ldots', 'vdots', 'ddots', 'times', 'div', 'pm', 'mp', 'ast', 'star',
  'circ', 'bullet', 'oplus', 'otimes', 'ominus', 'odot',
  'leq', 'le', 'geq', 'ge', 'neq', 'ne', 'approx', 'cong', 'equiv', 'sim', 'simeq',
  'propto', 'll', 'gg', 'prec', 'succ', 'preceq', 'succeq', 'parallel', 'perp', 'mid',
  'forall', 'exists', 'nexists', 'neg', 'lnot', 'land', 'lor', 'implies', 'iff',
  'in', 'notin', 'ni', 'subset', 'subseteq', 'supset', 'supseteq', 'nsubseteq',
  'cup', 'cap', 'setminus', 'emptyset', 'varnothing', 'bigcup', 'bigcap',
  'to', 'rightarrow', 'leftarrow', 'leftrightarrow', 'Rightarrow', 'Leftarrow', 'Leftrightarrow',
  'mapsto', 'longmapsto', 'longrightarrow', 'longleftarrow',
  // Accents & styles
  'hat', 'widehat', 'check', 'acute', 'grave', 'bar', 'vec', 'tilde', 'widetilde',
  'dot', 'ddot', 'overline', 'underline', 'overbrace', 'underbrace', 'xrightarrow',
  'mathbb', 'mathbf', 'mathit', 'mathrm', 'mathcal', 'mathfrak', 'mathsf', 'mathtt',
  'boldsymbol', 'bm', 'text', 'textbf', 'textit', 'textrm',
  // Delimiters & sizing
  'left', 'right', 'big', 'Big', 'bigg', 'Bigg', 'bigl', 'bigr', 'Bigl', 'Bigr',
  'langle', 'rangle', 'lceil', 'rceil', 'lfloor', 'rfloor', 'lvert', 'rvert', 'lVert', 'rVert',
  // Spacing & environments
  'quad', 'qquad', 'enspace', 'thinspace', 'hspace', 'vspace',
  'begin', 'end', 'hline', 'not', 'bmod', 'pmod',
]);

const ALLOWED_ENVIRONMENTS = new Set([
  'matrix',
  'pmatrix',
  'bmatrix',
  'Bmatrix',
  'vmatrix',
  'Vmatrix',
  'smallmatrix',
  'cases',
  'aligned',
  'split',
  'array',
  'gather',
  'gathered',
]);

const ESCAPED_SYMBOLS = new Set(['\\', '{', '}', '%', '_', '&', '#', '$', '|', ',', ';', ':', '!', ' ']);

/**
 * Validates that an equation uses only the supported safe mathematical LaTeX grammar.
 */
export function validateMathExpression(latex: string): MathValidationResult {
  const trimmed = latex.trim();
  if (!trimmed) {
    return { valid: false, error: 'Formula cannot be empty.', position: 0 };
  }

  let braceDepth = 0;
  let leftRightBalance = 0;
  const envStack: string[] = [];

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i];

    if (ch === '{') {
      braceDepth++;
      continue;
    }
    if (ch === '}') {
      braceDepth--;
      if (braceDepth < 0) {
        return { valid: false, error: 'Unexpected closing brace "}".', position: i };
      }
      continue;
    }

    if (ch === '$') {
      return {
        valid: false,
        error: 'Unescaped "$" is not allowed inside a math node.',
        position: i,
      };
    }

    if (ch === '\\') {
      const next = trimmed[i + 1];
      if (!next) {
        return { valid: false, error: 'Trailing backslash "\\" at end of formula.', position: i };
      }
      if (ESCAPED_SYMBOLS.has(next)) {
        i++;
        continue;
      }

      const rest = trimmed.slice(i + 1);
      const match = /^([A-Za-z]+)/.exec(rest);
      if (!match) {
        return {
          valid: false,
          error: `Unsupported escape sequence "\\${next}".`,
          position: i,
        };
      }

      const cmd = match[1];
      if (FORBIDDEN_COMMANDS.has(cmd)) {
        return {
          valid: false,
          error: `Command "\\${cmd}" is forbidden in the supported math grammar.`,
          position: i,
        };
      }
      if (!ALLOWED_COMMANDS.has(cmd)) {
        return {
          valid: false,
          error: `Unsupported LaTeX command "\\${cmd}".`,
          position: i,
        };
      }

      if (cmd === 'left') {
        leftRightBalance++;
      } else if (cmd === 'right') {
        leftRightBalance--;
        if (leftRightBalance < 0) {
          return { valid: false, error: '"\\right" without matching "\\left".', position: i };
        }
      } else if (cmd === 'begin' || cmd === 'end') {
        const argMatch = /^\s*\{([A-Za-z*]+)\}/.exec(trimmed.slice(i + 1 + cmd.length));
        if (!argMatch) {
          return {
            valid: false,
            error: `Expected environment name in braces after "\\${cmd}".`,
            position: i,
          };
        }
        const envName = argMatch[1];
        if (!ALLOWED_ENVIRONMENTS.has(envName)) {
          return {
            valid: false,
            error: `Environment "${envName}" is not supported inside math formulas.`,
            position: i,
          };
        }
        if (cmd === 'begin') {
          envStack.push(envName);
        } else {
          const top = envStack.pop();
          if (top !== envName) {
            return {
              valid: false,
              error: `Mismatched "\\end{${envName}}" (expected "${top ?? 'none'}").`,
              position: i,
            };
          }
        }
      }

      i += cmd.length;
    }
  }

  if (braceDepth > 0) {
    return {
      valid: false,
      error: `Unclosed opening brace "{" (${braceDepth} remaining).`,
      position: trimmed.length - 1,
    };
  }
  if (leftRightBalance > 0) {
    return {
      valid: false,
      error: 'Unclosed "\\left" delimiter (missing "\\right").',
      position: trimmed.length - 1,
    };
  }
  if (envStack.length > 0) {
    return {
      valid: false,
      error: `Unclosed math environment "${envStack[envStack.length - 1]}".`,
      position: trimmed.length - 1,
    };
  }

  return { valid: true };
}
