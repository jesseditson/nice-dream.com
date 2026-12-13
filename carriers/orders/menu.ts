/**
 * The menus the page sells, read from Square's catalog, and the rules a cart is
 * checked against before it becomes an order. Everything here is pure: the
 * Square calls are in square.ts.
 *
 * An item's variations are the choice the customer makes first (a bowl's
 * protein, a cake's flavor) and its modifier lists are the options after it.
 * Lists that are disabled or hidden from customers are skipped, so For Here or
 * To Go never shows.
 */
import { type MenuHours, type Period, weekdayIndex, parseClock } from "./pickup.ts";

type Money = { amount?: number | null; currency?: string };

type LocationOverride = {
  location_id?: string;
  price_money?: Money;
  sold_out?: boolean;
  track_inventory?: boolean;
};

export type CatalogObject = {
  type: string;
  id: string;
  is_deleted?: boolean;
  present_at_all_locations?: boolean;
  present_at_location_ids?: string[];
  absent_at_location_ids?: string[];
  category_data?: {
    name?: string;
    category_type?: string;
    parent_category?: { id?: string; ordinal?: number };
    root_category?: string;
    availability_period_ids?: string[];
  };
  item_data?: {
    name?: string;
    description_plaintext?: string;
    description?: string;
    is_archived?: boolean;
    ecom_visibility?: string;
    image_ids?: string[];
    categories?: { id: string; ordinal?: number }[];
    modifier_list_info?: {
      modifier_list_id: string;
      modifier_overrides?: { modifier_id: string; on_by_default?: boolean }[];
      min_selected_modifiers?: number;
      max_selected_modifiers?: number;
      enabled?: boolean;
      hidden_from_customer?: boolean;
      ordinal?: number;
    }[];
    variations?: CatalogObject[];
  };
  item_variation_data?: {
    item_id?: string;
    name?: string;
    ordinal?: number;
    pricing_type?: string;
    price_money?: Money;
    sellable?: boolean;
    track_inventory?: boolean;
    location_overrides?: LocationOverride[];
  };
  modifier_list_data?: {
    name?: string;
    selection_type?: string;
    modifier_type?: string;
    allow_quantities?: boolean;
    min_selected_modifiers?: number;
    max_selected_modifiers?: number;
    modifiers?: CatalogObject[];
  };
  modifier_data?: {
    name?: string;
    price_money?: Money;
    on_by_default?: boolean;
    ordinal?: number;
    hidden_online?: boolean;
    location_overrides?: LocationOverride[];
  };
  image_data?: { url?: string };
  availability_period_data?: { day_of_week?: string; start_local_time?: string; end_local_time?: string };
};

export type Option = { id: string; name: string; priceCents: number; soldOut: boolean; defaultQuantity: number };

/** `max` is null when there's no limit. `quantities` lets one option be picked more than once. */
export type OptionGroup = { id: string; name: string; min: number; max: number | null; quantities: boolean; options: Option[] };

/** `stock` is how many are left when Square tracks the variation's inventory, null otherwise. */
export type Variation = { id: string; name: string; priceCents: number; soldOut: boolean; tracked: boolean; stock: number | null };

export type Item = {
  id: string;
  menuId: string;
  name: string;
  description: string;
  imageUrl: string;
  variations: Variation[];
  optionGroups: OptionGroup[];
  soldOut: boolean;
};

export type Group = { id: string; name: string; items: Item[] };

export type Menu = MenuHours & { groups: Group[] };

/** A row of online_order.options: a label and limits for one list, on one item or (blank item) all of them. */
export type OptionSetting = {
  itemId: string;
  listId: string;
  label: string;
  min: number | null;
  max: number | null;
  hidden: boolean;
};

/** A Square item to show on a page menu that Square doesn't list it on. */
export type Extra = { itemId: string; menuId: string };

/** Everything buildMenus reads: the categories and items Square returned, and inventory where it's tracked. */
export type Snapshot = {
  locationId: string;
  menuIds: string[];
  /** Every catalog object fetched: categories, items, modifier lists, images, availability periods. */
  objects: CatalogObject[];
  /** Variation id → quantity in stock; null when the counts couldn't be read. */
  counts: Map<string, number> | null;
  settings: OptionSetting[];
  extras: Extra[];
};

export const MAX_QUANTITY = 20;
export const MAX_LINES = 30;

const cents = (money: Money | undefined): number | null =>
  money && typeof money.amount === "number" && Number.isFinite(money.amount) ? money.amount : null;

