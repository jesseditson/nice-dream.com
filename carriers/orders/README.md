# carriers/orders

Backs the online ordering page at `/order`: lunch and mini cakes for pickup at
the kitchen. Deployed with the site and reachable at `/carriers/orders`.

| | |
| --- | --- |
| `GET` | the menus, pickup days and times, upcoming closures, tip choices, and the ids the payment form needs |
| `POST {action: "quote", items}` | prices a cart through Square, tax included |
| `POST {action: "pay", items, date, time, name, email, tip_cents, expected_total_cents, source_id, key}` | creates the order in Square and charges it |

## What comes from Square

Square is the source of truth for everything a customer can buy. Nothing on the
menu is hard-coded:

- **Menus** are Square menus (`MENU_CATEGORY`), listed by id under
  `[[menus]]`. Their child categories are the groups on the page, in Square's
  order, and the items in each group are the items on the page. An `[[items]]`
  row with a `menu` adds an item Square doesn't list on that menu.
- **Prices** are each variation's price at the location.
- **Options** are each item's modifier lists. A list that is hidden from
  customers, or that an `[[options]]` row marks `hidden`, is skipped, and so is
  a modifier hidden online.
- **Sold out** is the location's sold-out switch on a variation or modifier,
  or an item marked unavailable on the online store.
- **Stock** is Square's inventory count, for variations with inventory
  tracking on. A count of 0 is sold out, and a cart can't take more than is
  left.
- **Pickup hours** are each menu's availability periods. A menu without any is
  not offered for pickup.

Menus are re-read at most every 30 seconds for the page, and fresh for every
quote and payment.

## What comes from the site

The `online_order` object (`objects/online_order.toml`; field notes in
`archival_objects.toml`) holds what Square has no place for:

- `paused` — turns online ordering off. The page shows `closed_message`.
- `[[menus]]` `name` and `[[items]]` — what the page calls a menu or item, and
  the line under an item on the menu, instead of Square's. An item row names
  the item by Square ID or by its exact Square name. Orders, receipts and
  kitchen tickets keep Square's names, and an opened item still shows its full
  Square description. A row's `menu` (a menu's name in Square or on the page)
  also puts the item on that menu, after its own items; the row then has to
  name the item by Square ID. The à la carte sides (Side Pickles, Side Potato
  Salad, Side Greens) reach Lunch this way, since Square only has them on an
  older Lunch menu. Rows with the same `card` share one menu card ("Add Lunch
  Sides") that opens to a −/+ count for each item; each item still goes on the
  order as its own line. An item with options or several prices keeps its own
  card.
- `[[closures]]` — a whole day (blank `from`/`until`) or part of one, for one
  menu or all of them.
- `[[options]]` — limits Square can't express, like at most three sides on a
  bowl, and a customer-facing name for a list (the "Dietary Modifier" list
  shows as "Vegan Sides or No Sesame"). A blank `square_item_id` applies the
  row to every item with that list. `hidden` keeps a list off the page: Dining
  Options is attached to Side Potato Salad without Square's hidden flag.
- `slot_minutes`, `prep_minutes`, `order_ahead_days`, `tip_percents`.
- `kitchen_ticket_minutes` — sent as the pickup's prep time. Square holds a
  scheduled order until pickup minus this, then prints its tickets and shows it
  on the KDS. Without a prep time Square would release it as soon as it's paid.
- `pickup_instructions`, `store_policies`, `email_subject`, `email_from`.

These change when the site is published, not live.

## Paying

The page uses Square's Web Payments SDK: card, Apple Pay and Google Pay. The
order is created first, with a `SCHEDULED` `PICKUP` fulfillment carrying the
customer's name and email, and is then paid for with the tip as `tip_money`.
If the card is declined, or Square's total doesn't match what the customer
saw, the order is canceled and nothing is charged.

If Square fails in a way that leaves the payment unknown (a timeout or a 5xx),
the order is left alone and the customer is told to text the shop before trying
again.

After payment the customer sees a confirmation with their order number (also
the order's `reference_id` in Square), and gets an email from the site on top
of Square's receipt.

## Setup

- The access token (`dinner.square_access_token`) needs `ITEMS_READ`,
  `INVENTORY_READ`, `ORDERS_WRITE` and `PAYMENTS_WRITE`.
- The payment form's application id is looked up from the token. Set
  `square_application_id` to skip the lookup.
- Apple Pay needs the domain registered in the Square developer dashboard,
  which means serving Square's file at
  `/.well-known/apple-developer-merchantid-domain-association`. Until then the
  Apple Pay button doesn't appear.
- Mini cake stock only limits orders once inventory tracking is on for those
  variations in Square.
- Which KDS screen or printer gets an item is Square's kitchen routing
  (Dashboard → Settings → Device management → Kitchen settings → Kitchen
  routing), by category. The order can't choose.
- Kitchen printers only print online orders when their printer profile has
  online orders turned on.

## Tests

```sh
npm install
npm test
npm run typecheck
```

`fake-square.ts` answers the Square endpoints the carrier uses, from the
catalog in `fixture.ts`.
