// Guarded status assignment extraction (STAPI-002, epic 20 FR-137) for
// TS/JS, Python, Java and C#. parseSource returns `statusAssignments`:
//   { enumName, field, guardValues, assignedValue, functionName, line }
// for each assignment of an enum member (or string literal) to a field that
// sits under a guard on the same field: an if / elif test, a switch / match
// case, or an arm of a switch expression on the field. Multi-value guards
// (||, `in`, includes, `or` patterns, several case labels) give every value.
// An assignment with no guard on the same field is not recorded.
import { describe, it, expect, beforeAll } from 'vitest';
import { loadGrammars } from '../../../../src/worker/parse/grammarLoader.js';
import { parseSource } from '../../../../src/worker/parse/extractSymbols.js';
import {
  STATUS_ASSIGNMENT_LANGUAGES,
  extractStatusAssignments,
} from '../../../../src/worker/parse/statusAssignments/index.js';

let grammars;
beforeAll(async () => {
  grammars = await loadGrammars({ languages: ['javascript', 'typescript', 'tsx', 'python', 'java', 'c_sharp'] });
});

const extract = (language, text) => {
  const r = parseSource({ language, text, grammars, quality: false });
  expect(r.status, r.error).toBe('parsed');
  return r.statusAssignments;
};

/** Rows as [enumName, field, guardValues, assignedValue, functionName, line]. */
const rows = (list) => list.map((a) => [a.enumName, a.field, a.guardValues, a.assignedValue, a.functionName, a.line]);

describe('status assignment rules layout', () => {
  it('covers TS/JS, Python, Java and C#', () => {
    expect([...STATUS_ASSIGNMENT_LANGUAGES].sort()).toEqual(['c_sharp', 'java', 'javascript', 'python', 'tsx', 'typescript']);
  });

  it('returns nothing for languages without a rule', () => {
    expect(extractStatusAssignments({ language: 'go', root: null })).toEqual([]);
  });
});

describe('TypeScript / JavaScript', () => {
  it('records an if-guard on the same field (=== and ==, either side)', () => {
    const text = [
      'class Order {',
      '  pay() {',
      '    if (this.status === OrderStatus.New) this.status = OrderStatus.Paid;',
      '  }',
      '}',
      'function ship(o) {',
      '  if (OrderStatus.Paid == o.status) {',
      '    o.status = OrderStatus.Shipped;',
      '  }',
      '}',
    ].join('\n');
    expect(rows(extract('typescript', text))).toEqual([
      ['OrderStatus', 'status', ['New'], 'Paid', 'pay', 3],
      ['OrderStatus', 'status', ['Paid'], 'Shipped', 'ship', 8],
    ]);
  });

  it('records switch / case on the field, with fall-through labels, and skips default', () => {
    const text = [
      'function next(o) {',
      '  switch (o.status) {',
      "    case 'draft':",
      "    case 'new':",
      "      o.status = 'paid';",
      '      break;',
      '    default:',
      "      o.status = 'error';",
      '  }',
      '}',
    ].join('\n');
    expect(rows(extract('javascript', text))).toEqual([[null, 'status', ['draft', 'new'], 'paid', 'next', 5]]);
  });

  it('records multi-value guards (|| and [..].includes) and an else-if', () => {
    const text = [
      'const cancel = (o) => {',
      '  if (o.status === Status.New || o.status === Status.Paid) {',
      '    o.status = Status.Cancelled;',
      '  } else if ([Status.Shipped, Status.Delivered].includes(o.status) && o.canReturn) {',
      '    o.status = Status.Returned;',
      '  }',
      '};',
    ].join('\n');
    expect(rows(extract('tsx', text))).toEqual([
      ['Status', 'status', ['New', 'Paid'], 'Cancelled', 'cancel', 3],
      ['Status', 'status', ['Shipped', 'Delivered'], 'Returned', 'cancel', 5],
    ]);
  });

  it('does not record an assignment with no guard on the same field', () => {
    const text = [
      'function reset(o) {',
      '  o.status = Status.New;',
      '  if (o.kind === Kind.A) o.status = Status.Paid;',
      '  if (o.status === Status.New) other.status = Status.Paid;',
      '  if (o.status === Status.New) { } else { o.status = Status.Paid; }',
      '}',
    ].join('\n');
    expect(extract('typescript', text)).toEqual([]);
  });
});

