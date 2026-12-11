# carriers/tickets

Sells tickets to events. Deployed with the site and reachable at
`/carriers/tickets`; each event's page (`pages/event.liquid`, at
`/event/<file name>`) is its form.

| | |
| --- | --- |
| `GET ?event=` | whether the event is on sale, and how many guests it can still take |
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

Tickets are sold until the event starts.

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
