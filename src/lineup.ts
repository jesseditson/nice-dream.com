(() => {
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

  for (const lineup of document.querySelectorAll<HTMLElement>("[data-lineup]")) {
    const track = lineup.querySelector<HTMLElement>(".nd-lineup__track");
    if (!track) continue;
    const cards = Array.from(track.children) as HTMLElement[];
    const count = cards.length;
    if (count < 2) continue;
    const status = lineup.querySelector<HTMLElement>("[data-lineup-status]");
    let current = 0;
    let settle: (() => void) | null = null;
    let timer = 0;

    const place = (announce = true) => {
      cards.forEach((card, index) => {
        const pos = (index - current + count) % count;
        card.dataset.pos = String(pos);
        card.style.zIndex = String(count - pos);
        card.inert = pos !== 0;
      });
      if (status && announce) status.textContent = cards[current].getAttribute("aria-label") ?? "";
    };

    const finish = () => {
      if (!settle) return;
      clearTimeout(timer);
      const done = settle;
      settle = null;
      done();
    };

    const fling = (direction: number) => {
      finish();
      const front = cards[current];
      front.style.setProperty("--fly", String(direction));
      front.style.zIndex = String(count + 1);
      front.classList.add("is-leaving");
      settle = () => {
        front.classList.remove("is-leaving");
        current = (current + 1) % count;
        place();
      };
      timer = window.setTimeout(finish, reducedMotion.matches ? 0 : 260);
    };

    const back = () => {
      finish();
      current = (current - 1 + count) % count;
      const incoming = cards[current];
      incoming.style.setProperty("--fly", "-1");
      incoming.classList.add("is-arriving");
      void incoming.offsetWidth;
      incoming.classList.remove("is-arriving");
      place();
    };

    let start: { id: number; x: number; y: number } | null = null;
    let dx = 0;
    let dragging = false;
    let samples: { x: number; t: number }[] = [];

    const release = (commit: boolean) => {
      if (!start) return;
      start = null;
      track.classList.remove("is-dragging");
      track.style.removeProperty("--pull");
      cards[current].style.removeProperty("--dx");
      if (!dragging) return;
      const recent = samples.filter((sample) => samples[samples.length - 1].t - sample.t < 120);
      const span = recent.length > 1 ? recent[recent.length - 1].t - recent[0].t : 0;
      const velocity = span ? (recent[recent.length - 1].x - recent[0].x) / span : 0;
      if (commit && (Math.abs(dx) > track.offsetWidth * 0.28 || (Math.abs(velocity) > 0.45 && Math.abs(dx) > 24))) {
        fling(Math.sign(dx || velocity));
      }
    };

    track.addEventListener("pointerdown", (event) => {
      if (event.button !== 0 || !(event.target instanceof Element)) return;
      if (event.target.closest(".nd-lineup__card") !== cards[current]) return;
      finish();
      start = { id: event.pointerId, x: event.clientX, y: event.clientY };
      dx = 0;
      dragging = false;
      samples = [{ x: event.clientX, t: event.timeStamp }];
    });

    track.addEventListener("pointermove", (event) => {
      if (!start || event.pointerId !== start.id) return;
      dx = event.clientX - start.x;
      if (!dragging) {
        if (Math.abs(dx) < 6) return;
        if (Math.abs(event.clientY - start.y) > Math.abs(dx)) {
          start = null;
          return;
        }
        dragging = true;
        track.setPointerCapture(event.pointerId);
        track.classList.add("is-dragging");
      }
      samples.push({ x: event.clientX, t: event.timeStamp });
      if (samples.length > 8) samples.shift();
      cards[current].style.setProperty("--dx", dx.toFixed(1));
      track.style.setProperty("--pull", Math.min(1, Math.abs(dx) / (track.offsetWidth * 0.6)).toFixed(3));
    });

    track.addEventListener("pointerup", () => release(true));
    track.addEventListener("pointercancel", () => release(false));
    track.addEventListener(
      "click",
      (event) => {
        if (!dragging) return;
        dragging = false;
        event.preventDefault();
        event.stopPropagation();
      },
      true,
    );

    for (const chevron of lineup.querySelectorAll<HTMLButtonElement>("[data-lineup-step]")) {
      chevron.addEventListener("click", () => (Number(chevron.dataset.lineupStep) > 0 ? fling(-1) : back()));
    }
    lineup.addEventListener("keydown", (event) => {
      if (event.key === "ArrowRight") fling(-1);
      else if (event.key === "ArrowLeft") back();
      else return;
      event.preventDefault();
    });

    place(false);
  }
})();
