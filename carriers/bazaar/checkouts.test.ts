import assert from "node:assert/strict";
import { test } from "node:test";
import type { CarrierCheckout, CarrierPayments, CarrierSql, CarrierSqlParam } from "@archival/carrier";
import { RECHECK_MINUTES, allCheckouts, markPaid, recordCheckout } from "./checkouts.ts";
import { HOLD_MINUTES } from "./order.ts";

type Row = { id: string; quantities: string; status: string; created_at: number; checked_at: number };

/** Just enough of SQLite for the statements checkouts.ts sends. */
const fakeSql = () => {
  const rows: Row[] = [];
  const run = (sql: string, params: CarrierSqlParam[]) => {
    if (sql.startsWith("CREATE")) return [];
    if (sql.startsWith("INSERT")) {
      const [id, quantities, , , , , created, checked] = params as [string, string, ...unknown[]];
      if (!rows.some((row) => row.id === id)) {
        rows.push({ id, quantities, status: "open", created_at: created as number, checked_at: checked as number });
      }
      return [];
    }
    if (sql.startsWith("SELECT")) return rows.map((row) => ({ ...row }));
    if (sql.startsWith("UPDATE") && sql.includes("status = 'paid'")) {
      const [checked, id] = params as [number, string];
      const row = rows.find((entry) => entry.id === id);
      if (row) Object.assign(row, { status: "paid", checked_at: checked });
      return [];
    }
    if (sql.startsWith("UPDATE")) {
      const [status, checked, id] = params as [string, number, string];
      const row = rows.find((entry) => entry.id === id);
      if (row) Object.assign(row, { status, checked_at: checked });
      return [];
    }
    throw new Error(`unexpected statement: ${sql}`);
  };
  const sql = {
    exec: async (statement: string, ...params: CarrierSqlParam[]) => run(statement, params),
    transaction: async (statements: [string, ...CarrierSqlParam[]][]) =>
      statements.map(([statement, ...params]) => run(statement, params)),
  } as unknown as CarrierSql;
  return { sql, rows };
};

const fakePayments = (statuses: Record<string, CarrierCheckout["status"]>) => {
  const asked: string[] = [];
  const payments = {
    checkout: {
      get: async (id: string): Promise<CarrierCheckout> => {
        asked.push(id);
        if (!statuses[id]) throw new Error("That is not a checkout this site made");
        return { id, status: statuses[id], amountTotal: null, currency: null, customerEmail: null };
      },
    },
  } as unknown as CarrierPayments;
  return { payments, asked };
};

const buyer = { summary: "1 × Tamalada", name: "Ada", email: "ada@example.com", phone: "+17605550100" };
const minutes = (count: number) => count * 60_000;

test("open checkouts past their hold are asked about again, at most every few minutes", async () => {
  const { sql, rows } = fakeSql();
  const start = Date.parse("2026-12-20T20:00:00Z");
  await recordCheckout(sql, { ...buyer, id: "fresh", quantities: { Tamalada: 2 } }, start + minutes(30));
  await recordCheckout(sql, { ...buyer, id: "late", quantities: { Tamalada: 3 } }, start);
  await recordCheckout(sql, { ...buyer, id: "gone", quantities: { Tamalada: 4 } }, start);
  await recordCheckout(sql, { ...buyer, id: "late", quantities: { Tamalada: 9 } }, start);

  const { payments, asked } = fakePayments({ late: "paid", fresh: "open" });
  const now = start + minutes(HOLD_MINUTES + 15);
  const held = await allCheckouts(sql, payments, now);
  assert.deepEqual(asked.sort(), ["gone", "late"]);
  assert.deepEqual(
    held.map((checkout) => [checkout.status, checkout.quantities]),
    [
      ["open", { Tamalada: 2 }],
      ["paid", { Tamalada: 3 }],
      ["open", { Tamalada: 4 }],
    ],
  );
  assert.equal(rows.find((row) => row.id === "late")?.status, "paid");
  assert.equal(rows.find((row) => row.id === "gone")?.checked_at, now);

  asked.length = 0;
  await allCheckouts(sql, payments, now + minutes(RECHECK_MINUTES - 1));
  assert.deepEqual(asked, []);
  await allCheckouts(sql, payments, now + minutes(RECHECK_MINUTES));
  assert.deepEqual(asked, ["gone"]);
});

test("a checkout archival reports paid holds its spots without being asked about", async () => {
  const { sql, rows } = fakeSql();
  const start = Date.parse("2026-12-20T20:00:00Z");
  await recordCheckout(sql, { ...buyer, id: "bought", quantities: { "Cookie Box": 2 } }, start);
  await markPaid(sql, "bought", start + minutes(1));
  await markPaid(sql, "unknown", start + minutes(1));
  assert.equal(rows.length, 1);

  const { payments, asked } = fakePayments({});
  const held = await allCheckouts(sql, payments, start + minutes(HOLD_MINUTES + 60));
  assert.deepEqual(asked, []);
  assert.deepEqual(
    held.map((checkout) => [checkout.status, checkout.quantities]),
    [["paid", { "Cookie Box": 2 }]],
  );
});
