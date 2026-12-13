import assert from "node:assert/strict";
import { test } from "node:test";
import { BOWL, BOX, BOX_FLAVORS, CAKE, CAKES, DIET, LUNCH, ONIGIRI, SIDE_PICKLES, SIDE_POTATO, SIDES, snapshot } from "./fixture.ts";
import { buildMenus, checkCart, type Item, orderLineItems, optionsSummary } from "./menu.ts";

const menus = buildMenus(snapshot());
const item = (id: string): Item => menus.flatMap((menu) => menu.groups.flatMap((group) => group.items)).find((entry) => entry.id === id)!;

const bowlLine = (sides: Record<string, number>, extra: Record<string, unknown> = {}) => ({
  item: BOWL,
  menu: LUNCH,
  variation: "STEELHEAD",
  quantity: 1,
  options: { [SIDES]: sides },
  ...extra,
});

test("reads the menus in order, with their groups, items and Square hours", () => {
  assert.deepEqual(
    menus.map((menu) => [menu.name, menu.groups.map((group) => [group.name, group.items.map((entry) => entry.name)])]),
    [
      [
        "Lunch",
        [
          ["Bowls", ["Lunch Bowl", "Onigiri", "Onigiri Box Set"]],
          ["", ["Side Pickles (4 oz)", "Side Potato Salad (4 oz)", "Side Greens (4 oz)"]],
        ],
      ],
      ["Cakes", [["Mini Cakes", ["Mini Cake"]]]],
    ],
  );
  assert.equal(menus[0].periods.length, 4);
  assert.deepEqual(menus[0].periods[0], { day: 4, start: 675, end: 870 });
  assert.deepEqual(menus[1].periods[0], { day: 4, start: 480, end: 1140 });
  assert.equal(item(BOWL).imageUrl, "https://example.com/bowl.jpeg");
});

test("skips hidden and disabled option lists, so For Here or To Go never shows", () => {
  assert.deepEqual(item(BOWL).optionGroups.map((group) => group.name), ["Sides", "Vegan Sides or No Sesame"]);
  assert.deepEqual(item(ONIGIRI).optionGroups, []);
});

test("takes the side limit from online_order.options and the defaults from Square", () => {
  const sides = item(BOWL).optionGroups[0];
  assert.equal(sides.min, 0);
  assert.equal(sides.max, 3);
  assert.equal(sides.quantities, true);
  assert.deepEqual(sides.options.map((option) => option.defaultQuantity), [1, 1, 1]);
  const diet = item(BOWL).optionGroups[1];
  assert.deepEqual([diet.min, diet.max, diet.quantities], [0, 1, false]);
});

test("puts items on a menu Square doesn't list them on, once each, after the menu's own", () => {
  assert.deepEqual([item(SIDE_POTATO).menuId, item(SIDE_POTATO).variations[0].priceCents], [LUNCH, 400]);
  assert.ok("lines" in checkCart(menus, [{ item: SIDE_PICKLES, menu: LUNCH, variation: "PICKLES_REGULAR", quantity: 5, options: {} }]));
  const lunchIds = (extras: { itemId: string; menuId: string }[]) =>
    buildMenus(snapshot({ extras }))[0].groups.flatMap((group) => group.items.map((entry) => entry.id));
  assert.equal(lunchIds([]).includes(SIDE_PICKLES), false);
  assert.equal(lunchIds([{ itemId: BOWL, menuId: LUNCH }]).filter((id) => id === BOWL).length, 1);
});

test("a hidden option row keeps a list off the page, so Dining Options on the potato salad never shows", () => {
  assert.deepEqual(item(SIDE_POTATO).optionGroups, []);
  const shown = buildMenus(snapshot({ settings: [] }));
  const potato = shown[0].groups.flatMap((group) => group.items).find((entry) => entry.id === SIDE_POTATO)!;
  assert.deepEqual(potato.optionGroups.map((group) => group.name), ["Dining Options"]);
});

test("marks sold out variations and options, and drops options hidden online", () => {
  const cod = item(BOWL).variations.find((variation) => variation.id === "COD")!;
  assert.equal(cod.soldOut, true);
  assert.equal(item(BOWL).soldOut, false);
  const flavors = item(BOX).optionGroups[0];
  assert.deepEqual(flavors.options.map((option) => [option.name, option.soldOut]), [
    ["Yuzu Kosho Tuna (DF/GF, egg)", false],
    ["Salted Plum (V/GF, sesame)", true],
    ["Chili Crisp Steelhead (GF)", false],
  ]);
  assert.deepEqual([flavors.min, flavors.max], [2, 2]);
});

