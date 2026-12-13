(() => {
  type Option = { id: string; name: string; price_cents: number; sold_out: boolean; default_quantity: number };
  type OptionGroup = { id: string; name: string; min: number; max: number | null; quantities: boolean; options: Option[] };
  type Variation = { id: string; name: string; price_cents: number; sold_out: boolean; stock: number | null };
  type Item = {
    id: string;
    menu: string;
    name: string;
    label: string;
    subtitle: string;
    card: string;
    description: string;
    image: string;
    sold_out: boolean;
    variations: Variation[];
    option_groups: OptionGroup[];
  };
  type Group = { id: string; name: string; items: Item[] };
  type Menu = { id: string; name: string; hours: string; groups: Group[] };
  type Slot = { time: string; label: string; menus: string[] };
  type PickupDay = { date: string; label: string; slots: Slot[] };
  type Closure = { date: string; label: string; whole_day: boolean; note: string };
  type MenuReply = {
    ok: boolean;
    error?: string;
    open: boolean;
    message: string;
    menus: Menu[];
    pickup: PickupDay[];
    closures: Closure[];
    tips: number[];
    payments: { application_id: string; location_id: string } | null;
  };
  type Choices = Record<string, Record<string, number>>;
  type CartLine = { item: string; menu: string; variation: string; quantity: number; options: Choices };
  type LineSummary = { name: string; options: string; quantity: number; total_cents: number };
  type Quote = { subtotal_cents: number; tax_cents: number; total_cents: number };
  type Refusal = {
    ok: false;
    error: string;
    menu_changed?: boolean;
    pickup_changed?: boolean;
    closed?: boolean;
  };
  type QuoteReply = ({ ok: true } & Quote & { lines: LineSummary[] }) | Refusal;
  type Confirmation = Quote & {
    number: string;
    name: string;
    email: string;
    pickup: string;
    lines: LineSummary[];
    tip_cents: number;
    receipt_url: string;
  };
  type PayReply = { ok: true; confirmation: Confirmation } | Refusal;

  type TokenResult = { status: string; token?: string; errors?: { message?: string }[] };
  type PaymentMethod = {
    attach?: (selector: string, options?: Record<string, unknown>) => Promise<void>;
    tokenize: (details?: Record<string, unknown>) => Promise<TokenResult>;
  };
  type PaymentRequest = { update: (options: Record<string, unknown>) => void };
  type Payments = {
    card: (options?: Record<string, unknown>) => Promise<Required<PaymentMethod>>;
    applePay: (request: PaymentRequest) => Promise<PaymentMethod>;
    googlePay: (request: PaymentRequest) => Promise<PaymentMethod>;
    paymentRequest: (options: Record<string, unknown>) => PaymentRequest;
  };
  type SquareSdk = { payments: (applicationId: string, locationId: string) => Payments };

  const CART_KEY = "nd-order-cart-v1";
  const CONFIRMATION_KEY = "nd-order-confirmation-";
  const MAX_QUANTITY = 20;
  const MENU_STALE_MS = 2 * 60_000;
  const CONTACT = "text us at (760) 239-7919";

  const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className = "", text = ""): HTMLElementTagNameMap[K] => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (text) element.textContent = text;
    return element;
  };

  const root = byId("od");
  const endpoint = root.dataset.endpoint ?? "/carriers/orders";
  const sdkUrl = root.dataset.sdk ?? "https://web.squarecdn.com/v1/square.js";

  const views = {
    menu: byId("od-menu-view"),
    checkout: byId("od-checkout-view"),
    confirmation: byId("od-confirmation-view"),
  };
  const bar = byId("od-bar");
  // main is its own stacking context, so the bar has to live outside it to float over the footer.
  document.body.append(bar);
  const dialog = byId<HTMLDialogElement>("od-dialog");
  const dateSelect = byId<HTMLSelectElement>("od-date");
  const timeSelect = byId<HTMLSelectElement>("od-time");
  const nameInput = byId<HTMLInputElement>("od-name");
  const emailInput = byId<HTMLInputElement>("od-email");
  const customTip = byId("od-custom-tip");
  const customTipInput = byId<HTMLInputElement>("od-custom-tip-amount");
  const payButton = byId<HTMLButtonElement>("od-pay-button");
  const refusal = byId("od-refusal");

  let data: MenuReply | null = null;
  let loadedAt = 0;
  let cart: CartLine[] = [];
  let quote: Quote | null = null;
  let quoteFor = "";
  let quoteTimer = 0;
  let quoting = false;
  let busy = false;
  let tipChoice = "";

  const money = (cents: number, always = false): string =>
    !always && cents % 100 === 0 ? `$${cents / 100}` : `$${(cents / 100).toFixed(2)}`;

  const setRefusal = (message: string) => {
    refusal.textContent = message;
    refusal.classList.toggle("visible", message !== "");
  };

  // ---- cart -------------------------------------------------------------------

  const readCart = (): CartLine[] => {
    try {
      const stored = JSON.parse(localStorage.getItem(CART_KEY) ?? "[]");
      return Array.isArray(stored) ? (stored as CartLine[]) : [];
    } catch {
      return [];
    }
  };

  const saveCart = () => {
    try {
      localStorage.setItem(CART_KEY, JSON.stringify(cart));
    } catch {
      // private browsing; the cart just won't survive a reload
    }
  };

  const allItems = (): Item[] => (data?.menus ?? []).flatMap((menu) => menu.groups.flatMap((group) => group.items));

  const findItem = (itemId: string, menuId: string): Item | undefined =>
    allItems().find((item) => item.id === itemId && item.menu === menuId);

  const lineKey = (line: CartLine): string => JSON.stringify([line.item, line.menu, line.variation, line.options]);

  const groupTotal = (choices: Record<string, number> | undefined): number =>
    Object.values(choices ?? {}).reduce((sum, count) => sum + count, 0);

  const lineProblem = (line: CartLine): string | null => {
    const item = findItem(line.item, line.menu);
    const variation = item?.variations.find((entry) => entry.id === line.variation);
    if (!item || !variation) return "isn't on the menu right now";
    if (variation.sold_out) return "sold out";
    for (const listId of Object.keys(line.options)) {
      if (!item.option_groups.some((group) => group.id === listId)) return "changed";
    }
    for (const group of item.option_groups) {
      const picked = line.options[group.id] ?? {};
      for (const [optionId, count] of Object.entries(picked)) {
        const option = group.options.find((entry) => entry.id === optionId);
        if (!option) return "changed";
        if (count > 0 && option.sold_out) return `${option.name} sold out`;
      }
      const total = groupTotal(picked);
      if (total < group.min || (group.max != null && total > group.max)) return "changed";
    }
    return null;
  };

  const unitCents = (line: CartLine): number => {
    const item = findItem(line.item, line.menu);
    const variation = item?.variations.find((entry) => entry.id === line.variation);
    if (!item || !variation) return 0;
    let cents = variation.price_cents;
    for (const group of item.option_groups) {
      for (const option of group.options) cents += option.price_cents * (line.options[group.id]?.[option.id] ?? 0);
    }
    return cents;
  };

  const lineName = (line: CartLine): string => {
    const item = findItem(line.item, line.menu);
    const variation = item?.variations.find((entry) => entry.id === line.variation);
    if (!item) return "";
    return item.variations.length > 1 && variation ? `${item.name}, ${variation.name}` : item.name;
  };

  const optionsText = (line: CartLine): string => {
    const item = findItem(line.item, line.menu);
    if (!item) return "";
    return item.option_groups
      .flatMap((group) =>
        group.options.flatMap((option) => {
          const count = line.options[group.id]?.[option.id] ?? 0;
          return count ? [count > 1 ? `${option.name} ×${count}` : option.name] : [];
        }),
      )
      .join(", ");
  };

  const cartSubtotal = (): number => cart.reduce((sum, line) => sum + unitCents(line) * line.quantity, 0);
  const cartCount = (): number => cart.reduce((sum, line) => sum + line.quantity, 0);
  const cartMenus = (): string[] => [...new Set(cart.map((line) => line.menu))];
  const inCart = (variationId: string, except?: CartLine): number =>
    cart.filter((line) => line.variation === variationId && line !== except).reduce((sum, line) => sum + line.quantity, 0);

  /** Drops what's no longer on the menu, and says what went. */
  const pruneCart = (): string => {
    const dropped: string[] = [];
    cart = cart.filter((line) => {
      const problem = lineProblem(line);
      if (problem) dropped.push(`${lineName(line) || "An item"} (${problem})`);
      return !problem;
    });
    saveCart();
    return dropped.length ? `We took ${dropped.join(", ")} out of your order.` : "";
  };

  const cartPayload = () =>
    cart.map((line) => ({
      item: line.item,
      menu: line.menu,
      variation: line.variation,
      quantity: line.quantity,
      options: line.options,
    }));

  // ---- talking to the carrier -------------------------------------------------

  const post = async <T>(body: unknown): Promise<T> => {
    const response = await fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", accept: "application/json" },
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new Error(await response.text());
    return (await response.json()) as T;
  };

  const loadMenu = async (): Promise<void> => {
    const response = await fetch(endpoint, { headers: { accept: "application/json" } });
    if (!response.ok) throw new Error(await response.text());
    const reply = (await response.json()) as MenuReply;
    if (!reply.ok) throw new Error(reply.error);
    data = reply;
    loadedAt = Date.now();
  };

  // ---- the menu ---------------------------------------------------------------

  const priceLabel = (item: Item): string => {
    const prices = item.variations.map((variation) => variation.price_cents);
    const low = Math.min(...prices);
    if (low === 0) {
      const optionPrices = item.option_groups.flatMap((group) =>
        group.options.map((option) => option.price_cents).filter((cents) => cents > 0),
      );
      if (optionPrices.length) return `From ${money(Math.min(...optionPrices))}`;
    }
    return low !== Math.max(...prices) ? `From ${money(low)}` : money(low);
  };

  const renderClosed = () => {
    const closed = byId("od-closed");
    closed.textContent = data && !data.open ? data.message : "";
    closed.classList.toggle("visible", Boolean(data && !data.open));

    const list = byId("od-closures");
    list.textContent = "";
    for (const closure of data?.closures ?? []) {
      const entry = make("li", "od-closure");
      entry.append(make("strong", "", closure.label));
      entry.append(
        ` — ${closure.whole_day ? "closed for online orders" : "some pickup times are closed"}${closure.note ? ` (${closure.note})` : ""}`,
      );
      list.append(entry);
    }
  };

  /** Items sharing a `card` on one menu card, each with its own count, when each has one price and no options. */
  type Pack = { name: string; items: Item[] };

  const packable = (item: Item): boolean =>
    Boolean(item.card) && item.variations.length === 1 && !item.option_groups.length;

  const packPrice = (pack: Pack): string => {
    const prices = pack.items.map((item) => item.variations[0].price_cents);
    const low = Math.min(...prices);
    return low === Math.max(...prices) ? money(low) : `From ${money(low)}`;
  };

  const menuCard = (
    name: string,
    subtitle: string,
    price: string,
    soldOut: boolean,
    imageUrl: string,
    open: () => void,
  ): HTMLButtonElement => {
    const button = make("button", `od-item${soldOut ? " od-item--sold-out" : ""}`);
    button.type = "button";
    const text = make("span", "od-item__text");
    text.append(make("span", "od-item__name", name));
    if (subtitle) text.append(make("span", "od-item__description", subtitle));
    const meta = make("span", "od-item__meta");
    meta.append(make("span", "od-item__price", price));
    if (soldOut) meta.append(make("span", "od-tag", "Sold out"));
    text.append(meta);
    button.append(text);
    if (imageUrl) {
      const image = make("img", "od-item__image");
      image.src = imageUrl;
      image.alt = "";
      image.loading = "lazy";
      image.addEventListener("error", () => image.remove());
      button.append(image);
    }
    button.addEventListener("click", open);
    return button;
  };

  const renderMenus = () => {
    const container = byId("od-menus");
    container.textContent = "";
    const menus = (data?.menus ?? []).filter((menu) => menu.groups.length);
    if (!menus.length) {
      container.append(make("p", "od-status", "Online ordering not available."));
      return;
    }
    for (const menu of menus) {
      const section = make("section", "od-menu");
      section.id = `menu-${menu.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`;
      const heading = make("header", "od-menu__header");
      heading.append(make("h2", "od-menu__title", menu.name));
      if (menu.hours) heading.append(make("p", "od-menu__hours", `Pickup ${menu.hours}`));
      section.append(heading);
      const entries: (Item | Pack)[] = [];
      const packs = new Map<string, Pack>();
      for (const item of menu.groups.flatMap((group) => group.items)) {
        const known = packable(item) ? packs.get(item.card) : undefined;
        if (known) {
          known.items.push(item);
        } else if (packable(item)) {
          const pack: Pack = { name: item.card, items: [item] };
          packs.set(item.card, pack);
          entries.push(pack);
        } else {
          entries.push(item);
        }
      }
      for (const entry of entries) {
        section.append(
          "items" in entry
            ? menuCard(entry.name, "", packPrice(entry), entry.items.every((item) => item.sold_out), "", () => openPack(entry))
            : menuCard(entry.label, entry.subtitle || entry.description, priceLabel(entry), entry.sold_out, entry.image, () =>
                openItem(entry),
              ),
        );
      }
      container.append(section);
    }
  };

  const renderBar = () => {
    const count = cartCount();
    bar.hidden = count === 0 || views.menu.hidden;
    document.body.classList.toggle("od-has-bar", !bar.hidden);
    byId("od-bar-count").textContent = String(count);
    byId("od-bar-total").textContent = money(cartSubtotal(), true);
  };

  // ---- the item dialog --------------------------------------------------------

  type Draft = { item: Item; variation: string; options: Choices };
  let draft: Draft | null = null;
  let packDraft: (Pack & { counts: Record<string, number> }) | null = null;

  const ruleText = (group: OptionGroup): string => {
    if (group.max != null && group.min === group.max) return `Choose ${group.min}`;
    if (group.max != null && group.min > 0) return `Choose ${group.min} to ${group.max}`;
    if (group.min > 0) return `Choose at least ${group.min}`;
    if (group.max === 1) return "Optional";
    if (group.max != null) return `Up to ${group.max}`;
    return "Optional";
  };

  const choiceRow = (name: string, price: string, soldOut: boolean): HTMLElement => {
    const text = make("span", "od-choice__text");
    text.append(make("span", "od-choice__name", name));
    if (soldOut) text.append(make("span", "od-tag", "Sold out"));
    else if (price) text.append(make("span", "od-choice__price", price));
    return text;
  };

  const extra = (cents: number): string => (cents ? `+${money(cents)}` : "");

  const countRow = (name: string, price: string, soldOut: boolean, start: number, set: (value: number) => number) => {
    const row = make("div", `od-choice od-choice--count${soldOut ? " od-choice--off" : ""}`);
    row.append(choiceRow(name, price, soldOut));
    const stepper = make("div", "nd-stepper");
    const minus = make("button", "nd-step", "−");
    minus.type = "button";
    minus.setAttribute("aria-label", `One fewer ${name}`);
    const count = make("output", "od-choice__count", String(start));
    const plus = make("button", "nd-step", "+");
    plus.type = "button";
    plus.dataset.step = "1";
    plus.dataset.soldOut = String(soldOut);
    plus.setAttribute("aria-label", `One more ${name}`);
    minus.addEventListener("click", () => (count.textContent = String(set(Number(count.textContent) - 1))));
    plus.addEventListener("click", () => (count.textContent = String(set(Number(count.textContent) + 1))));
    stepper.append(minus, count, plus);
    row.append(stepper);
    return { row, plus };
  };

  const draftUnit = (): number => {
    if (!draft) return 0;
    const variation = draft.item.variations.find((entry) => entry.id === draft!.variation);
    let cents = variation?.price_cents ?? 0;
    for (const group of draft.item.option_groups) {
      for (const option of group.options) cents += option.price_cents * (draft.options[group.id]?.[option.id] ?? 0);
    }
    return cents;
  };

  const draftLimit = (): number => {
    const variation = draft?.item.variations.find((entry) => entry.id === draft!.variation);
    return variation ? variationLimit(variation) : MAX_QUANTITY;
  };

  const variationLimit = (variation: Variation): number =>
    variation.stock == null ? MAX_QUANTITY : Math.max(0, Math.min(MAX_QUANTITY, variation.stock - inCart(variation.id)));

  const packTotal = (): number =>
    (packDraft?.items ?? []).reduce((sum, item) => sum + item.variations[0].price_cents * (packDraft!.counts[item.id] ?? 0), 0);

  const updatePack = () => {
    if (!packDraft) return;
    for (const item of packDraft.items) {
      const plus = dialog.querySelector<HTMLButtonElement>(`[data-pack-item="${item.id}"]`);
      if (plus) plus.disabled = item.sold_out || (packDraft.counts[item.id] ?? 0) >= variationLimit(item.variations[0]);
    }
    const add = byId<HTMLButtonElement>("od-dialog-add");
    const closed = !data?.open;
    const soldOut = packDraft.items.every((item) => item.sold_out);
    add.disabled = closed || soldOut;
    const total = packTotal();
    add.textContent = closed
      ? "Online ordering is closed"
      : soldOut
        ? "Sold out"
        : total
          ? `Add to order · ${money(total, true)}`
          : "Add to order";
    if (byId("od-dialog-error").classList.contains("visible")) showProblem(draftProblem());
  };

  const updateDialog = () => {
    if (packDraft) return updatePack();
    if (!draft) return;
    const limit = draftLimit();

    for (const group of draft.item.option_groups) {
      const total = groupTotal(draft.options[group.id]);
      const full = group.max != null && total >= group.max;
      dialog.querySelectorAll<HTMLButtonElement>(`[data-group="${group.id}"][data-step="1"]`).forEach((button) => {
        button.disabled = full || button.dataset.soldOut === "true";
      });
      const count = dialog.querySelector<HTMLElement>(`[data-count-for="${group.id}"]`);
      if (count && group.max != null) count.textContent = `${total} of ${group.max}`;
    }

    const add = byId<HTMLButtonElement>("od-dialog-add");
    const closed = !data?.open;
    const soldOut = draft.item.sold_out || limit === 0;
    add.disabled = closed || soldOut;
    add.textContent = closed
      ? "Online ordering is closed"
      : soldOut
        ? "Sold out"
        : draft.variation
          ? `Add to order · ${money(draftUnit(), true)}`
          : "Add to order";
    if (byId("od-dialog-error").classList.contains("visible")) showProblem(draftProblem());
  };

  const renderChoices = () => {
    if (!draft) return;
    const { item } = draft;
    const container = byId("od-dialog-choices");
    container.textContent = "";

    if (item.variations.length > 1) {
      const field = make("fieldset", "nd-field od-choices");
      const legend = make("legend", "nd-label", "Choose one");
      field.append(legend);
      const prices = new Set(item.variations.map((variation) => variation.price_cents));
      for (const variation of item.variations) {
        const label = make("label", `od-choice${variation.sold_out ? " od-choice--off" : ""}`);
        const input = make("input");
        input.type = "radio";
        input.name = "od-variation";
        input.value = variation.id;
        input.disabled = variation.sold_out;
        input.checked = draft.variation === variation.id;
        input.addEventListener("change", () => {
          draft!.variation = variation.id;
          updateDialog();
        });
        const text = make("span", "od-choice__text");
        text.append(make("span", "od-choice__name", variation.name));
        if (variation.sold_out) text.append(make("span", "od-tag", "Sold out"));
        else if (prices.size > 1 || item.variations.length > 1) text.append(make("span", "od-choice__price", money(variation.price_cents)));
        label.append(input, text);
        field.append(label);
      }
      container.append(field);
    }

    for (const group of item.option_groups) {
      const field = make("fieldset", "nd-field od-choices");
      const legend = make("legend", "nd-label");
      legend.append(group.name, make("span", "nd-optional", ruleText(group)));
      field.append(legend);
      const picked = (draft.options[group.id] ??= {});

      if (group.quantities) {
        for (const option of group.options) {
          const { row, plus } = countRow(option.name, extra(option.price_cents), option.sold_out, picked[option.id] ?? 0, (value) => {
            picked[option.id] = Math.max(0, value);
            if (!picked[option.id]) delete picked[option.id];
            updateDialog();
            return picked[option.id] ?? 0;
          });
          plus.dataset.group = group.id;
          field.append(row);
        }
        if (group.max != null) field.append(make("p", "nd-field-note od-choices__count"));
        field.querySelector(".od-choices__count")?.setAttribute("data-count-for", group.id);
      } else {
        const single = group.max === 1;
        for (const option of group.options) {
          const label = make("label", `od-choice${option.sold_out ? " od-choice--off" : ""}`);
          const input = make("input");
          input.type = single ? "radio" : "checkbox";
          input.name = `od-group-${group.id}`;
          input.value = option.id;
          input.disabled = option.sold_out;
          input.checked = (picked[option.id] ?? 0) > 0;
          // A radio here can be clicked again to clear it, since the choice is optional.
          input.addEventListener("click", () => {
            const was = (picked[option.id] ?? 0) > 0;
            if (single) {
              for (const key of Object.keys(picked)) delete picked[key];
              if (!was || group.min > 0) picked[option.id] = 1;
              input.checked = Boolean(picked[option.id]);
            } else if (was) {
              delete picked[option.id];
            } else if (group.max == null || groupTotal(picked) < group.max) {
              picked[option.id] = 1;
            } else {
              input.checked = false;
            }
            updateDialog();
          });
          label.append(input, choiceRow(option.name, extra(option.price_cents), option.sold_out));
          field.append(label);
        }
      }
      container.append(field);
    }
  };

  const showDialog = (title: string, description: string, imageUrl: string) => {
    byId("od-dialog-title").textContent = title;
    const body = byId("od-dialog-description");
    body.textContent = "";
    for (const paragraph of description.split(/\n+/).filter((line) => line.trim())) {
      body.append(make("p", "", paragraph.trim()));
    }
    const image = byId<HTMLImageElement>("od-dialog-image");
    image.hidden = !imageUrl;
    if (imageUrl) {
      image.onerror = () => (image.hidden = true);
      image.src = imageUrl;
    }
    showProblem(null);
    updateDialog();
    dialog.showModal();
    byId("od-item-form").scrollTop = 0;
  };

  const openPack = (pack: Pack) => {
    draft = null;
    packDraft = { ...pack, counts: {} };
    const container = byId("od-dialog-choices");
    container.textContent = "";
    const field = make("div", "nd-field od-choices");
    for (const item of pack.items) {
      const { row, plus } = countRow(item.label, money(item.variations[0].price_cents), item.sold_out, 0, (value) => {
        const counts = packDraft!.counts;
        counts[item.id] = Math.max(0, Math.min(value, variationLimit(item.variations[0])));
        if (!counts[item.id]) delete counts[item.id];
        updateDialog();
        return counts[item.id] ?? 0;
      });
      plus.dataset.packItem = item.id;
      field.append(row);
    }
    container.append(field);
    showDialog(pack.name, "", "");
  };

  const openItem = (item: Item) => {
    packDraft = null;
    const defaults: Choices = {};
    for (const group of item.option_groups) {
      for (const option of group.options) {
        if (option.default_quantity > 0) (defaults[group.id] ??= {})[option.id] = option.default_quantity;
      }
    }
    const available = item.variations.filter((variation) => !variation.sold_out);
    draft = {
      item,
      variation: item.variations.length === 1 || available.length === 1 ? (available[0]?.id ?? "") : "",
      options: defaults,
    };

    renderChoices();
    showDialog(item.label, item.description, item.image);
  };

  const draftProblem = (): string | null => {
    if (packDraft) return Object.keys(packDraft.counts).length ? null : "Pick something first.";
    if (!draft) return "Pick something first.";
    if (!draft.variation) return "Choose one first.";
    for (const group of draft.item.option_groups) {
      const total = groupTotal(draft.options[group.id]);
      if (total < group.min || (group.max != null && total > group.max)) {
        return `${ruleText(group)} for ${group.name}.`;
      }
    }
    return null;
  };

  const showProblem = (problem: string | null) => {
    const error = byId("od-dialog-error");
    error.textContent = problem ?? "";
    error.classList.toggle("visible", problem != null);
  };

  const addLine = (line: CartLine) => {
    const same = cart.find((entry) => lineKey(entry) === lineKey(line));
    if (same) same.quantity = Math.min(MAX_QUANTITY, same.quantity + line.quantity);
    else cart.push(line);
  };

  const addDraft = () => {
    const problem = draftProblem();
    showProblem(problem);
    if (problem) return;
    if (packDraft) {
      for (const item of packDraft.items) {
        const quantity = packDraft.counts[item.id] ?? 0;
        if (quantity) addLine({ item: item.id, menu: item.menu, variation: item.variations[0].id, quantity, options: {} });
      }
    }
    if (draft) {
      const options: Choices = {};
      for (const [listId, picked] of Object.entries(draft.options)) {
        const kept = Object.fromEntries(Object.entries(picked).filter(([, count]) => count > 0));
        if (Object.keys(kept).length) options[listId] = kept;
      }
      addLine({ item: draft.item.id, menu: draft.item.menu, variation: draft.variation, quantity: 1, options });
    }
    saveCart();
    dialog.close();
    draft = null;
    packDraft = null;
    renderBar();
  };

  // ---- checkout ---------------------------------------------------------------

  const daysForCart = (): PickupDay[] => {
    const menus = cartMenus();
    return (data?.pickup ?? []).flatMap((day) => {
      const slots = day.slots.filter((slot) => menus.every((menu) => slot.menus.includes(menu)));
      return slots.length ? [{ ...day, slots }] : [];
    });
  };

  const selectedTime = (): string => timeSelect.value;

  const renderTimes = () => {
    const previous = selectedTime();
    timeSelect.textContent = "";
    const prompt = new Option("Choose a time", "", true, true);
    prompt.disabled = true;
    timeSelect.add(prompt);
    const day = daysForCart().find((entry) => entry.date === dateSelect.value);
    timeSelect.disabled = !day;
    for (const slot of day?.slots ?? []) timeSelect.add(new Option(slot.label, slot.time));
    if (day?.slots.some((slot) => slot.time === previous)) timeSelect.value = previous;
  };

  const renderDates = () => {
    const previous = dateSelect.value;
    dateSelect.textContent = "";
    const days = daysForCart();
    for (const day of days) dateSelect.add(new Option(day.label, day.date));
    dateSelect.disabled = !days.length;
    if (days.some((day) => day.date === previous)) dateSelect.value = previous;
    const note = byId("od-pickup-note");
    if (!data?.open) {
      note.textContent = data?.message ?? "";
    } else if (!days.length) {
      const hours = (data?.menus ?? [])
        .filter((menu) => cartMenus().includes(menu.id) && menu.hours)
        .map((menu) => `${menu.name} is picked up ${menu.hours}`);
      note.textContent = `There's no pickup time that works for everything in your order. ${hours.join("; ")}.`;
    } else {
      note.textContent = "";
    }
    renderTimes();
  };

  const tipCents = (): number | null => {
    if (!quote) return 0;
    if (tipChoice === "custom") {
      const raw = customTipInput.value.replace(/[$,\s]/g, "");
      if (!raw) return 0;
      if (!/^\d+(\.\d{1,2})?$/.test(raw)) return null;
      return Math.round(Number(raw) * 100);
    }
    const percent = Number(tipChoice);
    return Number.isFinite(percent) && percent > 0 ? Math.round((quote.subtotal_cents * percent) / 100) : 0;
  };

  const renderTips = () => {
    const container = byId("od-tips");
    const previous = tipChoice;
    container.textContent = "";
    const choices = [
      ...(data?.tips ?? []).map((percent) => ({
        value: String(percent),
        label: String(percent),
        percent: true,
        amount: quote ? money(Math.round((quote.subtotal_cents * percent) / 100), true) : "",
      })),
      { value: "none", label: "No tip", percent: false, amount: "" },
      { value: "custom", label: "Custom", percent: false, amount: "" },
    ];
    for (const choice of choices) {
      const input = make("input", "nd-pill-radio");
      input.type = "radio";
      input.name = "tip";
      input.value = choice.value;
      input.id = `od-tip-${choice.value}`;
      input.checked = choice.value === previous;
      input.addEventListener("change", () => {
        tipChoice = choice.value;
        customTip.hidden = tipChoice !== "custom";
        if (tipChoice === "custom") customTipInput.focus();
        renderTotals();
      });
      const label = make("label", "nd-pill od-tip");
      label.htmlFor = input.id;
      const name = make("span", "", choice.label);
      if (choice.percent) name.append(make("span", "od-tip__percent", "%"));
      label.append(name);
      if (choice.amount) label.append(make("span", "od-tip__amount", choice.amount));
      container.append(input, label);
    }
    customTip.hidden = tipChoice !== "custom";
  };

  const totalRow = (list: HTMLElement, name: string, value: string, strong = false) => {
    const term = make("dt", strong ? "od-totals__total" : "", name);
    const amount = make("dd", strong ? "od-totals__total" : "", value);
    list.append(term, amount);
  };

  const quoteIsCurrent = (): boolean => quote != null && quoteFor === JSON.stringify(cartPayload()) && !quoting;

  let paymentRequest: PaymentRequest | null = null;

  const renderTotals = () => {
    const list = byId("od-totals");
    list.textContent = "";
    if (!quote || !quoteIsCurrent()) {
      totalRow(list, "Subtotal", money(cartSubtotal(), true));
      totalRow(list, "Total", quoting ? "Updating…" : "—", true);
    } else {
      const tip = tipCents();
      totalRow(list, "Subtotal", money(quote.subtotal_cents, true));
      totalRow(list, "Tax", money(quote.tax_cents, true));
      totalRow(list, "Tip", tip == null ? "—" : money(tip, true));
      totalRow(list, "Total", money(quote.total_cents + (tip ?? 0), true), true);
    }
    const total = quote && quoteIsCurrent() ? quote.total_cents + (tipCents() ?? 0) : null;
    payButton.textContent = busy ? "Paying…" : total == null ? "Pay" : `Pay ${money(total, true)}`;
    payButton.disabled = busy || total == null || !card || !data?.open || !daysForCart().length;
    paymentRequest?.update({ total: { amount: ((total ?? 0) / 100).toFixed(2), label: "Nice Dream" } });
    byId("od-pay").classList.toggle("od-pay--busy", busy);
  };

  const renderLines = () => {
    const list = byId("od-lines");
    list.textContent = "";
    cart.forEach((line) => {
      const entry = make("li", "od-line");
      const text = make("div", "od-line__text");
      text.append(make("span", "od-line__name", lineName(line)));
      const options = optionsText(line);
      if (options) text.append(make("span", "od-line__options", options));
      const controls = make("div", "od-line__controls");
      const stepper = make("div", "nd-stepper");
      const minus = make("button", "nd-step", "−");
      minus.type = "button";
      minus.setAttribute("aria-label", `One fewer ${lineName(line)}`);
      const count = make("output", "od-choice__count", String(line.quantity));
      const plus = make("button", "nd-step", "+");
      plus.type = "button";
      plus.setAttribute("aria-label", `One more ${lineName(line)}`);
      const variation = findItem(line.item, line.menu)?.variations.find((entry) => entry.id === line.variation);
      const limit = Math.min(MAX_QUANTITY, variation?.stock == null ? MAX_QUANTITY : variation.stock - inCart(line.variation, line));
      plus.disabled = line.quantity >= limit;
      const change = (by: number) => {
        line.quantity += by;
        if (line.quantity <= 0) cart = cart.filter((entry) => entry !== line);
        saveCart();
        refreshCheckout();
      };
      minus.addEventListener("click", () => change(-1));
      plus.addEventListener("click", () => change(1));
      stepper.append(minus, count, plus);
      controls.append(stepper, make("span", "od-line__price", money(unitCents(line) * line.quantity, true)));
      entry.append(text, controls);
      list.append(entry);
    });
  };

  const requestQuote = () => {
    window.clearTimeout(quoteTimer);
    if (!cart.length) return;
    quoting = true;
    renderTotals();
    quoteTimer = window.setTimeout(async () => {
      const key = JSON.stringify(cartPayload());
      try {
        const reply = await post<QuoteReply>({ action: "quote", items: cartPayload() });
        if (key !== JSON.stringify(cartPayload())) return;
        if (!reply.ok) {
          setRefusal(reply.error);
          if (reply.menu_changed || reply.closed) await reloadMenu();
          return;
        }
        quote = { subtotal_cents: reply.subtotal_cents, tax_cents: reply.tax_cents, total_cents: reply.total_cents };
        quoteFor = key;
      } catch {
        setRefusal(`We couldn't total your order just now — refresh the page, or ${CONTACT}.`);
      } finally {
        if (key === JSON.stringify(cartPayload())) quoting = false;
        renderTips();
        renderTotals();
        void startPayments();
      }
    }, 250);
  };

  const refreshCheckout = () => {
    if (!cart.length) {
      showView("menu");
      return;
    }
    renderLines();
    renderDates();
    requestQuote();
    renderTotals();
  };

  const reloadMenu = async () => {
    try {
      await loadMenu();
    } catch {
      return;
    }
    const dropped = pruneCart();
    if (dropped) setRefusal(dropped);
    renderClosed();
    renderMenus();
    renderBar();
    if (!views.checkout.hidden) refreshCheckout();
  };

  // ---- payment ----------------------------------------------------------------

  let card: PaymentMethod | null = null;
  let paymentsStarted = false;

  const loadSdk = (): Promise<SquareSdk> =>
    new Promise((resolve, reject) => {
      const existing = (window as unknown as { Square?: SquareSdk }).Square;
      if (existing) return resolve(existing);
      const script = document.createElement("script");
      script.src = sdkUrl;
      script.onload = () => {
        const sdk = (window as unknown as { Square?: SquareSdk }).Square;
        if (sdk) resolve(sdk);
        else reject(new Error("Square's payment form didn't load"));
      };
      script.onerror = () => reject(new Error("Square's payment form didn't load"));
      document.head.append(script);
    });

  const startPayments = async () => {
    if (paymentsStarted || !quote || !data) return;
    paymentsStarted = true;
    if (!data.payments) {
      setRefusal(`We can't take payments online just now. Please ${CONTACT}, or order at the counter.`);
      return;
    }
    try {
      const sdk = await loadSdk();
      const payments = sdk.payments(data.payments.application_id, data.payments.location_id);
      const cardMethod = await payments.card();
      await cardMethod.attach("#od-card");
      card = cardMethod;
      paymentRequest = payments.paymentRequest({
        countryCode: "US",
        currencyCode: "USD",
        total: { amount: (quote.total_cents / 100).toFixed(2), label: "Nice Dream" },
      });
      renderTotals();
      const applePay = await payments.applePay(paymentRequest).catch(() => null);
      if (applePay) {
        const button = byId("od-apple-pay");
        button.hidden = false;
        byId("od-or").hidden = false;
        button.addEventListener("click", () => void payWith(applePay, false));
        button.addEventListener("keydown", (event) => {
          if (event.key === "Enter" || event.key === " ") void payWith(applePay, false);
        });
      }
      const googlePay = await payments.googlePay(paymentRequest).catch(() => null);
      if (googlePay?.attach) {
        const button = byId("od-google-pay");
        button.hidden = false;
        try {
          await googlePay.attach("#od-google-pay", { buttonColor: "black", buttonSizeMode: "fill", buttonType: "long" });
          byId("od-or").hidden = false;
          button.addEventListener("click", () => void payWith(googlePay, false));
        } catch {
          button.hidden = true;
        }
      }
    } catch (error) {
      console.error(error);
      paymentsStarted = false;
      setRefusal(`The payment form didn't load. Refresh the page and try again, or ${CONTACT}.`);
    }
  };

  const checkoutProblem = (): string | null => {
    if (!data?.open) return data?.message || "Online ordering is closed right now.";
    if (!quoteIsCurrent()) return "Hang on — we're still totaling your order.";
    if (!dateSelect.value || !selectedTime()) return "Pick a pickup time.";
    if (!nameInput.value.trim()) return "Please tell us your name.";
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(emailInput.value.trim())) return "That email address doesn't look right.";
    if (tipCents() == null) return "Enter the tip in dollars, like 5 or 5.50.";
    return null;
  };

  const randomKey = (): string => {
    const bytes = crypto.getRandomValues(new Uint8Array(18));
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  };

  const setBusy = (value: boolean) => {
    busy = value;
    renderTotals();
  };

  const payWith = async (method: PaymentMethod, verify: boolean) => {
    if (busy) return;
    setRefusal("");
    const problem = checkoutProblem();
    if (problem) {
      setRefusal(problem);
      return;
    }
    const tip = tipCents() ?? 0;
    const total = quote!.total_cents + tip;
    const [given, ...family] = nameInput.value.trim().split(/\s+/);
    setBusy(true);
    let token: TokenResult;
    try {
      token = await method.tokenize(
        verify
          ? {
              amount: (total / 100).toFixed(2),
              currencyCode: "USD",
              intent: "CHARGE",
              customerInitiated: true,
              sellerKeyedIn: false,
              billingContact: { givenName: given, familyName: family.join(" "), email: emailInput.value.trim() },
            }
          : undefined,
      );
    } catch {
      setBusy(false);
      setRefusal("We couldn't read your payment details — check them and try again.");
      return;
    }
    if (token.status !== "OK" || !token.token) {
      setBusy(false);
      if (token.status !== "Cancel") {
        setRefusal(token.errors?.[0]?.message ?? "We couldn't read your payment details — check them and try again.");
      }
      return;
    }

    let reply: PayReply;
    try {
      reply = await post<PayReply>({
        action: "pay",
        items: cartPayload(),
        date: dateSelect.value,
        time: selectedTime(),
        name: nameInput.value.trim(),
        email: emailInput.value.trim(),
        tip_cents: tip,
        expected_total_cents: quote!.total_cents,
        source_id: token.token,
        key: randomKey(),
      });
    } catch {
      setBusy(false);
      setRefusal(`We lost touch with the server, so we can't tell whether your order went through. Check your email before trying again, or ${CONTACT}.`);
      return;
    }
    setBusy(false);
    if (!reply.ok) {
      setRefusal(reply.error);
      if (reply.menu_changed || reply.pickup_changed || reply.closed) await reloadMenu();
      return;
    }
    try {
      sessionStorage.setItem(`${CONFIRMATION_KEY}${reply.confirmation.number}`, JSON.stringify(reply.confirmation));
    } catch {
      // the confirmation just won't survive a reload
    }
    cart = [];
    saveCart();
    history.replaceState(null, "", `?order=${encodeURIComponent(reply.confirmation.number)}`);
    showConfirmation(reply.confirmation);
  };

  // ---- views ------------------------------------------------------------------

  const showView = (name: keyof typeof views, push = false) => {
    for (const [key, view] of Object.entries(views)) view.hidden = key !== name;
    if (push) history.pushState({ view: name }, "");
    renderBar();
    window.scrollTo({ top: 0 });
  };

  const openCheckout = async (push = true) => {
    if (!cart.length) return;
    setRefusal("");
    showView("checkout", push);
    if (Date.now() - loadedAt > MENU_STALE_MS) await reloadMenu();
    refreshCheckout();
    renderTips();
  };

  const showConfirmation = (order: Confirmation) => {
    byId("od-confirm-name").textContent = order.name.split(/\s+/)[0] || "there";
    byId("od-confirm-pickup").textContent = order.pickup;
    byId("od-confirm-number").textContent = order.number;
    byId("od-confirm-email").textContent = order.email;
    const lines = byId("od-confirm-lines");
    lines.textContent = "";
    for (const line of order.lines) {
      const entry = make("li", "od-line");
      const text = make("div", "od-line__text");
      text.append(make("span", "od-line__name", `${line.quantity} × ${line.name}`));
      if (line.options) text.append(make("span", "od-line__options", line.options));
      entry.append(text, make("span", "od-line__price", money(line.total_cents, true)));
      lines.append(entry);
    }
    const totals = byId("od-confirm-totals");
    totals.textContent = "";
    totalRow(totals, "Subtotal", money(order.subtotal_cents, true));
    totalRow(totals, "Tax", money(order.tax_cents, true));
    if (order.tip_cents) totalRow(totals, "Tip", money(order.tip_cents, true));
    totalRow(totals, "Total", money(order.total_cents, true), true);
    const receipt = byId<HTMLAnchorElement>("od-receipt");
    receipt.hidden = !order.receipt_url;
    if (order.receipt_url) receipt.href = order.receipt_url;
    showView("confirmation");
  };

  // ---- wiring -----------------------------------------------------------------

  byId("od-dialog-close").addEventListener("click", () => dialog.close());
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
  byId("od-item-form").addEventListener("submit", (event) => {
    event.preventDefault();
    addDraft();
  });

  byId("od-bar-button").addEventListener("click", () => void openCheckout());
  byId("od-back").addEventListener("click", () => {
    if (history.state?.view === "checkout") history.back();
    else showView("menu");
  });
  window.addEventListener("popstate", () => {
    if (!views.confirmation.hidden) return;
    if (history.state?.view === "checkout" && cart.length) void openCheckout(false);
    else showView("menu");
  });
  dateSelect.addEventListener("change", renderTimes);
  customTipInput.addEventListener("input", renderTotals);
  byId("od-checkout").addEventListener("submit", (event) => {
    event.preventDefault();
    if (card) void payWith(card, true);
  });
  byId("od-new-order").addEventListener("click", () => {
    history.replaceState(null, "", window.location.pathname);
    window.location.reload();
  });

  const start = async () => {
    const number = new URLSearchParams(window.location.search).get("order");
    if (number) {
      try {
        const stored = sessionStorage.getItem(`${CONFIRMATION_KEY}${number}`);
        if (stored) {
          showConfirmation(JSON.parse(stored) as Confirmation);
          return;
        }
      } catch {
        // fall through to the menu
      }
      history.replaceState(null, "", window.location.pathname);
    }
    cart = readCart();
    try {
      await loadMenu();
    } catch {
      byId("od-status").textContent = `We couldn't load the menu just now. Refresh the page in a moment, or ${CONTACT}.`;
      return;
    }
    const dropped = pruneCart();
    renderClosed();
    renderMenus();
    renderBar();
    if (dropped) {
      const status = make("p", "nd-notice visible", dropped);
      byId("od-menus").prepend(status);
    }
  };

  void start();
})();
