# carriers/bazaar

Sells the Holiday Bazaar's goods and workshops. Deployed with the site and
reachable at `/carriers/bazaar`; the bazaar's page (`pages/holiday-bazaar.liquid`,
at `/holiday-bazaar`) is its form.

| | |
| --- | --- |
| `GET` | whether orders are open, and what's left of each item with spots |
| `POST` | starts a checkout for an order and answers with its URL |

## What's for sale

Everything in the `holiday_bazaar` object's `all_day` and `happening` lists that
has a name and a price (field notes in `archival_objects.toml`). Each one gets a
counter on the page; adding anything brings up the checkout toast.

- `price` is what the page shows. With `variant_id` set, checkout charges the
  price of that item variation in the connected account, so keep the two in
  step; blank charges a plain line at `price`.
- `spots` — how many are sold online. Blank for no limit.
- `taxed` — shows "+ tax" by the price. The tax itself is set on the item in the
  payment account, which adds it at checkout.
- `max_per_item` — the most of each thing one order can take (10 when blank).
- `orders_close` — when online orders stop. Blank stops them when the bazaar
  opens (`starts`).

The page names each item by its list and position (`happening.2`) and sends its
name along; an order whose names no longer match is refused, so reordering the
lists while someone has the page open can't charge them for the wrong thing.

## Checkout

Checkout goes through archival payments (`site.payments`), in the payment
account connected in the site's settings, so the site needs the Pro plan and a
connected account. The buyer's email fills in the checkout page; their name and
phone ride on the order's first line and in the payment's metadata. The
provider sends them back to `/holiday-bazaar?paid=`, where the toast thanks them.

## Who ordered what

Each checkout is a row in `bazaar_checkouts` in the site's database, with the
buyer's name, email, phone, what they ordered and its status. Archival tells the
carrier when a checkout is paid (the `paid` export). A checkout still open after
20 minutes stops holding its spots, and is asked about again at most every 5
minutes in case that notification never arrived. Spots are counted by item
name, so renaming an item starts its count over.

The site's database only exists once deployed, so spots aren't counted in
previews.

## Working on it

```sh
npm install
npm run types        # regenerate archival-objects.d.ts after schema edits
npm run typecheck
npm test
```