test("tracked variations take their stock from Square's counts and sell out at zero", () => {
  const cakes = buildMenus(snapshot({ counts: new Map([["PERSIMMON", 2]]) }));
  const cake = cakes[1].groups[0].items[0];
  assert.deepEqual(cake.variations.map((variation) => [variation.name, variation.stock, variation.soldOut]), [
    ["Salted Vanilla Spiced Apple", null, false],
    ["Persimmon Chai Milk Tea", 2, false],
  ]);
  const none = buildMenus(snapshot({ counts: new Map() }))[1].groups[0].items[0];
  assert.equal(none.variations[1].soldOut, true);
  const unknown = buildMenus(snapshot({ counts: null }))[1].groups[0].items[0];
  assert.deepEqual([unknown.variations[1].stock, unknown.variations[1].soldOut], [null, false]);
});

test("a bowl takes any mix of up to three sides", () => {
  for (const sides of [{ PICKLE: 1, POTATO: 1, VEG: 1 }, { POTATO: 2, VEG: 1 }, { POTATO: 2 }, {}] as Record<string, number>[]) {
    const result = checkCart(menus, [bowlLine(sides)]);
    assert.ok("lines" in result, JSON.stringify(sides));
  }
  const four = checkCart(menus, [bowlLine({ POTATO: 2, PICKLE: 1, VEG: 1 })]);
  assert.deepEqual(four, { error: "Choose up to three for Sides on the Lunch Bowl." });
});

test("a box set needs exactly two flavors, and two of the same counts", () => {
  const box = (flavors: Record<string, number>) =>
    checkCart(menus, [{ item: BOX, menu: LUNCH, variation: "BOX_REGULAR", quantity: 1, options: { [BOX_FLAVORS]: flavors } }]);
  assert.ok("lines" in box({ BOX_TUNA: 2 }));
  assert.ok("lines" in box({ BOX_TUNA: 1, BOX_TROUT: 1 }));
  assert.deepEqual(box({ BOX_TUNA: 1 }), { error: "Choose two for Onigiri Flavors on the Onigiri Box Set." });
  assert.deepEqual(box({ BOX_TUNA: 3 }), { error: "Choose two for Onigiri Flavors on the Onigiri Box Set." });
  assert.deepEqual(box({ BOX_PLUM: 2 }), { error: "Sorry, Salted Plum (V/GF, sesame) just sold out." });
  const priced = box({ BOX_TROUT: 2 });
  assert.ok("lines" in priced);
  assert.equal(priced.lines[0].unitCents, 1900);
});

test("prices lines with their options and quantity", () => {
  const result = checkCart(menus, [
    { item: BOX, menu: LUNCH, variation: "BOX_REGULAR", quantity: 2, options: { [BOX_FLAVORS]: { BOX_TUNA: 1, BOX_TROUT: 1 }, [DIET]: { VEGAN: 1 } } },
    { item: CAKE, menu: CAKES, variation: "APPLE", quantity: 3, options: {} },
  ]);
  assert.ok("lines" in result);
  assert.deepEqual(result.lines.map((line) => [line.unitCents, line.totalCents]), [[1800, 3600], [1400, 4200]]);
  assert.equal(optionsSummary(result.lines[0]), "Yuzu Kosho Tuna (DF/GF, egg), Chili Crisp Steelhead (GF), Vegan Sides");
  assert.deepEqual(orderLineItems(result.lines), [
    {
      catalog_object_id: "BOX_REGULAR",
      quantity: "2",
      modifiers: [
        { catalog_object_id: "BOX_TUNA", quantity: "1" },
        { catalog_object_id: "BOX_TROUT", quantity: "1" },
        { catalog_object_id: "VEGAN", quantity: "1" },
      ],
    },
    { catalog_object_id: "APPLE", quantity: "3" },
  ]);
});

test("refuses what's sold out, gone, or over the stock", () => {
  assert.deepEqual(checkCart(menus, [bowlLine({}, { variation: "COD" })]), {
    error: "Sorry, the Lunch Bowl, Black Cod just sold out.",
  });
  assert.match((checkCart(menus, [bowlLine({}, { item: "GONE" })]) as { error: string }).error, /isn't on the menu/);
  assert.match((checkCart(menus, [bowlLine({ FOR_HERE: 1 })]) as { error: string }).error, /isn't on the menu/);
  assert.deepEqual(checkCart(menus, []), { error: "Your order is empty." });
  assert.deepEqual(checkCart(menus, [bowlLine({}, { quantity: 0 })]), { error: "Up to 20 of each, please." });
  assert.deepEqual(checkCart(menus, [bowlLine({ PICKLE: 1 }, { options: { [DIET]: { VEGAN: 1, NO_SESAME: 1 } } })]), {
    error: "Choose up to one for Vegan Sides or No Sesame on the Lunch Bowl.",
  });

  const stocked = buildMenus(snapshot({ counts: new Map([["PERSIMMON", 2]]) }));
  const cake = (quantity: number) => ({ item: CAKE, menu: CAKES, variation: "PERSIMMON", quantity, options: {} });
  assert.ok("lines" in checkCart(stocked, [cake(2)]));
  assert.deepEqual(checkCart(stocked, [cake(1), cake(2)]), {
    error: "We only have 2 Mini Cake, Persimmon Chai Milk Tea left.",
  });
});
