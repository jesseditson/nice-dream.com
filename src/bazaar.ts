(() => {
  const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

  // Assembled at runtime so host-side obfuscators (e.g. Cloudflare email protection) can't rewrite the address.
  document.querySelectorAll<HTMLAnchorElement>(".nd-email").forEach((link) => {
    const address = `${link.dataset.u}@${link.dataset.d}`;
    link.href = `mailto:${address}`;
    link.textContent = address;
  });

  const root = byId("bazaar-cart");
  if (!root) return;
  // Out of main's stacking context, so the drifting clouds pass behind it.
  document.body.append(root);

  type Item = { key: string; name: string; price: number; taxed: boolean; control: HTMLElement };
  type Saved = { key: string; name: string; quantity: number };
  type Availability = { ok: boolean; on_sale?: boolean; left?: Record<string, number> };
  type CheckoutResult = { ok: boolean; error?: string; checkout_url?: string; left?: Record<string, number> };
  type Receipt = { name: string; summary: string };

  const CART_KEY = "bazaar:cart";
  const RECEIPT_KEY = "bazaar:receipt";
  const endpoint = root.dataset.endpoint ?? "/carriers/bazaar";
  const maxPerItem = Number(root.dataset.max) || 10;

  const items: Item[] = Array.from(document.querySelectorAll<HTMLElement>(".bazaar-qty[data-key]"), (control) => ({
    key: control.dataset.key ?? "",
    name: (control.dataset.name ?? "").trim(),
    price: Number(control.dataset.price) || 0,
    taxed: control.hasAttribute("data-taxed"),
    control,
  }));
  if (!items.length) return;

  const counts = new Map<string, number>();
  /** What's left of items with spots; the rest have no limit. */
  let left: Record<string, number> = {};

  const toast = byId("bazaar-toast");
  const form = byId<HTMLFormElement>("bazaar-checkout");
  const toggle = byId<HTMLButtonElement>("bazaar-cart-toggle");
  const lineList = byId("bazaar-checkout-lines");
  const payButton = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;

  const money = (amount: number): string => (Number.isInteger(amount) ? `$${amount}` : `$${amount.toFixed(2)}`);
  const count = (item: Item): number => counts.get(item.key) ?? 0;
  const limit = (item: Item): number => Math.min(maxPerItem, left[item.key] ?? Infinity);
  const ordered = (): Item[] => items.filter((item) => count(item) > 0);
  const totalCount = (): number => items.reduce((sum, item) => sum + count(item), 0);
  const totalPrice = (): number => items.reduce((sum, item) => sum + count(item) * item.price, 0);
  const describe = (): string =>
    ordered()
      .map((item) => `${count(item)} × ${item.name}`)
      .join(", ");

  const save = () => {
    try {
      const saved: Saved[] = ordered().map((item) => ({ key: item.key, name: item.name, quantity: count(item) }));
      sessionStorage.setItem(CART_KEY, JSON.stringify(saved));
    } catch {
      // The cart just won't survive a reload.
    }
  };

  const restore = () => {
    try {
      const saved = JSON.parse(sessionStorage.getItem(CART_KEY) ?? "[]") as Saved[];
      for (const entry of saved) {
        const item = items.find((candidate) => candidate.key === entry.key && candidate.name === entry.name);
        if (item && Number.isInteger(entry.quantity) && entry.quantity > 0) {
          counts.set(item.key, Math.min(entry.quantity, maxPerItem));
        }
      }
    } catch {
      // Start with an empty cart.
    }
  };

  const stepper = (item: Item): HTMLElement => {
    const wrap = document.createElement("div");
    wrap.className = "bazaar-stepper";
    const button = (step: number, label: string, text: string) => {
      const element = document.createElement("button");
      element.type = "button";
      element.className = "bazaar-stepper__step";
      element.dataset.step = String(step);
      element.setAttribute("aria-label", `${label} ${item.name}`);
      element.textContent = text;
      element.addEventListener("click", () => change(item, step));
      return element;
    };
    const output = document.createElement("output");
    output.className = "bazaar-stepper__count";
    output.textContent = String(count(item));
    const minus = button(-1, "One fewer", "−");
    const plus = button(1, "One more", "+");
    plus.disabled = count(item) >= limit(item);
    wrap.append(minus, output, plus);
    return wrap;
  };

  const renderLines = () => {
    lineList.replaceChildren(
      ...ordered().map((item) => {
        const line = document.createElement("li");
        line.className = "bazaar-checkout__line";
        line.dataset.key = item.key;
        const name = document.createElement("span");
        name.className = "bazaar-checkout__name";
        name.textContent = item.name;
        const price = document.createElement("span");
        price.className = "bazaar-checkout__price";
        price.textContent = money(count(item) * item.price);
        line.append(name, stepper(item), price);
        return line;
      }),
    );
  };

  let shown = false;
  const render = () => {
    for (const item of items) {
      const quantity = count(item);
      const remaining = left[item.key];
      const { control } = item;
      control.classList.toggle("is-in", quantity > 0);
      control.classList.toggle("is-sold-out", remaining === 0 && quantity === 0);
      control.querySelector("output")!.textContent = String(quantity);
      control.querySelectorAll<HTMLButtonElement>("[data-step]").forEach((button) => {
        button.disabled = Number(button.dataset.step) < 0 ? quantity === 0 : quantity >= limit(item);
      });
      control.querySelector(".bazaar-qty__left")!.textContent =
        remaining === 0 ? "Sold out" : remaining != null && remaining <= 10 ? `Only ${remaining} left` : "";
    }

    const total = totalCount();
    byId("bazaar-cart-count").textContent = String(total);
    byId("bazaar-cart-items").textContent = `${total} in your order`;
    byId("bazaar-cart-total").textContent = `${money(totalPrice())}${ordered().some((item) => item.taxed) ? " + tax" : ""}`;
    if (!form.hidden) renderLines();
    if (!total) setOpen(false);

    const show = total > 0 || !byId("bazaar-thanks").hidden;
    if (show !== shown) {
      shown = show;
      if (show && root.hidden) {
        root.hidden = false;
        void root.offsetWidth;
      }
      root.classList.toggle("is-up", show);
      document.body.classList.toggle("bazaar-has-cart", show);
    }
    save();
  };

  const bump = () => {
    const badge = byId("bazaar-cart-count");
    badge.classList.remove("is-bumped");
    void badge.offsetWidth;
    badge.classList.add("is-bumped");
  };

  const change = (item: Item, step: number) => {
    const next = Math.max(0, Math.min(limit(item), count(item) + step));
    if (next === count(item)) return;
    const fromPanel = lineList.contains(document.activeElement);
    counts.set(item.key, next);
    showRefusal("");
    render();
    if (step > 0) bump();
    if (fromPanel) {
      const line = lineList.querySelector(`[data-key="${item.key}"]`);
      const button = line?.querySelector<HTMLButtonElement>(`[data-step="${step}"]:not(:disabled)`);
      (button ?? line?.querySelector<HTMLButtonElement>("[data-step]:not(:disabled)") ?? toggle).focus();
    }
  };

  const setOpen = (open: boolean) => {
    if (open === !form.hidden) return;
    form.hidden = !open;
    toast.classList.toggle("is-open", open);
    toggle.setAttribute("aria-expanded", String(open));
    toggle.textContent = open ? "Close" : "Check out";
    if (open) {
      renderLines();
      byId("bazaar-name").focus({ preventScroll: true });
    }
  };

  toggle.addEventListener("click", () => setOpen(form.hidden === true));
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && !form.hidden) {
      setOpen(false);
      toggle.focus();
    }
  });

  for (const item of items) {
    item.control.querySelectorAll<HTMLButtonElement>("[data-step]").forEach((button) => {
      button.addEventListener("click", () => change(item, Number(button.dataset.step)));
    });
  }

  const showRefusal = (message: string) => {
    const refusal = byId("bazaar-refusal");
    refusal.textContent = message;
    refusal.hidden = message === "";
  };

  /** Compares the restaurant's wall clock with when orders close, which is written in its local time. */
  const hasClosed = (): boolean => {
    const close = root.dataset.close ?? "";
    if (!close) return true;
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Los_Angeles",
      hourCycle: "h23",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).formatToParts(new Date());
    const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? "";
    return `${part("year")}-${part("month")}-${part("day")} ${part("hour")}:${part("minute")}` >= close;
  };

  const showClosed = () => {
    for (const item of items) item.control.hidden = true;
    counts.clear();
    byId("bazaar-closed").hidden = false;
    render();
  };

  const applyLeft = (next: Record<string, number> | undefined) => {
    left = next && typeof next === "object" ? next : {};
    for (const item of items) counts.set(item.key, Math.min(count(item), limit(item)));
    render();
  };

  const setBusy = (busy: boolean) => {
    payButton.disabled = busy;
    payButton.textContent = busy ? "Starting checkout…" : "Continue to payment";
  };

  form.addEventListener("input", () => showRefusal(""));

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    showRefusal("");
    byId("bazaar-error").hidden = true;
    if (!totalCount()) return;

    const name = byId<HTMLInputElement>("bazaar-name").value.trim();
    const payload = {
      items: ordered().map((item) => ({ key: item.key, name: item.name, quantity: count(item) })),
      name,
      email: byId<HTMLInputElement>("bazaar-email").value,
      phone: byId<HTMLInputElement>("bazaar-phone").value,
    };
    try {
      sessionStorage.setItem(RECEIPT_KEY, JSON.stringify({ name, summary: describe() } satisfies Receipt));
    } catch {
      // Without storage the thank-you just reads more generally.
    }

    setBusy(true);
    const timeout = new Promise<never>((_, reject) => {
      setTimeout(() => reject(new Error("timeout")), 20000);
    });
    Promise.race([
      fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json" },
        body: JSON.stringify(payload),
      }),
      timeout,
    ])
      .then(async (response) => {
        if (!response.ok) throw new Error(await response.text());
        const result = (await response.json()) as CheckoutResult;
        if (!result.ok || !result.checkout_url) {
          if (result.left) applyLeft(result.left);
          showRefusal(result.error ?? "We couldn't start checkout.");
          if (hasClosed()) showClosed();
          setBusy(false);
          return;
        }
        window.location.href = result.checkout_url;
      })
      .catch(() => {
        byId("bazaar-error").hidden = false;
        setBusy(false);
      });
  });

  // Coming back from checkout with the browser's back button restores the page mid-submit.
  window.addEventListener("pageshow", () => setBusy(false));

  const showThanks = () => {
    let receipt: Receipt | null = null;
    try {
      receipt = JSON.parse(sessionStorage.getItem(RECEIPT_KEY) ?? "null") as Receipt | null;
      sessionStorage.removeItem(CART_KEY);
    } catch {
      // Thank them without the details.
    }
    const strong = (text: string) => {
      const element = document.createElement("strong");
      element.textContent = text;
      return element;
    };
    const lead = byId("bazaar-thanks-lead");
    const first = receipt?.name.split(/\s+/)[0];
    lead.replaceChildren(`Thank you${first ? `, ${first}` : ""}! `);
    if (receipt?.summary) lead.append("Your order is in: ", strong(receipt.summary), ". ");
    else lead.append("Your order is in. ");
    lead.append("See you ", strong(root.dataset.when ?? "there"), " — just give your name at the counter.");
    toast.hidden = true;
    byId("bazaar-thanks").hidden = false;
    counts.clear();
    render();
  };

  byId("bazaar-thanks-close").addEventListener("click", () => {
    byId("bazaar-thanks").hidden = true;
    toast.hidden = false;
    history.replaceState(null, "", window.location.pathname);
    render();
  });

  if (new URLSearchParams(window.location.search).has("paid")) showThanks();
  else restore();
  if (hasClosed()) {
    showClosed();
    return;
  }
  for (const item of items) item.control.hidden = false;
  render();

  fetch(endpoint, { headers: { accept: "application/json" } })
    .then((response) => (response.ok ? (response.json() as Promise<Availability>) : null))
    .then((result) => {
      if (!result?.ok) return;
      if (result.on_sale === false) showClosed();
      else applyLeft(result.left);
    })
    .catch(() => {
      // The carrier checks again when the order is sent.
    });
})();
