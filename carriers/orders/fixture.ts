/**
 * A catalog shaped like Nice Dream's in Square on 2026-12-11: a Lunch menu (bowl, onigiri, box set) and a
 * Cakes menu (mini cake), with the option lists and hours they carry there. The à la carte sides sit on an
 * older Lunch menu, so the page only shows them through online_order.items rows with a menu.
 */
import type { CatalogObject, Extra, OptionSetting, Snapshot } from "./menu.ts";

export const LOCATION = "LD5VJT9B9ADK7";
export const LUNCH = "ZLKVIUUJ7O2ASILHBNSPBXPU";
export const CAKES = "Z4WOV5J3SD2WTKNQTGOMV43W";
export const BOWL = "E5243WGW2SPRQGCVLLUOMCDE";
export const ONIGIRI = "OWCJE6JX53SBYNWCV6SKCMOO";
export const BOX = "3YDBDG7WRZHYXST5JGZWADIG";
export const CAKE = "QQ6G6JN6URVU4Z2UFLNIR6ZR";
export const SIDE_PICKLES = "HGBAQZSVUKN4HNNAJNSGNI3Y";
export const SIDE_POTATO = "O2FYQ4RF6BIZIVKDBKOOQR2E";
export const SIDE_GREENS = "CEAOY3OOBWM5GXIDMFXLOUN5";
export const SIDES = "XOT5FDOEFABPQVIOK5AMYJPD";
export const DIET = "SC5PFGUSLSFYK4K5EGSNHZEH";
export const BOX_FLAVORS = "4HLS5RDQGJVQWQ3CABDMQG3F";
export const DINING = "R4LDLN4A7FWQVRLD7UTGXRYA";

const here = { present_at_all_locations: false, present_at_location_ids: [LOCATION] };

const period = (id: string, day: string, start: string, end: string): CatalogObject => ({
  type: "AVAILABILITY_PERIOD",
  id,
  availability_period_data: { day_of_week: day, start_local_time: start, end_local_time: end },
});

const variation = (id: string, itemId: string, name: string, cents: number, ordinal: number, extra = {}): CatalogObject => ({
  type: "ITEM_VARIATION",
  id,
  ...here,
  item_variation_data: {
    item_id: itemId,
    name,
    ordinal,
    pricing_type: "FIXED_PRICING",
    price_money: { amount: cents, currency: "USD" },
    sellable: true,
    ...extra,
  },
});

const modifier = (id: string, name: string, cents: number | null, ordinal: number, extra = {}): CatalogObject => ({
  type: "MODIFIER",
  id,
  ...here,
  modifier_data: {
    name,
    ordinal,
    ...(cents == null ? {} : { price_money: { amount: cents, currency: "USD" } }),
    ...extra,
  },
});

const hiddenDining = {
  modifier_list_id: DINING,
  min_selected_modifiers: 0,
  max_selected_modifiers: 1,
  enabled: true,
  hidden_from_customer: true,
  ordinal: 0,
};

const list = (id: string, info: object) => ({
  modifier_list_id: id,
  min_selected_modifiers: -1,
  max_selected_modifiers: -1,
  enabled: true,
  hidden_from_customer: false,
  ...info,
});

