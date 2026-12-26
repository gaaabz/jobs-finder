type Row = Record<string, unknown>;

const isPlainObject = (value: unknown): value is Row =>
  value !== null && typeof value === 'object' && !(value instanceof Date) && !Array.isArray(value);

const comparable = (value: unknown) => (value instanceof Date ? value.getTime() : value);

function matchesValue(actual: unknown, expected: unknown): boolean {
  if (expected === null) return (actual ?? null) === null;
  if (!isPlainObject(expected)) return comparable(actual) === comparable(expected);

  if ('isNot' in expected) {
    return !(isPlainObject(actual) && matches(actual, expected.isNot as Row));
  }

  if ('some' in expected || 'none' in expected) {
    const items = Array.isArray(actual) ? (actual as Row[]) : [];
    if ('some' in expected) return items.some((item) => matches(item, expected.some as Row));
    return !items.some((item) => matches(item, expected.none as Row));
  }

  const operators = ['in', 'notIn', 'not', 'gt', 'gte', 'lt', 'lte', 'equals'];
  if (!Object.keys(expected).some((key) => operators.includes(key))) {
    return isPlainObject(actual) && matches(actual, expected);
  }
  const value = comparable(actual) as number;
  return Object.entries(expected).every(([operator, operand]) => {
    const bound = comparable(operand) as number;
    switch (operator) {
      case 'in':
        return (operand as unknown[]).includes(actual);
      case 'notIn':
        return !(operand as unknown[]).includes(actual);
      case 'not':
        return !matchesValue(actual, operand);
      case 'gt':
        return value > bound;
      case 'gte':
        return value >= bound;
      case 'lt':
        return value < bound;
      case 'lte':
        return value <= bound;
      default:
        return value === bound;
    }
  });
}

function matches(row: Row, where: Row): boolean {
  return Object.entries(where).every(([key, expected]) => {
    if (key === 'OR') return (expected as Row[]).some((branch) => matches(row, branch));
    if (key === 'AND') return (expected as Row[]).every((branch) => matches(row, branch));
    return matchesValue(row[key], expected);
  });
}

type Direction = 'asc' | 'desc';
type Order = Record<string, Direction | { sort: Direction; nulls: 'first' | 'last' }>;

function sorted(rows: Row[], orderBy?: Order | Order[]): Row[] {
  const orders = ([] as Order[]).concat(orderBy ?? []);
  if (orders.length === 0) return rows;
  return [...rows].sort((left, right) => {
    for (const order of orders) {
      const [field, rule] = Object.entries(order)[0] as [string, Order[string]];
      const { sort, nulls } = typeof rule === 'string' ? { sort: rule, nulls: null } : rule;
      const a = comparable(left[field]) as number;
      const b = comparable(right[field]) as number;
      if (a === b) continue;
      if (nulls && (a === null || b === null)) {
        return (a === null) === (nulls === 'first') ? -1 : 1;
      }
      return (a < b ? -1 : 1) * (sort === 'asc' ? 1 : -1);
    }
    return 0;
  });
}

interface FindArgs {
  where?: Row;
  orderBy?: Order | Order[];
  take?: number;
  distinct?: string[];
}

/** The key a unique `where` addresses: a plain field filter or a compound `{ a_b: { a, b } }`. */
function flattenUnique(where: Row): Row {
  const [first] = Object.values(where);
  return Object.keys(where).length === 1 && isPlainObject(first) ? first : where;
}

/**
 * An in-memory stand-in for one Prisma delegate. Understands equality, null, Date, the
 * in/notIn/not/gt/gte/lt/lte operators, OR/AND and filters on a nested object held in the row.
 * A query that forgets its user filter therefore returns other users' rows, and a test fails.
 */
export function fakeTable(rows: Row[], options: { unique?: string[] } = {}) {
  const find = ({ where = {}, orderBy, take, distinct }: FindArgs = {}) => {
    let hit = sorted(
      rows.filter((row) => matches(row, where)),
      orderBy,
    );
    if (distinct) {
      const seen = new Set<string>();
      hit = hit.filter((row) => {
        const key = distinct.map((field) => String(row[field])).join('|');
        if (seen.has(key)) return false;
        seen.add(key);
        return true;
      });
    }
    return take === undefined ? hit : hit.slice(0, take);
  };

  return {
    rows,
    async findFirst(args: FindArgs) {
      return find(args)[0] ?? null;
    },
    async findMany(args: FindArgs = {}) {
      return find(args);
    },
    async findUnique({ where }: { where: Row }) {
      return rows.find((row) => matches(row, flattenUnique(where))) ?? null;
    },
    async count({ where = {} }: { where?: Row } = {}) {
      return find({ where }).length;
    },
    async aggregate({ where = {} }: { where?: Row }) {
      const hit = find({ where });
      const scores = hit.map((row) => row.score).filter((v): v is number => typeof v === 'number');
      return {
        _count: { _all: hit.length },
        _avg: { score: scores.length ? scores.reduce((a, b) => a + b, 0) / scores.length : null },
      };
    },
    async updateMany({ where, data }: { where: Row; data: Row }) {
      const hit = find({ where });
      for (const row of hit) Object.assign(row, data);
      return { count: hit.length };
    },
    async update({ where, data }: { where: Row; data: Row }) {
      const row = rows.find((candidate) => matches(candidate, flattenUnique(where)));
      if (!row) throw new Error('record not found');
      return Object.assign(row, data);
    },
    async upsert({ where, create, update }: { where: Row; create: Row; update: Row }) {
      const row = rows.find((candidate) => matches(candidate, flattenUnique(where)));
      if (row) return Object.assign(row, update);
      const created = { ...create };
      rows.push(created);
      return created;
    },
    async create({ data }: { data: Row }) {
      const created = { id: `row-${rows.length + 1}`, ...data };
      rows.push(created);
      return created;
    },
    async createMany({ data, skipDuplicates }: { data: Row[]; skipDuplicates?: boolean }) {
      const key = (item: Row) =>
        (options.unique ?? []).map((field) => String(item[field])).join('|');
      let count = 0;
      for (const item of data) {
        const taken = options.unique && rows.some((row) => key(row) === key(item));
        if (taken && skipDuplicates) continue;
        if (taken) throw new Error(`unique constraint on ${options.unique?.join(',')}`);
        rows.push({ ...item });
        count += 1;
      }
      return { count };
    },
  };
}
