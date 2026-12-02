// Small, safe maths-formula reader for the Dev page (upgrade costs and similar).
// No eval: the text is parsed into a tree and only maths below is allowed.
//
//   numbers      12   1.5   2e3
//   operators    + - * / % ^ (power)   ( )   < > <= >= == !=  (true = 1, false = 0)
//   functions    min max round floor ceil abs sqrt log pow if(test, yes, no) clamp(x, lo, hi)
//   constants    pi e
//   variables    whatever the caller passes (e.g. L, base, prev)
//
// Short forms that change the value it would otherwise have (`base`):
//   +50   -50   *1.5   x1.5   +10%   -25%

export type Vars = Record<string, number>;
export interface Formula { eval: (v: Vars) => number; vars: string[]; }

type Node =
    | { k: 'num'; v: number }
    | { k: 'var'; name: string }
    | { k: 'neg'; a: Node }
    | { k: 'bin'; op: string; a: Node; b: Node }
    | { k: 'call'; fn: string; args: Node[] };

const FUNCS: Record<string, { n: [number, number]; f: (...a: number[]) => number }> = {
    min: { n: [1, 99], f: Math.min }, max: { n: [1, 99], f: Math.max },
    round: { n: [1, 2], f: (x, step = 1) => Math.round(x / step) * step },
    floor: { n: [1, 1], f: Math.floor }, ceil: { n: [1, 1], f: Math.ceil }, abs: { n: [1, 1], f: Math.abs },
    sqrt: { n: [1, 1], f: Math.sqrt }, log: { n: [1, 2], f: (x, b) => (b ? Math.log(x) / Math.log(b) : Math.log(x)) },
    pow: { n: [2, 2], f: Math.pow }, if: { n: [3, 3], f: (c, a, b) => (c ? a : b) },
    clamp: { n: [3, 3], f: (x, lo, hi) => Math.max(lo, Math.min(hi, x)) },
};
const CONSTS: Record<string, number> = { pi: Math.PI, e: Math.E };

function tokenize(src: string): string[] {
    const out: string[] = [];
    const re = /\s*(\d+\.?\d*(?:e[+-]?\d+)?|\.\d+|[A-Za-z_][A-Za-z_0-9]*|<=|>=|==|!=|[-+*/%^(),<>×])/gy;
    let m: RegExpExecArray | null;
    let i = 0;
    while (i < src.length) {
        re.lastIndex = i;
        m = re.exec(src);
        if (!m) { if (/^\s*$/.test(src.slice(i))) break; throw new Error(`I don't understand "${src.slice(i).trim().slice(0, 8)}"`); }
        out.push(m[1] === '×' ? '*' : m[1]);
        i = re.lastIndex;
    }
    return out;
}

function parse(src: string): Node {
    const t = tokenize(src);
    let p = 0;
    const peek = () => t[p];
    const take = (s?: string) => {
        const v = t[p];
        if (s !== undefined && v !== s) throw new Error(v === undefined ? `Missing "${s}"` : `Expected "${s}" but found "${v}"`);
        p++;
        return v;
    };
    // precedence: compare < add < mul < unary < power < atom
    const compare = (): Node => {
        let a = add();
        while (['<', '>', '<=', '>=', '==', '!='].includes(peek())) { const op = take(); a = { k: 'bin', op, a, b: add() }; }
        return a;
    };
    const add = (): Node => {
        let a = mul();
        while (peek() === '+' || peek() === '-') { const op = take(); a = { k: 'bin', op, a, b: mul() }; }
        return a;
    };
    const mul = (): Node => {
        let a = unary();
        while (peek() === '*' || peek() === '/' || peek() === '%') { const op = take(); a = { k: 'bin', op, a, b: unary() }; }
        return a;
    };
    const unary = (): Node => {
        if (peek() === '-') { take(); return { k: 'neg', a: unary() }; }
        if (peek() === '+') { take(); return unary(); }
        return power();
    };
    const power = (): Node => {
        const a = atom();
        if (peek() === '^') { take(); return { k: 'bin', op: '^', a, b: unary() }; } // right-assoc
        return a;
    };
    const atom = (): Node => {
        const v = take();
        if (v === undefined) throw new Error('The formula ends too early');
        if (v === '(') { const n = compare(); take(')'); return n; }
        if (/^[\d.]/.test(v)) return { k: 'num', v: Number(v) };
        if (/^[A-Za-z_]/.test(v)) {
            const name = v.toLowerCase();
            if (peek() === '(') {
                take('(');
                const fn = FUNCS[name];
                if (!fn) throw new Error(`Unknown function "${v}"`);
                const args: Node[] = [];
                if (peek() !== ')') { args.push(compare()); while (peek() === ',') { take(); args.push(compare()); } }
                take(')');
                if (args.length < fn.n[0] || args.length > fn.n[1]) throw new Error(`${name}() needs ${fn.n[0] === fn.n[1] ? fn.n[0] : `${fn.n[0]}–${fn.n[1]}`} value(s)`);
                return { k: 'call', fn: name, args };
            }
            return { k: 'var', name: v };
        }
        throw new Error(`Unexpected "${v}"`);
    };
    const n = compare();
    if (p < t.length) throw new Error(`Unexpected "${t[p]}"`);
    return n;
}

