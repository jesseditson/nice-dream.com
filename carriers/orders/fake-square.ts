/**
 * A stand-in for the Square endpoints the carrier calls, backed by a catalog
 * fixture, for tests and for running the page locally without a Square account.
 */
import type { CatalogObject } from "./menu.ts";

type Call = { method: string; path: string; body: unknown };

export type FakeSquareOptions = {
  /** Square error code the next payments are refused with, e.g. "CVV_FAILURE". */
  decline?: string;
  counts?: Record<string, number>;
  taxRate?: number;
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

export const fakeSquare = (objects: CatalogObject[], options: FakeSquareOptions = {}) => {
  const calls: Call[] = [];
  const orders = new Map<string, Record<string, unknown>>();
  const payments: Record<string, unknown>[] = [];
  const byKey = new Map<string, unknown>();
  const byId = new Map(objects.map((object) => [object.id, object]));
  const variations = new Map(
    objects.flatMap((object) => (object.item_data?.variations ?? []).map((variation) => [variation.id, variation])),
  );
  const modifiers = new Map(
    objects.flatMap((object) => (object.modifier_list_data?.modifiers ?? []).map((modifier) => [modifier.id, modifier])),
  );
  const taxRate = options.taxRate ?? 0.0875;

  const price = (order: Record<string, unknown>) => {
    const lines = (order.line_items as { catalog_object_id: string; quantity: string; modifiers?: { catalog_object_id: string; quantity: string }[] }[]) ?? [];
    const subtotal = lines.reduce((sum, line) => {
      const base = variations.get(line.catalog_object_id)?.item_variation_data?.price_money?.amount ?? 0;
      const extras = (line.modifiers ?? []).reduce(
        (total, modifier) =>
          total + (modifiers.get(modifier.catalog_object_id)?.modifier_data?.price_money?.amount ?? 0) * Number(modifier.quantity),
        0,
      );
      return sum + (base + extras) * Number(line.quantity);
    }, 0);
    const tax = Math.round(subtotal * taxRate);
    return {
      ...order,
      total_money: { amount: subtotal + tax, currency: "USD" },
      total_tax_money: { amount: tax, currency: "USD" },
    };
  };

  const fetcher = async (input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    const method = (init.method ?? "GET").toUpperCase();
    const body = init.body ? JSON.parse(String(init.body)) : undefined;
    calls.push({ method, path: url.pathname + url.search, body });
    const path = url.pathname;

    if (path === "/oauth2/token/status") return json(200, { client_id: "sq0idp-fake-application" });
    if (path === "/v2/catalog/list") {
      return json(200, { objects: objects.filter((object) => object.type === "CATEGORY") });
    }
    if (path === "/v2/catalog/search-catalog-items") {
      const wanted = new Set(body.category_ids as string[]);
      return json(200, {
        items: objects.filter(
          (object) => object.type === "ITEM" && (object.item_data?.categories ?? []).some((entry) => wanted.has(entry.id)),
        ),
      });
    }
    if (path === "/v2/catalog/batch-retrieve") {
      const found = (body.object_ids as string[]).map((id) => byId.get(id)).filter((object) => object != null);
      const related = new Set<string>();
      for (const object of found) {
        for (const id of object.category_data?.availability_period_ids ?? []) related.add(id);
        for (const info of object.item_data?.modifier_list_info ?? []) related.add(info.modifier_list_id);
        for (const id of object.item_data?.image_ids ?? []) related.add(id);
        for (const entry of object.item_data?.categories ?? []) related.add(entry.id);
      }
      return json(200, {
        objects: found,
        related_objects: [...related].map((id) => byId.get(id)).filter((object) => object != null),
      });
    }
    if (path === "/v2/inventory/counts/batch-retrieve") {
      return json(200, {
        counts: (body.catalog_object_ids as string[])
          .filter((id) => options.counts?.[id] != null)
          .map((id) => ({ catalog_object_id: id, quantity: String(options.counts![id]), state: "IN_STOCK" })),
      });
    }
    if (path === "/v2/orders/calculate") return json(200, { order: price(body.order) });
    if (path === "/v2/orders" && method === "POST") {
      const seen = byKey.get(body.idempotency_key);
      if (seen) return json(200, { order: seen });
      const order = { ...price(body.order), id: `ORDER${orders.size + 1}`, version: 1, state: "OPEN" };
      orders.set(order.id, order);
      byKey.set(body.idempotency_key, order);
      return json(200, { order });
    }
    if (path.startsWith("/v2/orders/") && method === "PUT") {
      const order = orders.get(decodeURIComponent(path.slice("/v2/orders/".length)));
      if (!order) return json(404, { errors: [{ code: "NOT_FOUND" }] });
      Object.assign(order, { state: body.order.state, version: Number(order.version) + 1 });
      return json(200, { order });
    }
    if (path === "/v2/payments") {
      const seen = byKey.get(body.idempotency_key);
      if (seen) return json(200, { payment: seen });
      if (options.decline) {
        return json(400, { errors: [{ category: "PAYMENT_METHOD_ERROR", code: options.decline, detail: "declined" }] });
      }
      const order = orders.get(body.order_id);
      const total = (order?.total_money as { amount: number } | undefined)?.amount;
      if (body.amount_money.amount !== total) {
        return json(400, { errors: [{ category: "INVALID_REQUEST_ERROR", code: "INVALID_VALUE", detail: "amount" }] });
      }
      const payment = { ...body, id: `PAY${payments.length + 1}`, status: "COMPLETED", receipt_url: "https://squareup.com/receipt/fake" };
      payments.push(payment);
      byKey.set(body.idempotency_key, payment);
      if (order) order.state = "OPEN";
      return json(200, { payment });
    }
    return json(404, { errors: [{ code: "NOT_FOUND", detail: `${method} ${path}` }] });
  };

  return { fetcher, calls, orders, payments, options };
};
