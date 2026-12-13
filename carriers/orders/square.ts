/**
 * The Square calls behind online ordering: the catalog and stock the menu is
 * read from, and the order and payment a checkout makes.
 */
import type { CatalogObject } from "./menu.ts";

const ORIGIN = "https://connect.squareup.com";
const SQUARE_VERSION = "2024-11-20";
const TIMEOUT_MS = 8000;

export type SquareFetch = typeof fetch;

export type SquareErrorDetail = { code?: string; detail?: string; category?: string };

export class SquareError extends Error {
  readonly status: number;
  readonly errors: SquareErrorDetail[];

  constructor(path: string, status: number, errors: SquareErrorDetail[], body: string) {
    super(`Square ${path} → ${status}: ${body}`);
    this.status = status;
    this.errors = errors;
  }
}

const square = async <T>(
  accessToken: string,
  method: "GET" | "POST" | "PUT",
  path: string,
  body: unknown,
  fetcher: SquareFetch,
): Promise<T> => {
  const response = await fetcher(`${ORIGIN}${path}`, {
    method,
    headers: {
      ...(body === undefined ? {} : { "content-type": "application/json" }),
      authorization: `Bearer ${accessToken}`,
      "square-version": SQUARE_VERSION,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await response.text();
  if (!response.ok) {
    let errors: SquareErrorDetail[] = [];
    try {
      errors = (JSON.parse(text) as { errors?: SquareErrorDetail[] }).errors ?? [];
    } catch {
      // not JSON; the status and body are still in the message
    }
    throw new SquareError(path, response.status, errors, text);
  }
  return JSON.parse(text) as T;
};

/** The categories, items, option lists, images and hours behind `menuIds` and `itemIds`, as Square has them now. */
export const fetchCatalog = async (
  accessToken: string,
  locationId: string,
  menuIds: string[],
  extraItemIds: string[] = [],
  fetcher: SquareFetch = fetch,
): Promise<CatalogObject[]> => {
  const categories: CatalogObject[] = [];
  let cursor: string | undefined;
  do {
    const query = new URLSearchParams({ types: "CATEGORY", ...(cursor ? { cursor } : {}) });
    const page = await square<{ objects?: CatalogObject[]; cursor?: string }>(
      accessToken,
      "GET",
      `/v2/catalog/list?${query}`,
      undefined,
      fetcher,
    );
    categories.push(...(page.objects ?? []));
    cursor = page.cursor || undefined;
  } while (cursor);

  const groupIds = categories
    .filter((category) => menuIds.includes(category.category_data?.parent_category?.id ?? ""))
    .map((category) => category.id);

  const itemIds: string[] = [];
  cursor = undefined;
  while (groupIds.length) {
    type ItemsPage = { items?: CatalogObject[]; cursor?: string };
    const page: ItemsPage = await square<ItemsPage>(
      accessToken,
      "POST",
      "/v2/catalog/search-catalog-items",
      { category_ids: groupIds, enabled_location_ids: [locationId], limit: 100, ...(cursor ? { cursor } : {}) },
      fetcher,
    );
    itemIds.push(...(page.items ?? []).map((item) => item.id));
    cursor = page.cursor || undefined;
    if (!cursor) break;
  }

  const retrieved = await square<{ objects?: CatalogObject[]; related_objects?: CatalogObject[] }>(
    accessToken,
    "POST",
    "/v2/catalog/batch-retrieve",
    { object_ids: [...new Set([...menuIds, ...itemIds, ...extraItemIds])], include_related_objects: true },
    fetcher,
  );

  const objects = new Map<string, CatalogObject>();
  for (const object of [...categories, ...(retrieved.related_objects ?? []), ...(retrieved.objects ?? [])]) {
    objects.set(object.id, object);
  }
  return [...objects.values()];
};

/** How many of each variation Square counts in stock at the location. */
export const stockCounts = async (
  accessToken: string,
  locationId: string,
  variationIds: string[],
  fetcher: SquareFetch = fetch,
): Promise<Map<string, number>> => {
  const counts = new Map<string, number>();
  let cursor: string | undefined;
  while (variationIds.length) {
    type CountsPage = { counts?: { catalog_object_id?: string; quantity?: string }[]; cursor?: string };
    const page: CountsPage = await square<CountsPage>(
      accessToken,
      "POST",
      "/v2/inventory/counts/batch-retrieve",
      {
        catalog_object_ids: variationIds,
        location_ids: [locationId],
        states: ["IN_STOCK"],
        ...(cursor ? { cursor } : {}),
      },
      fetcher,
    );
    for (const count of page.counts ?? []) {
      if (!count.catalog_object_id) continue;
      counts.set(count.catalog_object_id, (counts.get(count.catalog_object_id) ?? 0) + Number(count.quantity ?? 0));
    }
    cursor = page.cursor || undefined;
    if (!cursor) break;
  }
  return counts;
};

/** The Square app an access token belongs to, which the page's card form has to run as. */
export const applicationIdFor = async (accessToken: string, fetcher: SquareFetch = fetch): Promise<string> => {
  const status = await square<{ client_id?: string }>(accessToken, "POST", "/oauth2/token/status", {}, fetcher);
  if (!status.client_id) throw new Error("Square's token status had no client_id");
  return status.client_id;
};

export type Money = { amount: number; currency: string };

export type SquareOrder = {
  id?: string;
  version?: number;
  state?: string;
  total_money?: Money;
  total_tax_money?: Money;
  net_amount_due_money?: Money;
};

export type OrderDraft = {
  location_id: string;
  reference_id?: string;
  source?: { name: string };
  line_items: unknown[];
  fulfillments?: unknown[];
  pricing_options: { auto_apply_taxes: boolean };
};

export const calculateOrder = async (
  accessToken: string,
  order: OrderDraft,
  fetcher: SquareFetch = fetch,
): Promise<SquareOrder> => {
  const body = await square<{ order?: SquareOrder }>(accessToken, "POST", "/v2/orders/calculate", { order }, fetcher);
  if (!body.order) throw new Error("Square calculated no order");
  return body.order;
};

export const createOrder = async (
  accessToken: string,
  order: OrderDraft,
  idempotencyKey: string,
  fetcher: SquareFetch = fetch,
): Promise<SquareOrder> => {
  const body = await square<{ order?: SquareOrder }>(
    accessToken,
    "POST",
    "/v2/orders",
    { order, idempotency_key: idempotencyKey },
    fetcher,
  );
  if (!body.order?.id) throw new Error(`Square created no order: ${JSON.stringify(body)}`);
  return body.order;
};

/** Cancels an order that was never paid for, so it doesn't sit open in Square. */
export const cancelOrder = async (
  accessToken: string,
  locationId: string,
  order: SquareOrder,
  idempotencyKey: string,
  fetcher: SquareFetch = fetch,
): Promise<void> => {
  await square(
    accessToken,
    "PUT",
    `/v2/orders/${encodeURIComponent(order.id ?? "")}`,
    { order: { location_id: locationId, version: order.version, state: "CANCELED" }, idempotency_key: idempotencyKey },
    fetcher,
  );
};

export type PaymentRequest = {
  source_id: string;
  idempotency_key: string;
  amount_money: Money;
  tip_money?: Money;
  order_id: string;
  location_id: string;
  reference_id: string;
  buyer_email_address: string;
  note: string;
  verification_token?: string;
  autocomplete: true;
};

export type Payment = { id?: string; status?: string; receipt_url?: string; total_money?: Money };

export const createPayment = async (
  accessToken: string,
  payment: PaymentRequest,
  fetcher: SquareFetch = fetch,
): Promise<Payment> => {
  const body = await square<{ payment?: Payment }>(accessToken, "POST", "/v2/payments", payment, fetcher);
  if (!body.payment?.id) throw new Error(`Square made no payment: ${JSON.stringify(body)}`);
  return body.payment;
};

const DECLINES: Record<string, string> = {
  CVV_FAILURE: "The card's security code didn't match. Check it and try again.",
  VERIFY_CVV_FAILURE: "The card's security code didn't match. Check it and try again.",
  ADDRESS_VERIFICATION_FAILURE: "The card's ZIP code didn't match. Check it and try again.",
  VERIFY_AVS_FAILURE: "The card's ZIP code didn't match. Check it and try again.",
  INVALID_EXPIRATION: "The card's expiration date isn't right. Check it and try again.",
  CARD_EXPIRED: "That card has expired. Try another one.",
  INSUFFICIENT_FUNDS: "That card was declined for insufficient funds. Try another one.",
  CARD_NOT_SUPPORTED: "We can't take that kind of card online. Try another one.",
  INVALID_CARD: "That card number isn't right. Check it and try again.",
  INVALID_CARD_DATA: "That card number isn't right. Check it and try again.",
  CARD_DECLINED_VERIFICATION_REQUIRED: "Your bank needs to verify this payment. Try again, or use another card.",
};

/** What to tell the customer when Square refuses a payment, or null when it wasn't the card's fault. */
export const declineMessage = (error: unknown): string | null => {
  if (!(error instanceof SquareError) || error.status >= 500) return null;
  const codes = error.errors.map((entry) => entry.code ?? "");
  for (const code of codes) if (DECLINES[code]) return DECLINES[code];
  if (error.errors.some((entry) => entry.category === "PAYMENT_METHOD_ERROR")) {
    return "Your card was declined. Try another card, or check the details and try again.";
  }
  return null;
};
