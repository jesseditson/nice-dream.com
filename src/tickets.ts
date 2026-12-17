(() => {
  const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

  // Assembled at runtime so host-side obfuscators (e.g. Cloudflare email protection) can't rewrite the address.
  document.querySelectorAll<HTMLAnchorElement>(".nd-email").forEach((link) => {
    const address = `${link.dataset.u}@${link.dataset.d}`;
    link.href = `mailto:${address}`;
    link.textContent = address;
  });

  type TableKind = "two" | "four" | "communal";
  type SeatingState = { time: string; label: string; open: boolean; free: Record<TableKind, number> };
  type CheckoutResult = {
    ok: boolean;
    error?: string;
    checkout_url?: string;
    spots_left?: number | null;
    seatings?: SeatingState[] | null;
  };
  type Availability = { ok: boolean; on_sale?: boolean; spots_left?: number | null; seatings?: SeatingState[] | null };
  type Receipt = { event: string; name: string; summary: string };

  const section = byId("tickets");
  const form = byId<HTMLFormElement>("ticket-form");
  if (!section || !form) return;

  const endpoint = form.dataset.endpoint ?? "/carriers/tickets";
  const maxPerTicket = Number(form.dataset.max) || 10;
  const ticketInputs = Array.from(form.querySelectorAll<HTMLInputElement>(".nd-count"));
  const tipRadios = Array.from(form.querySelectorAll<HTMLInputElement>('input[name="tip"]'));
  const tipAmountInput = document.getElementById("ticket-tip-amount") as HTMLInputElement | null;
  const submitButton = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const RECEIPT_KEY = "tickets:receipt";

  // A seated event books the tickets as one party at one table, at the seating picked.
  const seated = form.dataset.seated !== undefined;
  const partyMax = Number(form.dataset.partyMax) || maxPerTicket;
  const largePartyMin = Number(form.dataset.largePartyMin) || 0;
  const seatingRadios = Array.from(form.querySelectorAll<HTMLInputElement>('input[name="seating"]'));
  /** What the carrier last said about each seating; null until then, or when it couldn't check. */
  let seatings: SeatingState[] | null = null;

  /** "17:30" → "5:30pm", the way the reservations page writes times. */
  const formatTime = (time: string): string => {
    const [hours, minutes] = time.split(":").map(Number);
    if (!Number.isFinite(hours) || !Number.isFinite(minutes)) return time;
    return `${hours % 12 || 12}${minutes ? `:${String(minutes).padStart(2, "0")}` : ""}${hours < 12 ? "am" : "pm"}`;
  };
  section.querySelectorAll<HTMLElement>(".nd-seating-time").forEach((element) => {
    element.textContent = formatTime(element.dataset.time ?? "");
  });

  const kindFor = (party: number): TableKind => (party <= 2 ? "two" : party <= 4 ? "four" : "communal");

  const money = (amount: number): string => (Number.isInteger(amount) ? `$${amount}` : `$${amount.toFixed(2)}`);

  form.querySelectorAll<HTMLElement>(".nd-ticket-price").forEach((price) => {
    price.textContent = money(Number(price.dataset.price) || 0);
  });

  const setVisible = (element: HTMLElement, visible: boolean) => element.classList.toggle("visible", visible);

  /** Compares the restaurant's wall clock with the event's start, which is written in its local time. */
  const hasStarted = (): boolean => {
    const starts = section.dataset.starts ?? "";
    if (!starts) return false;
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
    return `${part("year")}-${part("month")}-${part("day")} ${part("hour")}:${part("minute")}` >= starts;
  };

  const showClosed = () => {
    setVisible(byId("ticket-closed"), true);
    form.style.display = "none";
  };

  /** Guests the event can still take online; null when there's no limit or it couldn't be checked. */
  let spotsLeft: number | null = null;

  const quantity = (input: HTMLInputElement): number =>
    Math.min(maxPerTicket, Math.max(0, Math.floor(Number(input.value) || 0)));

  /** An add-on, like a bottle for the table, is a line of the order but not a guest. */
  const isAddOn = (input: HTMLInputElement): boolean => input.dataset.addOn !== undefined;

  const guestTotal = (): number =>
    ticketInputs.reduce((sum, input) => (isAddOn(input) ? sum : sum + quantity(input)), 0);

  /** Most guests one order can take: the spots left, or a seated event's largest party. */
  const orderLimit = (): number | null => (seated ? partyMax : spotsLeft);

  /** Trims `input` so every guest ticket together stays within the order's limit. */
  const fitToSpots = (input: HTMLInputElement) => {
    const limit = orderLimit();
    if (limit == null || isAddOn(input)) return;
    const others = guestTotal() - quantity(input);
    input.value = String(Math.max(0, Math.min(quantity(input), limit - others)));
  };

  const spotsMessage = (left: number): string => `Only ${left} ticket${left === 1 ? "" : "s"} left.`;

  const describe = (): string =>
    ticketInputs
      .flatMap((input) => {
        const count = quantity(input);
        return count ? [`${count} ${input.dataset.name}${count === 1 ? "" : "s"}`] : [];
      })
      .join(", ");

  const subtotal = (): number =>
    ticketInputs.reduce((sum, input) => sum + quantity(input) * (Number(input.dataset.price) || 0), 0);

  /** The tip in dollars, to the cent: a share of the order, or the amount typed; null when the amount typed isn't one. */
  const tip = (): number | null => {
    const choice = tipRadios.find((radio) => radio.checked)?.value ?? "0";
    if (choice !== "other") return Math.round(subtotal() * (Number(choice) || 0)) / 100;
    const raw = (tipAmountInput?.value ?? "").replace(/[$,\s]/g, "");
    if (!raw) return 0;
    const amount = Number(raw);
    return Number.isFinite(amount) && amount >= 0 ? Math.round(amount * 100) / 100 : null;
  };

  const updateTotal = () => {
    for (const input of ticketInputs) input.value = String(quantity(input));
    const tickets = subtotal();
    const gratuity = tip() ?? 0;
    byId("ticket-total").textContent = tickets
      ? `Total · ${money(tickets + gratuity)}${gratuity ? ` incl. ${money(gratuity)} tip` : ""}`
      : "";
    if (seated) updateSeatings();
  };

  /** Turns off the seatings that can't seat the party as it stands, and shows the large-party notice. */
  function updateSeatings() {
    const party = guestTotal();
    const kind = kindFor(party);
    const largeNotice = document.getElementById("ticket-large-party");
    if (largeNotice) setVisible(largeNotice, largePartyMin > 0 && party >= largePartyMin);
    const full: string[] = [];
    for (const radio of seatingRadios) {
      const state = seatings?.find((seating) => seating.time === radio.value);
      const fits =
        !state ||
        (state.open && (party ? state.free[kind] > 0 : Object.values(state.free).some((count) => count > 0)));
      radio.disabled = !fits;
      if (!fits && radio.checked) radio.checked = false;
      radio.nextElementSibling?.classList.toggle("nd-pill--off", !fits);
      if (!fits && state?.open && party) full.push(formatTime(state.time));
    }
    const note = byId("ticket-seating-note");
    note.textContent = full.length
      ? `${full.join(" and ")} ${full.length === 1 ? "has" : "have"} no tables left for a party of ${party}.`
      : "";
  }

  const applySeatings = (states: SeatingState[] | null | undefined) => {
    if (states === undefined) return;
    seatings = states;
    const soldOut =
      !!states && states.every((state) => !state.open || Object.values(state.free).every((count) => count === 0));
    setVisible(byId("ticket-full"), soldOut);
    form
      .querySelectorAll<HTMLElement>(".nd-ticket-list, .nd-field, .nd-submit, .nd-pay-note, #ticket-party-note")
      .forEach((element) => {
        element.hidden = soldOut;
      });
    updateSeatings();
  };

  const showRefusal = (message: string) => {
    const refusal = byId("ticket-refusal");
    refusal.textContent = message;
    setVisible(refusal, message !== "");
  };

  form.querySelectorAll<HTMLButtonElement>(".nd-step").forEach((button) => {
    button.addEventListener("click", () => {
      const input = button.parentElement?.querySelector<HTMLInputElement>(".nd-count");
      if (!input) return;
      const step = Number(button.dataset.step);
      const tooBig = document.getElementById("ticket-party-too-big");
      const adding = step > 0 && !isAddOn(input);
      if (adding && seated && guestTotal() >= partyMax) {
        if (tooBig) setVisible(tooBig, true);
        return;
      }
      if (adding && spotsLeft != null && guestTotal() >= spotsLeft) {
        showRefusal(spotsMessage(spotsLeft));
        return;
      }
      input.value = String(quantity(input) + step);
      if (tooBig) setVisible(tooBig, false);
      showRefusal("");
      updateTotal();
    });
  });
  ticketInputs.forEach((input) =>
    input.addEventListener("change", () => {
      fitToSpots(input);
      updateTotal();
    }),
  );
  tipRadios.forEach((radio) =>
    radio.addEventListener("change", () => {
      const other = radio.value === "other";
      byId("ticket-tip-custom").hidden = !other;
      if (other) tipAmountInput?.focus();
      updateTotal();
    }),
  );
  tipAmountInput?.addEventListener("input", updateTotal);

  const applySpots = (left: number | null | undefined) => {
    spotsLeft = typeof left === "number" ? Math.max(0, left) : null;
    const full = spotsLeft === 0;
    setVisible(byId("ticket-full"), full);
    form.querySelectorAll<HTMLElement>(".nd-ticket-list, .nd-field, .nd-submit, .nd-pay-note").forEach((element) => {
      element.hidden = full;
    });
    for (const input of ticketInputs) fitToSpots(input);
    const note = byId("ticket-spots");
    note.hidden = spotsLeft == null || full || spotsLeft > 10;
    if (!note.hidden && spotsLeft != null) note.textContent = `${spotsLeft} ticket${spotsLeft === 1 ? "" : "s"} left`;
    updateTotal();
  };

  const checkSpots = () => {
    fetch(`${endpoint}?event=${encodeURIComponent(section.dataset.event ?? "")}`, {
      headers: { accept: "application/json" },
    })
      .then((response) => (response.ok ? (response.json() as Promise<Availability>) : null))
      .then((result) => {
        if (!result?.ok) return;
        if (result.on_sale === false) showClosed();
        else if (seated) applySeatings(result.seatings);
        else applySpots(result.spots_left);
      })
      .catch(() => {
        // The carrier checks again when the order is sent.
      });
  };

  const setBusy = (busy: boolean) => {
    submitButton.disabled = busy;
    submitButton.textContent = busy ? "Starting checkout…" : "Continue to payment";
  };

  const remember = (receipt: Receipt) => {
    try {
      sessionStorage.setItem(RECEIPT_KEY, JSON.stringify(receipt));
    } catch {
      // Without storage the confirmation just reads more generally.
    }
  };

  const recall = (): Receipt | null => {
    try {
      const saved = sessionStorage.getItem(RECEIPT_KEY);
      const receipt = saved ? (JSON.parse(saved) as Receipt) : null;
      return receipt?.event === section.dataset.event ? receipt : null;
    } catch {
      return null;
    }
  };

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    showRefusal("");
    byId("ticket-error").style.display = "none";

    if (!guestTotal()) {
      showRefusal(ticketInputs.some((input) => quantity(input) > 0) ? "Add a ticket for each guest too." : "Pick at least one ticket.");
      return;
    }
    const seating = seatingRadios.find((radio) => radio.checked)?.value;
    if (seated && !seating) {
      showRefusal("Pick a seating.");
      return;
    }
    const gratuity = tip();
    if (gratuity == null) {
      showRefusal("That tip doesn't look right.");
      tipAmountInput?.focus();
      return;
    }

    const tickets: Record<string, number> = {};
    for (const input of ticketInputs) {
      if (quantity(input) && input.dataset.index) tickets[input.dataset.index] = quantity(input);
    }
    const name = byId<HTMLInputElement>("ticket-name").value.trim();
    const payload = {
      event: section.dataset.event,
      tickets,
      name,
      email: byId<HTMLInputElement>("ticket-email").value,
      phone: byId<HTMLInputElement>("ticket-phone").value,
      ...(seating ? { seating } : {}),
      ...(gratuity ? { tip: gratuity } : {}),
    };
    const summary = seating ? `${describe()} at the ${formatTime(seating)} seating` : describe();
    remember({ event: section.dataset.event ?? "", name, summary });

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
          if (result.spots_left !== undefined) applySpots(result.spots_left);
          if (seated) applySeatings(result.seatings);
          showRefusal(result.error ?? "We couldn't start checkout.");
          if (hasStarted()) showClosed();
          setBusy(false);
          return;
        }
        window.location.href = result.checkout_url;
      })
      .catch(() => {
        byId("ticket-error").style.display = "block";
        setBusy(false);
      });
  });

  // Coming back from checkout with the browser's back button restores the page mid-submit.
  window.addEventListener("pageshow", () => setBusy(false));

  const showConfirmation = () => {
    const receipt = recall();
    const lead = byId("ticket-confirm-lead");
    const strong = (text: string) => {
      const element = document.createElement("strong");
      element.textContent = text;
      return element;
    };
    const first = receipt?.name.split(/\s+/)[0];
    lead.textContent = "";
    lead.append(`Thank you${first ? `, ${first}` : ""}! `);
    if (receipt?.summary) lead.append("Your order is in: ", strong(receipt.summary), ". ");
    else lead.append("Your order is in. ");
    lead.append("See you ", strong(section.dataset.when ?? "there"), " — just give your name when you arrive.");
    byId("ticket-form-view").hidden = true;
    byId("ticket-confirmation").hidden = false;
  };

  if (new URLSearchParams(window.location.search).has("paid")) {
    showConfirmation();
  } else if (hasStarted()) {
    showClosed();
  } else {
    updateTotal();
    checkSpots();
  }
})();
