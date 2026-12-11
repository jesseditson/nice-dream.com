(() => {
  const byId = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

  // Assembled at runtime so host-side obfuscators (e.g. Cloudflare email protection) can't rewrite the address.
  document.querySelectorAll<HTMLAnchorElement>(".nd-email").forEach((link) => {
    const address = `${link.dataset.u}@${link.dataset.d}`;
    link.href = `mailto:${address}`;
    link.textContent = address;
  });

  type CheckoutResult = { ok: boolean; error?: string; checkout_url?: string; spots_left?: number | null };
  type Availability = { ok: boolean; on_sale?: boolean; spots_left?: number | null };
  type Receipt = { event: string; name: string; summary: string };

  const section = byId("tickets");
  const form = byId<HTMLFormElement>("ticket-form");
  if (!section || !form) return;

  const endpoint = form.dataset.endpoint ?? "/carriers/tickets";
  const maxPerTicket = Number(form.dataset.max) || 10;
  const ticketInputs = Array.from(form.querySelectorAll<HTMLInputElement>(".nd-count"));
  const submitButton = form.querySelector<HTMLButtonElement>('button[type="submit"]')!;
  const RECEIPT_KEY = "tickets:receipt";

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

  const ticketTotal = (): number => ticketInputs.reduce((sum, input) => sum + quantity(input), 0);

  /** Trims `input` so every ticket together stays within the spots left. */
  const fitToSpots = (input: HTMLInputElement) => {
    if (spotsLeft == null) return;
    const others = ticketTotal() - quantity(input);
    input.value = String(Math.max(0, Math.min(quantity(input), spotsLeft - others)));
  };

  const spotsMessage = (left: number): string => `Only ${left} ticket${left === 1 ? "" : "s"} left.`;

  const describe = (): string =>
    ticketInputs
      .flatMap((input) => {
        const count = quantity(input);
        return count ? [`${count} ${input.dataset.name}${count === 1 ? "" : "s"}`] : [];
      })
      .join(", ");

  const updateTotal = () => {
    for (const input of ticketInputs) input.value = String(quantity(input));
    const total = ticketInputs.reduce((sum, input) => sum + quantity(input) * (Number(input.dataset.price) || 0), 0);
    byId("ticket-total").textContent = total ? `Total · ${money(total)}` : "";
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
      if (step > 0 && spotsLeft != null && ticketTotal() >= spotsLeft) {
        showRefusal(spotsMessage(spotsLeft));
        return;
      }
      input.value = String(quantity(input) + step);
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

    if (!ticketInputs.some((input) => quantity(input) > 0)) {
      showRefusal("Pick at least one ticket.");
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
    };
    remember({ event: section.dataset.event ?? "", name, summary: describe() });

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