describe('Python', () => {
  it('records if / elif guards on the same field', () => {
    const text = [
      'class Order:',
      '    def advance(self):',
      '        if self.status == OrderStatus.NEW:',
      '            self.status = OrderStatus.PAID',
      '        elif self.status is OrderStatus.PAID:',
      '            self.status = OrderStatus.SHIPPED',
      '        else:',
      '            self.status = OrderStatus.ERROR',
      '',
    ].join('\n');
    expect(rows(extract('python', text))).toEqual([
      ['OrderStatus', 'status', ['NEW'], 'PAID', 'advance', 4],
      ['OrderStatus', 'status', ['PAID'], 'SHIPPED', 'advance', 6],
    ]);
  });

  it('records match / case on the field, with | patterns, and skips the wildcard case', () => {
    const text = [
      'def step(order):',
      '    match order.status:',
      '        case "new" | "draft":',
      '            order.status = "paid"',
      '        case _:',
      '            order.status = "error"',
      '',
    ].join('\n');
    expect(rows(extract('python', text))).toEqual([[null, 'status', ['new', 'draft'], 'paid', 'step', 4]]);
  });

  it('records multi-value guards (in, or)', () => {
    const text = [
      'def cancel(order):',
      '    if order.status in (Status.NEW, Status.PAID):',
      '        order.status = Status.CANCELLED',
      '    if order.status == Status.SHIPPED or order.status == Status.DELIVERED:',
      '        order.status = Status.RETURNED',
      '',
    ].join('\n');
    expect(rows(extract('python', text))).toEqual([
      ['Status', 'status', ['NEW', 'PAID'], 'CANCELLED', 'cancel', 3],
      ['Status', 'status', ['SHIPPED', 'DELIVERED'], 'RETURNED', 'cancel', 5],
    ]);
  });

  it('does not record an assignment with no guard on the same field', () => {
    const text = [
      'def reset(order):',
      '    order.status = Status.NEW',
      '    if order.kind == Kind.A:',
      '        order.status = Status.PAID',
      '',
    ].join('\n');
    expect(extract('python', text)).toEqual([]);
  });
});

describe('Java', () => {
  it('records if-guards, including getter / setter and equals()', () => {
    const text = [
      'class Order {',
      '  void pay() {',
      '    if (this.status == Status.NEW) this.status = Status.PAID;',
      '  }',
      '  void ship(Order o) {',
      '    if (o.getStatus().equals(Status.PAID)) { o.setStatus(Status.SHIPPED); }',
      '  }',
      '}',
    ].join('\n');
    expect(rows(extract('java', text))).toEqual([
      ['Status', 'status', ['NEW'], 'PAID', 'pay', 3],
      ['Status', 'status', ['PAID'], 'SHIPPED', 'ship', 6],
    ]);
  });

  it('records switch statements (labels and arrows) and switch expressions on the field', () => {
    const text = [
      'class Order {',
      '  void step() {',
      '    switch (status) {',
      '      case NEW:',
      '      case DRAFT:',
      '        status = Status.PAID;',
      '        break;',
      '      default:',
      '        status = Status.ERROR;',
      '    }',
      '    switch (this.status) {',
      '      case PAID, PACKED -> this.status = Status.SHIPPED;',
      '      default -> {}',
      '    }',
      '  }',
      '  void next() {',
      '    status = switch (status) {',
      '      case SHIPPED -> Status.DELIVERED;',
      '      default -> status;',
      '    };',
      '  }',
      '}',
    ].join('\n');
    expect(rows(extract('java', text))).toEqual([
      ['Status', 'status', ['NEW', 'DRAFT'], 'PAID', 'step', 6],
      ['Status', 'status', ['PAID', 'PACKED'], 'SHIPPED', 'step', 12],
      ['Status', 'status', ['SHIPPED'], 'DELIVERED', 'next', 18],
    ]);
  });

  it('records multi-value guards (|| and EnumSet.of(..).contains)', () => {
    const text = [
      'class Order {',
      '  void cancel() {',
      '    if (status == Status.NEW || status == Status.PAID) status = Status.CANCELLED;',
      '    if (EnumSet.of(Status.SHIPPED, Status.DELIVERED).contains(status)) status = Status.RETURNED;',
      '  }',
      '}',
    ].join('\n');
    expect(rows(extract('java', text))).toEqual([
      ['Status', 'status', ['NEW', 'PAID'], 'CANCELLED', 'cancel', 3],
      ['Status', 'status', ['SHIPPED', 'DELIVERED'], 'RETURNED', 'cancel', 4],
    ]);
  });

  it('does not record an assignment with no guard on the same field', () => {
    const text = [
      'class Order {',
      '  Order() { this.status = Status.NEW; }',
      '  void f() { if (kind == Kind.A) status = Status.PAID; }',
      '}',
    ].join('\n');
    expect(extract('java', text)).toEqual([]);
  });
});