export const atLocation = (object: CatalogObject, locationId: string): boolean => {
  if (object.is_deleted) return false;
  if (object.present_at_all_locations === false) return (object.present_at_location_ids ?? []).includes(locationId);
  return !(object.absent_at_location_ids ?? []).includes(locationId);
};

const override = (overrides: LocationOverride[] | undefined, locationId: string): LocationOverride =>
  (overrides ?? []).find((entry) => entry.location_id === locationId) ?? {};

const byOrdinal = <T extends { ordinal: number }>(a: T, b: T): number => a.ordinal - b.ordinal;

const setting = (settings: OptionSetting[], itemId: string, listId: string): OptionSetting | undefined =>
  settings.find((row) => row.listId === listId && row.itemId === itemId) ??
  settings.find((row) => row.listId === listId && row.itemId === "");

const readVariation = (object: CatalogObject, snapshot: Snapshot): (Variation & { ordinal: number }) | null => {
  const data = object.item_variation_data;
  if (!data || !atLocation(object, snapshot.locationId) || data.sellable === false) return null;
  if (data.pricing_type && data.pricing_type !== "FIXED_PRICING") return null;
  const local = override(data.location_overrides, snapshot.locationId);
  const price = cents(local.price_money) ?? cents(data.price_money);
  if (price == null) return null;
  const tracked = local.track_inventory ?? data.track_inventory ?? false;
  const count = snapshot.counts?.get(object.id);
  const stock = tracked && snapshot.counts ? Math.max(0, Math.floor(count ?? 0)) : null;
  return {
    id: object.id,
    name: (data.name ?? "").trim(),
    priceCents: price,
    soldOut: local.sold_out === true || stock === 0,
    tracked,
    stock,
    ordinal: data.ordinal ?? 0,
  };
};

const readOptionGroup = (
  info: NonNullable<NonNullable<CatalogObject["item_data"]>["modifier_list_info"]>[number],
  itemId: string,
  lists: Map<string, CatalogObject>,
  snapshot: Snapshot,
): (OptionGroup & { ordinal: number }) | null => {
  if (info.enabled === false || info.hidden_from_customer) return null;
  const row = setting(snapshot.settings, itemId, info.modifier_list_id);
  if (row?.hidden) return null;
  const list = lists.get(info.modifier_list_id);
  const data = list?.modifier_list_data;
  if (!list || !data || !atLocation(list, snapshot.locationId)) return null;
  if (data.modifier_type && data.modifier_type !== "LIST") return null;

  const defaults = new Map((info.modifier_overrides ?? []).map((entry) => [entry.modifier_id, entry.on_by_default]));
  const options = (data.modifiers ?? [])
    .filter((modifier) => modifier.modifier_data && !modifier.modifier_data.hidden_online && atLocation(modifier, snapshot.locationId))
    .map((modifier) => {
      const modifierData = modifier.modifier_data!;
      const local = override(modifierData.location_overrides, snapshot.locationId);
      const soldOut = local.sold_out === true;
      const onByDefault = defaults.get(modifier.id) ?? modifierData.on_by_default ?? false;
      return {
        id: modifier.id,
        name: (modifierData.name ?? "").trim(),
        priceCents: cents(local.price_money) ?? cents(modifierData.price_money) ?? 0,
        soldOut,
        defaultQuantity: onByDefault && !soldOut ? 1 : 0,
        ordinal: modifierData.ordinal ?? 0,
      };
    })
    .sort(byOrdinal)
    .map(({ ordinal: _, ...option }) => option);
  if (!options.length) return null;

  const single = data.selection_type === "SINGLE";
  const chosen = (own: number | undefined, listWide: number | undefined): number | null =>
    own != null && own >= 0 ? own : listWide != null && listWide >= 0 ? listWide : null;
  let min = row?.min ?? chosen(info.min_selected_modifiers, data.min_selected_modifiers) ?? 0;
  let max = row?.max ?? chosen(info.max_selected_modifiers, data.max_selected_modifiers) ?? (single ? 1 : null);
  if (max != null && max < 1) max = null;
  if (max != null && min > max) min = max;

  let budget = max ?? Infinity;
  for (const option of options) {
    if (budget <= 0) option.defaultQuantity = 0;
    budget -= option.defaultQuantity;
  }

  return {
    id: list.id,
    name: row?.label || (data.name ?? "").trim(),
    min,
    max,
    quantities: data.allow_quantities === true && max !== 1,
    options,
    ordinal: info.ordinal ?? 0,
  };
};

