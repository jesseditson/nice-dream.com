# carriers/tickets

Sells tickets to events. Deployed with the site and reachable at
`/carriers/tickets`; each event's page (`pages/event.liquid`, at
`/event/<file name>`) is its form.

| | |
| --- | --- |
| `GET ?event=` | whether the event is on sale, and how many guests it can still take (a seated event: each seating's free tables) |
| `POST` | starts a checkout for an order and answers with its URL |

## Selling tickets to an event

Add `[[ticket]]` rows to the event (`objects/event/<name>.toml`; field notes in
`archival_objects.toml`). An event with a ticket gets a Tickets button on the
home page and a form on its own page; one without keeps its `rsvp_url` button.

- `ticket.price` is what the page shows. With `variant_id` set, checkout charges
  the price of that item variation in the connected account, so keep the two in
  step; blank charges a plain line at `price`.
- `max_per_ticket` — the most of each ticket one order can take (10 when blank).
- `max_guests` — how many guests the event takes online. Every ticket is one
  guest. Blank or 0 for no limit.
- `ticket.add_on` marks a ticket as an extra for the order, like a bottle of
  sake for the table. It's its own line at checkout but not a guest, so it
  doesn't count toward `max_guests` or a party's table, and an order needs a
  guest ticket with it.
- `tips = true` asks for a tip on the page: none, 18%, 20%, 25% of the order,
  or an amount the guest types. It's charged as an untaxed "Tip" line, shows in the
  order's summary and the payment's `tip` metadata, and can't be more than the
  tickets themselves.

Tickets are sold until the event starts.

## Seated events

An event with `[[seating]]` rows (`time = "17:30"`, on the day `starts` names)
books each order as one party at one table, like a dinner reservation
(`tables.ts`). The tickets in the order are the party, and the guest picks a
seating.

- Party sizes come from the dinner object: up to `dinner.max_party` per order,
  and the dinner's `large_party_notice` shows from `large_party_min` guests.
- `two_tops`, `four_tops` and `communal_tables` are the tables at each seating,
  named T1…, F1… and C1…. Parties of 1–2 take a 2-top, 3–4 a 4-top, and 5 up
  to `max_party` a communal table. 2-tops never combine, and a party never
  moves up to a bigger kind of table, so a seating is full for a party size
  once its kind of table is gone.
- A checkout holds its table the way it holds spots (paid, or started in the
  last 20 minutes). The seating and table ride on the order's first line and in
  the payment's metadata, and sit in `ticket_seats` by checkout id.
- Each seating closes at its time; the event is on sale until the last one.
  `max_guests` is ignored.

Two guests who start checkout for the last table of a kind in the same instant
can both get it, the same way two can both take the last spots under
`max_guests`.

## Checkout

Checkout goes through archival payments (`site.payments`), in the payment
account connected in the site's settings, so the site needs the Pro plan and a
connected account. The guest's email fills in the checkout page; the event,
their name and phone ride on the order's first line and in the payment's
metadata. The provider sends them back to the event's page with `?paid=`.

## Who is coming

Each checkout is a row in `ticket_checkouts` in the site's database, with the
guest's name, email, phone, what they ordered and its status. Archival tells
the carrier when a checkout is paid (the `paid` export). A checkout still open
after 20 minutes stops holding its spots, and is asked about again at most
every 5 minutes in case that notification never arrived.

The site's database only exists once deployed, so capacity isn't counted in
previews.

## Working on it

```sh
npm install
npm run types        # regenerate archival-objects.d.ts after schema edits
npm run typecheck
npm test
```