describe('C#', () => {
  it('records an if-guard on the same field', () => {
    const text = [
      'class Order {',
      '  void Pay() {',
      '    if (this.Status == OrderStatus.New) Status = OrderStatus.Paid;',
      '  }',
      '}',
    ].join('\n');
    expect(rows(extract('c_sharp', text))).toEqual([['OrderStatus', 'Status', ['New'], 'Paid', 'Pay', 3]]);
  });

  it('records switch statements and switch expressions on the field', () => {
    const text = [
      'class Order {',
      '  void Step(Order o) {',
      '    switch (o.Status) {',
      '      case OrderStatus.New:',
      '      case OrderStatus.Draft:',
      '        o.Status = OrderStatus.Paid;',
      '        break;',
      '      default:',
      '        o.Status = OrderStatus.Error;',
      '        break;',
      '    }',
      '  }',
      '  void Next() {',
      '    Status = Status switch {',
      '      OrderStatus.Paid => OrderStatus.Shipped,',
      '      OrderStatus.Shipped or OrderStatus.Packed => OrderStatus.Delivered,',
      '      _ => Status,',
      '    };',
      '  }',
      '}',
    ].join('\n');
    expect(rows(extract('c_sharp', text))).toEqual([
      ['OrderStatus', 'Status', ['New', 'Draft'], 'Paid', 'Step', 6],
      ['OrderStatus', 'Status', ['Paid'], 'Shipped', 'Next', 15],
      ['OrderStatus', 'Status', ['Shipped', 'Packed'], 'Delivered', 'Next', 16],
    ]);
  });

  it('records multi-value guards (|| and is .. or ..)', () => {
    const text = [
      'class Order {',
      '  void Cancel() {',
      '    if (Status == OrderStatus.New || Status == OrderStatus.Paid) Status = OrderStatus.Cancelled;',
      '    if (Status is OrderStatus.Shipped or OrderStatus.Delivered) { Status = OrderStatus.Returned; }',
      '  }',
      '}',
    ].join('\n');
    expect(rows(extract('c_sharp', text))).toEqual([
      ['OrderStatus', 'Status', ['New', 'Paid'], 'Cancelled', 'Cancel', 3],
      ['OrderStatus', 'Status', ['Shipped', 'Delivered'], 'Returned', 'Cancel', 4],
    ]);
  });

  it('does not record an assignment with no guard on the same field', () => {
    const text = [
      'class Order {',
      '  public Order() { Status = OrderStatus.New; }',
      '  void F() { if (Kind == Kind.A) Status = OrderStatus.Paid; }',
      '}',
    ].join('\n');
    expect(extract('c_sharp', text)).toEqual([]);
  });
});