const readItem = (
  item: CatalogObject,
  menuId: string,
  snapshot: Snapshot,
  byId: Map<string, CatalogObject>,
  lists: Map<string, CatalogObject>,
): Item | null => {
  const data = item.item_data;
  if (!data || data.is_archived || data.ecom_visibility === "HIDDEN") return null;
  if (!atLocation(item, snapshot.locationId)) return null;
  const variations = (data.variations ?? [])
    .map((variation) => readVariation(variation, snapshot))
    .filter((variation) => variation != null)
    .sort(byOrdinal)
    .map(({ ordinal: _, ...variation }) => variation);
  if (!variations.length) return null;
  const optionGroups = (data.modifier_list_info ?? [])
    .map((info) => readOptionGroup(info, item.id, lists, snapshot))
    .filter((group) => group != null)
    .sort(byOrdinal)
    .map(({ ordinal: _, ...group }) => group);
  return {
    id: item.id,
    menuId,
    name: (data.name ?? "").trim(),
    description: (data.description_plaintext ?? data.description ?? "").trim(),
    imageUrl: (data.image_ids ?? []).map((id) => byId.get(id)?.image_data?.url).find(Boolean) ?? "",
    variations,
    optionGroups,
    soldOut: data.ecom_visibility === "UNAVAILABLE" || variations.every((variation) => variation.soldOut),
  };
};

/**
 * The menus in online_order.menus order, each with its groups and items as Square has them, plus any
 * `extras` placed on a menu, in their own group after Square's.
 */
export const buildMenus = (snapshot: Snapshot): Menu[] => {
  const byId = new Map(snapshot.objects.map((object) => [object.id, object]));
  const categories = snapshot.objects.filter((object) => object.type === "CATEGORY" && !object.is_deleted);
  const items = snapshot.objects.filter((object) => object.type === "ITEM");
  const lists = new Map(
    snapshot.objects.filter((object) => object.type === "MODIFIER_LIST").map((object) => [object.id, object]),
  );

  return snapshot.menuIds.flatMap((menuId) => {
    const menu = byId.get(menuId);
    if (!menu?.category_data || menu.is_deleted) return [];
    const periods: Period[] = (menu.category_data.availability_period_ids ?? []).flatMap((id) => {
      const data = byId.get(id)?.availability_period_data;
      const day = weekdayIndex(data?.day_of_week ?? "");
      const start = parseClock(data?.start_local_time);
      const end = parseClock(data?.end_local_time);
      return day >= 0 && start != null && end != null ? [{ day, start, end }] : [];
    });

    const groups = categories
      .filter((category) => category.category_data?.parent_category?.id === menuId)
      .sort((a, b) => (a.category_data?.parent_category?.ordinal ?? 0) - (b.category_data?.parent_category?.ordinal ?? 0))
      .map((category): Group => {
        const placed = items.flatMap((item) => {
          const place = item.item_data?.categories?.find((entry) => entry.id === category.id);
          const entry = place ? readItem(item, menuId, snapshot, byId, lists) : null;
          return entry ? [{ entry, ordinal: place?.ordinal ?? 0 }] : [];
        });
        return {
          id: category.id,
          name: (category.category_data?.name ?? "").trim(),
          items: placed.sort(byOrdinal).map(({ entry }) => entry),
        };
      })
      .filter((group) => group.items.length);

    const listed = new Set(groups.flatMap((group) => group.items.map((entry) => entry.id)));
    const added = snapshot.extras.flatMap((extra) => {
      if (extra.menuId !== menuId || listed.has(extra.itemId)) return [];
      const object = byId.get(extra.itemId);
      const entry = object?.type === "ITEM" ? readItem(object, menuId, snapshot, byId, lists) : null;
      if (!entry) return [];
      listed.add(entry.id);
      return [entry];
    });
    if (added.length) groups.push({ id: `${menuId}-added`, name: "", items: added });

    return [{ id: menuId, name: (menu.category_data.name ?? "").trim(), periods, groups }];
  });
};

// ---- carts ---------------------------------------------------------------------

export type PricedOption = { group: OptionGroup; option: Option; quantity: number };

export type PricedLine = {
  item: Item;
  variation: Variation;
  quantity: number;
  options: PricedOption[];
  unitCents: number;
  totalCents: number;
};

const findItem = (menus: Menu[], itemId: string, menuId: string): Item | undefined => {
  const all = menus.flatMap((menu) => menu.groups.flatMap((group) => group.items));
  return all.find((item) => item.id === itemId && item.menuId === menuId) ?? all.find((item) => item.id === itemId);
};

const whole = (value: unknown, max: number): number | null => {
  const number = Number(value);
  return Number.isInteger(number) && number >= 0 && number <= max ? number : null;
};

const asRecord = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const countWord = (count: number): string =>
  ["no", "one", "two", "three", "four", "five", "six"][count] ?? String(count);