export const catalog = (): CatalogObject[] => [
  {
    type: "CATEGORY",
    id: LUNCH,
    category_data: {
      name: "Lunch",
      category_type: "MENU_CATEGORY",
      availability_period_ids: ["P-THU-L", "P-FRI-L", "P-SAT-L", "P-SUN-L"],
    },
  },
  {
    type: "CATEGORY",
    id: CAKES,
    category_data: {
      name: "Cakes",
      category_type: "MENU_CATEGORY",
      availability_period_ids: ["P-THU-C", "P-FRI-C", "P-SAT-C", "P-SUN-C"],
    },
  },
  {
    type: "CATEGORY",
    id: "BOWLS",
    category_data: { name: "Bowls", category_type: "MENU_CATEGORY", parent_category: { id: LUNCH, ordinal: 1 } },
  },
  {
    type: "CATEGORY",
    id: "OLD_LUNCH",
    category_data: { name: "Lunch", category_type: "MENU_CATEGORY" },
  },
  {
    type: "CATEGORY",
    id: "OLD_SIDES",
    category_data: { name: "Sides", category_type: "MENU_CATEGORY", parent_category: { id: "OLD_LUNCH", ordinal: 2 } },
  },
  {
    type: "CATEGORY",
    id: "MINI",
    category_data: { name: "Mini Cakes", category_type: "MENU_CATEGORY", parent_category: { id: CAKES, ordinal: 1 } },
  },
  {
    type: "CATEGORY",
    id: "OTHER_LUNCH",
    category_data: { name: "Lunch", category_type: "REGULAR_CATEGORY" },
  },
  ...["THU", "FRI", "SAT", "SUN"].map((day) => period(`P-${day}-L`, day, "11:15:00", "14:30:00")),
  ...["THU", "FRI", "SAT", "SUN"].map((day) => period(`P-${day}-C`, day, "08:00:00", "19:00:00")),
  {
    type: "ITEM",
    id: BOWL,
    ...here,
    item_data: {
      name: "Lunch Bowl",
      description_plaintext: "Choose your protein.",
      image_ids: ["IMG_BOWL"],
      categories: [
        { id: "OTHER_LUNCH", ordinal: 0 },
        { id: "BOWLS", ordinal: 1 },
      ],
      modifier_list_info: [
        hiddenDining,
        list(SIDES, { ordinal: 1 }),
        list(DIET, { ordinal: 2 }),
        list("DIETARY_RESTRICTIONS", { enabled: false, ordinal: 3 }),
      ],
      variations: [
        variation("STEELHEAD", BOWL, "Salt- Roasted Steelhead Trout", 2700, 0),
        variation("TOFU", BOWL, "Chile Crisp Soft Tofu", 2700, 1),
        variation("COD", BOWL, "Black Cod", 2700, 2, {
          location_overrides: [{ location_id: LOCATION, sold_out: true }],
        }),
      ],
    },
  },
  {
    type: "ITEM",
    id: ONIGIRI,
    ...here,
    item_data: {
      name: "Onigiri",
      description_plaintext: "Onigiri are Japanese rice balls.",
      categories: [{ id: "BOWLS", ordinal: 2 }],
      modifier_list_info: [hiddenDining],
      variations: [
        variation("TUNA", ONIGIRI, "Yuzu Kosho Tuna", 500, 0),
        variation("TROUT", ONIGIRI, "Chile Crisp Steelhead Trout", 600, 1),
      ],
    },
  },
  {
    type: "ITEM",
    id: BOX,
    ...here,
    item_data: {
      name: "Onigiri Box Set",
      description_plaintext: "Choose two onigiri.",
      categories: [{ id: "BOWLS", ordinal: 3 }],
      modifier_list_info: [
        hiddenDining,
        list(BOX_FLAVORS, { min_selected_modifiers: 2, max_selected_modifiers: 2, ordinal: 1 }),
        list(SIDES, { ordinal: 2 }),
        list(DIET, { ordinal: 3 }),
      ],
      variations: [variation("BOX_REGULAR", BOX, "Regular", 1700, 0)],
    },
  },
  ...(
    [
      [SIDE_PICKLES, "Side Pickles (4 oz)", 200, "PICKLES_REGULAR"],
      [SIDE_POTATO, "Side Potato Salad (4 oz)", 400, "POTATO_REGULAR"],
      [SIDE_GREENS, "Side Greens (4 oz)", 400, "GREENS_REGULAR"],
    ] as const
  ).map(
    ([id, name, cents, variationId], index): CatalogObject => ({
      type: "ITEM",
      id,
      ...here,
      item_data: {
        name,
        categories: [
          { id: "OTHER_LUNCH", ordinal: index },
          { id: "OLD_SIDES", ordinal: index },
        ],
        modifier_list_info: id === SIDE_POTATO ? [{ modifier_list_id: DINING, enabled: true, ordinal: 1 }] : [],
        variations: [variation(variationId, id, "Regular", cents, 0)],
      },
    }),
  ),
  {
    type: "ITEM",
    id: CAKE,
    present_at_all_locations: false,
    present_at_location_ids: [LOCATION, "L9X1REEKV2KHC"],
    item_data: {
      name: "Mini Cake",
      categories: [{ id: "MINI", ordinal: 0 }],
      variations: [
        variation("APPLE", CAKE, "Salted Vanilla Spiced Apple", 1400, 0),
        variation("PERSIMMON", CAKE, "Persimmon Chai Milk Tea", 1400, 1, {
          location_overrides: [{ location_id: LOCATION, track_inventory: true }],
        }),
      ],
    },
  },
  {
    type: "MODIFIER_LIST",
    id: DINING,
    modifier_list_data: {
      name: "Dining Options",
      selection_type: "SINGLE",
      modifiers: [modifier("FOR_HERE", "For Here", null, 1), modifier("TO_GO", "To Go", null, 2)],
    },
  },
  {
    type: "MODIFIER_LIST",
    id: SIDES,
    ...here,
    modifier_list_data: {
      name: "Lunch Sides",
      selection_type: "MULTIPLE",
      allow_quantities: true,
      modifier_type: "LIST",
      modifiers: [
        modifier("PICKLE", "Pickle", null, 1, { on_by_default: true }),
        modifier("POTATO", "Potato", null, 2, { on_by_default: true }),
        modifier("VEG", "Veg", null, 3, { on_by_default: true }),
      ],
    },
  },
  {
    type: "MODIFIER_LIST",
    id: DIET,
    ...here,
    modifier_list_data: {
      name: "Dietary Modifier",
      selection_type: "SINGLE",
      modifiers: [modifier("VEGAN", "Vegan Sides", null, 1), modifier("NO_SESAME", "No Sesame", null, 2)],
    },
  },
  {
    type: "MODIFIER_LIST",
    id: BOX_FLAVORS,
    ...here,
    modifier_list_data: {
      name: "Onigiri Flavors",
      selection_type: "MULTIPLE",
      allow_quantities: true,
      modifiers: [
        modifier("BOX_TUNA", "Yuzu Kosho Tuna (DF/GF, egg)", null, 0),
        modifier("BOX_PLUM", "Salted Plum (V/GF, sesame)", null, 1, {
          location_overrides: [{ location_id: LOCATION, sold_out: true }],
        }),
        modifier("BOX_TROUT", "Chili Crisp Steelhead (GF)", 100, 3),
        modifier("BOX_HIDDEN", "Staff Special", null, 4, { hidden_online: true }),
      ],
    },
  },
  { type: "IMAGE", id: "IMG_BOWL", image_data: { url: "https://example.com/bowl.jpeg" } },
];

export const settings: OptionSetting[] = [
  { itemId: BOWL, listId: SIDES, label: "Sides", min: null, max: 3, hidden: false },
  { itemId: BOX, listId: SIDES, label: "Sides", min: null, max: 3, hidden: false },
  { itemId: "", listId: DIET, label: "Vegan Sides or No Sesame", min: null, max: null, hidden: false },
  { itemId: "", listId: DINING, label: "", min: null, max: null, hidden: true },
];

export const extras: Extra[] = [SIDE_PICKLES, SIDE_POTATO, SIDE_GREENS].map((itemId) => ({ itemId, menuId: LUNCH }));

export const snapshot = (overrides: Partial<Snapshot> = {}): Snapshot => ({
  locationId: LOCATION,
  menuIds: [LUNCH, CAKES],
  objects: catalog(),
  counts: new Map(),
  settings,
  extras,
  ...overrides,
});