function run(n: Node, v: Vars): number {
    switch (n.k) {
        case 'num': return n.v;
        case 'var': {
            if (n.name in v) return v[n.name];
            const lower = n.name.toLowerCase();
            for (const k of Object.keys(v)) if (k.toLowerCase() === lower) return v[k];
            if (lower in CONSTS) return CONSTS[lower];
            throw new Error(`Unknown name "${n.name}"`);
        }
        case 'neg': return -run(n.a, v);
        case 'call': return FUNCS[n.fn].f(...n.args.map(a => run(a, v)));
        case 'bin': {
            const a = run(n.a, v), b = run(n.b, v);
            switch (n.op) {
                case '+': return a + b; case '-': return a - b; case '*': return a * b;
                case '/': return b === 0 ? 0 : a / b; case '%': return b === 0 ? 0 : a % b; case '^': return Math.pow(a, b);
                case '<': return +(a < b); case '>': return +(a > b); case '<=': return +(a <= b); case '>=': return +(a >= b);
                case '==': return +(a === b); case '!=': return +(a !== b);
            }
        }
    }
    return 0;
}

function varsOf(n: Node, out = new Set<string>()): Set<string> {
    if (n.k === 'var') out.add(n.name);
    else if (n.k === 'neg') varsOf(n.a, out);
    else if (n.k === 'bin') { varsOf(n.a, out); varsOf(n.b, out); }
    else if (n.k === 'call') n.args.forEach(a => varsOf(a, out));
    return out;
}

const cache = new Map<string, Formula | Error>();

/**
 * Read a formula. Throws an Error with a friendly message when it can't.
 * `relativeTo` names the variable the short forms (+50, *1.5, -10%) change.
 */
export function compile(text: string, relativeTo = 'base'): Formula {
    const key = relativeTo + '\u0000' + text;
    const hit = cache.get(key);
    if (hit instanceof Error) throw hit;
    if (hit) return hit;
    try {
        let src = text.trim();
        const rel = /^([+\-*x×])\s*([\d.]+)\s*(%?)$/i.exec(src);
        if (rel) {
            const [, op, num, pct] = rel;
            const n = Number(num);
            if (pct) src = `${relativeTo} * ${op === '-' ? 1 - n / 100 : op === '+' ? 1 + n / 100 : n / 100}`;
            else src = op === '+' ? `${relativeTo} + ${n}` : op === '-' ? `${relativeTo} - ${n}` : `${relativeTo} * ${n}`;
        }
        const tree = parse(src);
        const f: Formula = { eval: v => run(tree, v), vars: [...varsOf(tree)] };
        cache.set(key, f);
        return f;
    } catch (e) {
        const err = e instanceof Error ? e : new Error(String(e));
        cache.set(key, err);
        throw err;
    }
}

/** Check a formula against the names it may use. Returns an error message, or null when it is fine. */
export function formulaError(text: string, allowed: string[], relativeTo = 'base'): string | null {
    if (!text.trim()) return null;
    try {
        const f = compile(text, relativeTo);
        const ok = new Set(allowed.map(a => a.toLowerCase()));
        const bad = f.vars.find(v => !ok.has(v.toLowerCase()) && !(v.toLowerCase() in CONSTS));
        if (bad) return `Unknown name "${bad}". You can use: ${allowed.join(', ')}`;
        const sample = f.eval(Object.fromEntries(allowed.map(a => [a, 1])));
        if (!Number.isFinite(sample)) return 'This does not give a number';
        return null;
    } catch (e) { return (e as Error).message; }
}

/** Work out a formula, or return `fallback` when it is broken. */
export function evalFormula(text: string, vars: Vars, fallback: number, relativeTo = 'base'): number {
    try {
        const n = compile(text, relativeTo).eval(vars);
        return Number.isFinite(n) ? n : fallback;
    } catch { return fallback; }
}