export const lineName = (item: Item, variation: Variation): string =>
  item.variations.length > 1 && variation.name ? `${item.name}, ${variation.name}` : item.name;

const groupRule = (group: OptionGroup, item: Item): string => {
  const what = `${group.name} on the ${item.name}`;
  if (group.max != null && group.min === group.max) return `Choose ${countWord(group.min)} for ${what}.`;
  if (group.max != null && group.min > 0) return `Choose ${countWord(group.min)} to ${countWord(group.max)} for ${what}.`;
  if (group.min > 0) return `Choose at least ${countWord(group.min)} for ${what}.`;
  return `Choose up to ${countWord(group.max ?? 0)} for ${what}.`;
};

/**
 * A cart as the page sends it, `[{ item, menu, variation, quantity, options: { <list id>: { <option id>: count } } }]`,
 * checked against the menus and priced. Anything the customer can fix comes back as `{ error }`.
 */
export const checkCart = (menus: Menu[], raw: unknown): { lines: PricedLine[] } | { error: string } => {
  if (!Array.isArray(raw) || !raw.length) return { error: "Your order is empty." };
  if (raw.length > MAX_LINES) return { error: `Up to ${MAX_LINES} different things per order.` };
  const lines: PricedLine[] = [];
  const stale = "Something in your order isn't on the menu any more — refresh the page and try again.";

  for (const entry of raw) {
    const fields = asRecord(entry);
    const item = findItem(menus, String(fields.item ?? ""), String(fields.menu ?? ""));
    const variation = item?.variations.find((candidate) => candidate.id === String(fields.variation ?? ""));
    if (!item || !variation) return { error: stale };
    const quantity = whole(fields.quantity, MAX_QUANTITY);
    if (!quantity) return { error: `Up to ${MAX_QUANTITY} of each, please.` };
    if (variation.soldOut) return { error: `Sorry, the ${lineName(item, variation)} just sold out.` };

    const picked = asRecord(fields.options);
    if (Object.keys(picked).some((listId) => !item.optionGroups.some((group) => group.id === listId))) {
      return { error: stale };
    }
    const options: PricedOption[] = [];
    for (const group of item.optionGroups) {
      const counts = asRecord(picked[group.id]);
      let total = 0;
      for (const [optionId, value] of Object.entries(counts)) {
        const option = group.options.find((candidate) => candidate.id === optionId);
        const count = whole(value, group.quantities ? MAX_QUANTITY : 1);
        if (!option || count == null) return { error: stale };
        if (!count) continue;
        if (option.soldOut) return { error: `Sorry, ${option.name} just sold out.` };
        options.push({ group, option, quantity: count });
        total += count;
      }
      if (total < group.min || (group.max != null && total > group.max)) return { error: groupRule(group, item) };
    }

    const unitCents =
      variation.priceCents + options.reduce((sum, entry) => sum + entry.option.priceCents * entry.quantity, 0);
    lines.push({ item, variation, quantity, options, unitCents, totalCents: unitCents * quantity });
  }

  const wanted = new Map<string, { line: PricedLine; count: number }>();
  for (const line of lines) {
    const seen = wanted.get(line.variation.id);
    wanted.set(line.variation.id, { line, count: (seen?.count ?? 0) + line.quantity });
  }
  for (const { line, count } of wanted.values()) {
    const stock = line.variation.stock;
    if (stock != null && count > stock) {
      return { error: `We only have ${stock} ${lineName(line.item, line.variation)} left.` };
    }
  }
  return { lines };
};

/** Whether a cart has anything whose count Square tracks. */
export const tracksStock = (lines: PricedLine[]): boolean => lines.some((line) => line.variation.tracked);

export const cartMenus = (lines: PricedLine[]): string[] => [...new Set(lines.map((line) => line.item.menuId))];

/** The order's line items for Square: catalog variations, with their options as modifiers. */
export const orderLineItems = (lines: PricedLine[]): unknown[] =>
  lines.map((line) => ({
    catalog_object_id: line.variation.id,
    quantity: String(line.quantity),
    ...(line.options.length
      ? {
          modifiers: line.options.map((entry) => ({
            catalog_object_id: entry.option.id,
            quantity: String(entry.quantity),
          })),
        }
      : {}),
  }));

/** `"Potato ×2, Veg"`: a line's options, for the page, email and Square note. */
export const optionsSummary = (line: PricedLine): string =>
  line.options.map((entry) => (entry.quantity > 1 ? `${entry.option.name} ×${entry.quantity}` : entry.option.name)).join(", ");

export const money = (amountCents: number): string => `$${(amountCents / 100).toFixed(2)}`;
