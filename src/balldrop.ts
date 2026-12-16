(() => {
  const scene = document.querySelector<HTMLElement>(".balldrop-scene");
  const wallCanvas = scene?.querySelector<HTMLCanvasElement>(".balldrop-scene__wall");
  const frontCanvas = scene?.querySelector<HTMLCanvasElement>(".balldrop-scene__front");
  const wallContext = wallCanvas?.getContext("2d");
  const frontContext = frontCanvas?.getContext("2d");
  if (!scene || !wallCanvas || !frontCanvas || !wallContext || !frontContext) return;
  const wallCtx = wallContext;
  const ctx = frontContext;
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

  const TAU = Math.PI * 2;
  const random = (min: number, max: number) => min + Math.random() * (max - min);
  const pick = <T extends { weight: number }>(options: T[]) => {
    let roll = Math.random() * options.reduce((sum, option) => sum + option.weight, 0);
    for (const option of options) {
      roll -= option.weight;
      if (roll <= 0) return option;
    }
    return options[0];
  };
  const wrap = (angle: number) => angle - TAU * Math.floor((angle + Math.PI) / TAU);

  type Vec = [number, number, number];
  const normalize = (v: Vec): Vec => {
    const length = Math.hypot(v[0], v[1], v[2]) || 1;
    return [v[0] / length, v[1] / length, v[2] / length];
  };

  /** The lights the mirror tiles catch, as a direction toward each light from the ball. */
  const LIGHTS: { dir: Vec; color: Vec; power: number }[] = [
    { dir: normalize([-0.5, 0.6, 0.62]), color: [255, 250, 236], power: 70 },
    { dir: normalize([0.75, -0.2, 0.62]), color: [255, 206, 122], power: 46 },
    { dir: normalize([0.1, -0.85, 0.5]), color: [255, 150, 200], power: 34 },
    { dir: normalize([0.35, 0.75, 0.55]), color: [255, 238, 205], power: 80 },
    { dir: normalize([-0.8, -0.35, 0.5]), color: [205, 212, 255], power: 60 },
  ];

  type Tile = { lat0: number; lat1: number; lon0: number; lon1: number; lat: number; lon: number; tip: [number, number]; silver: number };
  const BANDS = 16;
  const TILES: Tile[] = [];
  for (let band = 0; band < BANDS; band++) {
    const lat0 = -Math.PI / 2 + (band * Math.PI) / BANDS;
    const lat1 = lat0 + Math.PI / BANDS;
    const lat = (lat0 + lat1) / 2;
    const around = Math.max(5, Math.round(34 * Math.cos(lat)));
    for (let i = 0; i < around; i++) {
      const lon0 = (i * TAU) / around;
      const lon1 = lon0 + TAU / around;
      TILES.push({ lat0, lat1, lon0, lon1, lat, lon: (lon0 + lon1) / 2, tip: [random(-0.09, 0.09), random(-0.09, 0.09)], silver: random(66, 124) });
    }
  }

  const paintedSprite = (size: number, paint: (sprite: CanvasRenderingContext2D) => void) => {
    const sprite = document.createElement("canvas");
    sprite.width = sprite.height = size;
    const spriteContext = sprite.getContext("2d");
    if (spriteContext) paint(spriteContext);
    return sprite;
  };

  const starSprite = paintedSprite(64, (sprite) => {
    const glow = sprite.createRadialGradient(32, 32, 0, 32, 32, 16);
    glow.addColorStop(0, "rgba(255, 252, 240, 0.95)");
    glow.addColorStop(1, "rgba(255, 240, 210, 0)");
    sprite.fillStyle = glow;
    sprite.fillRect(0, 0, 64, 64);
    sprite.fillStyle = "#fffdf6";
    sprite.beginPath();
    sprite.moveTo(32, 0);
    sprite.quadraticCurveTo(34, 30, 64, 32);
    sprite.quadraticCurveTo(34, 34, 32, 64);
    sprite.quadraticCurveTo(30, 34, 0, 32);
    sprite.quadraticCurveTo(30, 30, 32, 0);
    sprite.fill();
  });

  /** Light thrown on the walls: mostly warm white and gold, with the odd prism color. */
  const SPECK_COLORS = [
    { rgb: "255, 248, 232", weight: 6 },
    { rgb: "255, 214, 140", weight: 3 },
    { rgb: "255, 160, 205", weight: 1 },
    { rgb: "190, 170, 255", weight: 0.7 },
    { rgb: "150, 235, 230", weight: 0.6 },
  ].map((color) => ({
    weight: color.weight,
    sprite: paintedSprite(32, (sprite) => {
      const glow = sprite.createRadialGradient(16, 16, 0, 16, 16, 16);
      glow.addColorStop(0, "rgba(255, 255, 255, 1)");
      glow.addColorStop(0.3, `rgba(${color.rgb}, 0.95)`);
      glow.addColorStop(0.5, `rgba(${color.rgb}, 0.35)`);
      glow.addColorStop(1, `rgba(${color.rgb}, 0)`);
      sprite.fillStyle = glow;
      sprite.fillRect(0, 0, 32, 32);
    }),
  }));

  type Placement = { x: number; y: number; radius: number };
  type Speck = { azimuth: number; rise: number; size: number; stretch: number; sprite: HTMLCanvasElement; twinkle: number; phase: number };
  type Ball = {
    place: (width: number, height: number) => Placement | null;
    delay: number;
    spinSpeed: number;
    speckCount: number;
    at: Placement | null;
    lift: number;
    fall: number;
    landed: boolean;
    spin: number;
    swing: number;
    swingSpeed: number;
    flash: number;
    specks: Speck[];
  };

  /** Kept in step with balldrop.css, which makes room above the title for the one ball narrow screens get. */
  const narrowScreen = matchMedia("(max-width: 62.49rem)");
  const newBall = (place: Ball["place"], delay: number, spinSpeed: number, speckCount: number): Ball => ({
    place,
    delay,
    spinSpeed,
    speckCount,
    at: null,
    lift: 0,
    fall: 0,
    landed: false,
    spin: random(0, TAU),
    swing: 0,
    swingSpeed: 0,
    flash: 0,
    specks: [],
  });
  const balls: Ball[] = [
    newBall(
      (w, h) => {
        if (!narrowScreen.matches) return { x: w * 0.86, y: h * 0.48, radius: Math.max(64, Math.min(150, w * 0.085)) };
        const radius = Math.max(36, Math.min(52, w * 0.11));
        return { x: w / 2, y: 86 + radius * 1.6, radius };
      },
      0.35,
      0.22,
      130,
    ),
    newBall((w, h) => (narrowScreen.matches ? null : { x: w * 0.11, y: h * 0.62, radius: Math.max(42, Math.min(96, w * 0.055)) }), 0.9, 0.3, 75),
  ];

  const newSpeck = (): Speck => {
    const color = pick(SPECK_COLORS);
    return {
      azimuth: random(-Math.PI, Math.PI),
      rise: random(-1.15, 1.15),
      size: random(6, 16),
      stretch: random(1.1, 1.7),
      sprite: color.sprite,
      twinkle: random(1.5, 4),
      phase: random(0, TAU),
    };
  };

  type Finish = { hue: number; saturation: number; lightness: number; weight: number };
  const FINISHES: Finish[] = [
    { hue: 44, saturation: 78, lightness: 52, weight: 5 },
    { hue: 40, saturation: 52, lightness: 70, weight: 2 },
    { hue: 222, saturation: 9, lightness: 70, weight: 3 },
    { hue: 14, saturation: 56, lightness: 64, weight: 2 },
    { hue: 328, saturation: 86, lightness: 60, weight: 1.5 },
  ];
  type Kind = "foil" | "sequin" | "streamer";
  const KINDS: { kind: Kind; weight: number }[] = [
    { kind: "foil", weight: 6 },
    { kind: "sequin", weight: 3 },
    { kind: "streamer", weight: 0.5 },
  ];

  type Piece = {
    kind: Kind;
    finish: Finish;
    x: number;
    y: number;
    vx: number;
    vy: number;
    size: number;
    angle: number;
    spinRate: number;
    flip: number;
    flipSpeed: number;
    sway: number;
    swaySpeed: number;
    swayAmount: number;
    terminal: number;
    age: number;
    loose: number;
  };
  type Glint = { x: number; y: number; size: number; age: number; life: number };

  const GRAVITY = 520;
  const BURST_DRAG = 2.4;

  let pieces: Piece[] = [];
  let glints: Glint[] = [];
  let width = 0;
  let height = 0;
  let clock = 0;
  let fallCarry = 0;
  let glintCarry = 0;
  let frame = 0;
  let last = 0;

  const newPiece = (x: number, y: number, vx: number, vy: number, loose: number): Piece => {
    const kind = pick(KINDS).kind;
    const terminal = kind === "streamer" ? random(38, 55) : kind === "sequin" ? random(65, 95) : random(48, 80);
    return {
      kind,
      finish: pick(FINISHES),
      x,
      y,
      vx,
      vy: vy || terminal,
      size: kind === "streamer" ? random(34, 60) : kind === "sequin" ? random(5, 8) : random(7, 12),
      angle: random(-Math.PI, Math.PI),
      spinRate: random(-2, 2),
      flip: random(0, TAU),
      flipSpeed: random(2.5, 6),
      sway: random(0, TAU),
      swaySpeed: random(1.1, 2.4),
      swayAmount: random(14, 40),
      terminal,
      age: 0,
      loose,
    };
  };

  const crowd = () => Math.max(16, Math.min(60, Math.round((width * height) / 26000)));

  const restingLift = (ball: Ball) => (ball.at ? ball.at.y + ball.at.radius * 2.6 + 40 : 0);

  const burst = (ball: Ball) => {
    if (!ball.at) return;
    const { x, y, radius } = ball.at;
    const scale = radius / 120;
    const count = Math.round(34 + radius * 0.4);
    for (let i = 0; i < count; i++) {
      const upward = Math.random() < 0.75;
      const angle = upward ? random(-Math.PI * 0.96, -Math.PI * 0.04) : random(0, Math.PI);
      const speed = random(240, 700) * Math.max(0.7, scale);
      const from = random(0, TAU);
      pieces.push(newPiece(x + Math.cos(from) * radius * 0.7, y + Math.sin(from) * radius * 0.7, Math.cos(angle) * speed, Math.sin(angle) * speed, random(0.6, 1)));
    }
    ball.flash = 1;
    ball.swingSpeed += random(-0.3, 0.3);
  };

  const step = (dt: number) => {
    clock += dt;
    for (const ball of balls) {
      if (!ball.at) continue;
      ball.spin += ball.spinSpeed * dt;
      ball.flash = Math.max(0, ball.flash - dt * 2.2);
      ball.swingSpeed += (-5 * ball.swing - 0.9 * ball.swingSpeed) * dt;
      ball.swing += ball.swingSpeed * dt;
      if (clock < ball.delay) continue;
      ball.fall += (-55 * ball.lift - 6.5 * ball.fall) * dt;
      ball.lift += ball.fall * dt;
      if (!ball.landed && ball.lift <= 0) {
        ball.landed = true;
        burst(ball);
      }
    }

    fallCarry += (dt * crowd() * 65) / (height + 120);
    while (fallCarry >= 1) {
      fallCarry -= 1;
      pieces.push(newPiece(random(-20, width + 20), -40, 0, 0, 0));
    }

    glintCarry += dt * 1.6;
    while (glintCarry >= 1) {
      glintCarry -= 1;
      if (glints.length < 5) glints.push({ x: random(0, width), y: random(0, height), size: random(8, 16), age: 0, life: random(0.6, 1.1) });
    }
    glints = glints.filter((glint) => (glint.age += dt) < glint.life);

    pieces = pieces.filter((piece) => {
      piece.age += dt;
      const drag = piece.age < piece.loose ? BURST_DRAG : GRAVITY / piece.terminal;
      piece.vx -= drag * piece.vx * dt;
      piece.vy += (GRAVITY - drag * piece.vy) * dt;
      piece.x += (piece.vx + Math.sin(piece.sway + clock * piece.swaySpeed) * piece.swayAmount) * dt;
      piece.y += piece.vy * dt;
      piece.angle += piece.spinRate * dt;
      piece.flip += piece.flipSpeed * dt;
      return piece.y - piece.size < height + 40 && piece.x > -120 && piece.x < width + 120;
    });
  };

  const centerOf = (ball: Ball) => {
    const at = ball.at as Placement;
    const cable = at.y - ball.lift + 20;
    const sway = ball.swing + 0.012 * Math.sin(clock * 0.8 + ball.delay * 5);
    return { x: at.x + Math.sin(sway) * cable, y: at.y - ball.lift, sway };
  };

  const drawSpecks = (ball: Ball) => {
    if (!ball.at) return;
    const center = centerOf(ball);
    const settle = ball.landed ? 1 : Math.max(0, 1 - ball.lift / (height * 0.6));
    for (const speck of ball.specks) {
      const around = wrap(speck.azimuth - ball.spin);
      const edge = Math.min(1, (Math.PI - Math.abs(around)) * 1.5);
      const x = center.x + (around / Math.PI) * width * 1.1;
      const y = center.y + Math.tan(speck.rise) * height * 0.42;
      if (x < -30 || x > width + 30 || y < -30 || y > height + 30) continue;
      const alpha = settle * edge * (0.45 + 0.55 * Math.sin(clock * speck.twinkle + speck.phase) ** 2);
      if (alpha <= 0.02) continue;
      wallCtx.globalAlpha = alpha;
      const w = speck.size * speck.stretch;
      wallCtx.drawImage(speck.sprite, x - w / 2, y - speck.size / 2, w, speck.size);
    }
  };

  const drawBall = (ball: Ball) => {
    if (!ball.at) return;
    const { radius } = ball.at;
    const { x: cx, y: cy, sway } = centerOf(ball);
    if (cy + radius < -20) return;
    const tilt = 0.32;
    const cosTilt = Math.cos(tilt);
    const sinTilt = Math.sin(tilt);
    const poleY = cy - radius * cosTilt;

    const anchorX = ball.at.x;
    const cable = ctx.createLinearGradient(anchorX, 0, cx, poleY);
    cable.addColorStop(0, "rgba(226, 194, 122, 0.25)");
    cable.addColorStop(1, "rgba(240, 214, 150, 0.9)");
    ctx.strokeStyle = cable;
    ctx.lineWidth = Math.max(1.2, radius * 0.014);
    ctx.beginPath();
    ctx.moveTo(anchorX, -10);
    ctx.lineTo(cx, poleY - radius * 0.14);
    ctx.stroke();

    ctx.save();
    ctx.translate(cx, poleY);
    ctx.rotate(-sway);
    const gold = ctx.createLinearGradient(-radius * 0.12, 0, radius * 0.12, 0);
    gold.addColorStop(0, "#8a6424");
    gold.addColorStop(0.45, "#f6dc98");
    gold.addColorStop(1, "#9c7230");
    ctx.fillStyle = gold;
    ctx.beginPath();
    ctx.roundRect(-radius * 0.11, -radius * 0.09, radius * 0.22, radius * 0.13, radius * 0.03);
    ctx.fill();
    ctx.strokeStyle = gold;
    ctx.lineWidth = Math.max(1.5, radius * 0.022);
    ctx.beginPath();
    ctx.arc(0, -radius * 0.14, radius * 0.05, 0, TAU);
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = "#0c0b0f";
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, TAU);
    ctx.fill();

    const spin = ball.spin;
    const project = (lat: number, lon: number): [number, number, number] => {
      const cosLat = Math.cos(lat);
      const x = cosLat * Math.sin(lon + spin);
      const y = Math.sin(lat);
      const z = cosLat * Math.cos(lon + spin);
      return [x, y * cosTilt - z * sinTilt, z * cosTilt + y * sinTilt];
    };

    const sparkles: [number, number, number][] = [];
    for (const tile of TILES) {
      const center = project(tile.lat, tile.lon);
      if (center[2] < 0.04) continue;
      const n = normalize([center[0] + tile.tip[0], center[1] + tile.tip[1], center[2]]);
      const reflected: Vec = [2 * n[2] * n[0], 2 * n[2] * n[1], 2 * n[2] * n[2] - 1];
      const floor = Math.max(0, -reflected[1]);
      const ceiling = Math.max(0, reflected[1]);
      const facing = 0.45 + 0.55 * n[2];
      let r = tile.silver * facing + floor * 80 + ceiling * 16;
      let g = tile.silver * facing + floor * 56 + ceiling * 16;
      let b = tile.silver * facing * 1.08 + floor * 24 + ceiling * 22;
      let brightest = 0;
      for (const light of LIGHTS) {
        const along = reflected[0] * light.dir[0] + reflected[1] * light.dir[1] + reflected[2] * light.dir[2];
        if (along <= 0) continue;
        const shine = along ** light.power;
        r += light.color[0] * shine * 1.3;
        g += light.color[1] * shine * 1.3;
        b += light.color[2] * shine * 1.3;
        brightest = Math.max(brightest, shine);
      }
      const corners = [project(tile.lat0, tile.lon0), project(tile.lat0, tile.lon1), project(tile.lat1, tile.lon1), project(tile.lat1, tile.lon0)];
      const sx = cx + center[0] * radius;
      const sy = cy - center[1] * radius;
      ctx.fillStyle = `rgb(${Math.min(255, r) | 0}, ${Math.min(255, g) | 0}, ${Math.min(255, b) | 0})`;
      ctx.beginPath();
      corners.forEach((corner, i) => {
        const px = sx + (cx + corner[0] * radius - sx) * 0.84;
        const py = sy + (cy - corner[1] * radius - sy) * 0.84;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      ctx.closePath();
      ctx.fill();
      if (brightest > 0.55) sparkles.push([sx, sy, brightest]);
    }

    const shade = ctx.createRadialGradient(cx - radius * 0.35, cy - radius * 0.4, radius * 0.1, cx, cy, radius);
    shade.addColorStop(0, "rgba(255, 255, 255, 0.1)");
    shade.addColorStop(0.55, "rgba(255, 255, 255, 0)");
    shade.addColorStop(0.85, "rgba(0, 0, 0, 0.12)");
    shade.addColorStop(1, "rgba(0, 0, 0, 0.55)");
    ctx.fillStyle = shade;
    ctx.beginPath();
    ctx.arc(cx, cy, radius, 0, TAU);
    ctx.fill();

    ctx.globalCompositeOperation = "lighter";
    for (const [sx, sy, brightest] of sparkles) {
      const size = radius * 0.32 * brightest;
      ctx.globalAlpha = Math.min(1, brightest);
      ctx.drawImage(starSprite, sx - size, sy - size, size * 2, size * 2);
    }
    if (ball.flash > 0) {
      const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, radius * 2.8);
      glow.addColorStop(0, `rgba(255, 240, 205, ${0.6 * ball.flash})`);
      glow.addColorStop(1, "rgba(255, 220, 160, 0)");
      ctx.globalAlpha = 1;
      ctx.fillStyle = glow;
      ctx.fillRect(cx - radius * 2.8, cy - radius * 2.8, radius * 5.6, radius * 5.6);
    }
    ctx.globalAlpha = 1;
    ctx.globalCompositeOperation = "source-over";
  };

  const drawPiece = (piece: Piece) => {
    const face = Math.cos(piece.flip);
    const facing = Math.abs(face);
    const { hue, saturation, lightness } = piece.finish;
    const light = Math.min(96, lightness * (0.5 + 0.5 * facing) + 36 * facing ** 10);
    ctx.save();
    ctx.translate(piece.x, piece.y);
    ctx.rotate(piece.angle);
    if (piece.kind === "streamer") {
      ctx.lineWidth = 2.4;
      ctx.lineCap = "round";
      ctx.strokeStyle = `hsl(${hue} ${saturation}% ${Math.min(92, lightness + 10 * Math.sin(piece.flip))}%)`;
      ctx.beginPath();
      for (let i = 0; i <= 10; i++) {
        const along = i / 10;
        const px = (along - 0.5) * piece.size;
        const py = Math.sin(along * TAU * 1.3 + piece.flip) * piece.size * 0.12;
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    } else {
      ctx.scale(Math.max(0.12, facing), 1);
      ctx.fillStyle = `hsl(${hue} ${saturation}% ${light}%)`;
      if (piece.kind === "sequin") {
        ctx.beginPath();
        ctx.arc(0, 0, piece.size / 2, 0, TAU);
        ctx.fill();
      } else {
        ctx.fillRect(-piece.size / 2, -piece.size * 0.28, piece.size, piece.size * 0.56);
      }
    }
    ctx.restore();
  };

  const drawGlint = (glint: Glint) => {
    const scale = Math.sin((glint.age / glint.life) * Math.PI);
    if (scale <= 0) return;
    const size = glint.size * (0.4 + scale * 0.6);
    ctx.globalAlpha = scale * 0.85;
    ctx.drawImage(starSprite, glint.x - size, glint.y - size, size * 2, size * 2);
  };

  const draw = () => {
    wallCtx.clearRect(0, 0, width, height);
    wallCtx.globalCompositeOperation = "lighter";
    balls.forEach(drawSpecks);
    wallCtx.globalAlpha = 1;
    wallCtx.globalCompositeOperation = "source-over";

    ctx.clearRect(0, 0, width, height);
    balls.forEach(drawBall);
    pieces.forEach(drawPiece);
    glints.forEach(drawGlint);
    ctx.globalAlpha = 1;
  };

  /** Fill the air with confetti as though it had been falling all along. */
  const scatter = () => {
    pieces = [];
    for (let i = 0; i < crowd(); i++) pieces.push(newPiece(random(-20, width + 20), random(-40, height), 0, 0, 0));
  };

  const placeBalls = () => {
    for (const ball of balls) {
      const wasPlaced = ball.at !== null;
      ball.at = ball.place(width, height);
      if (!ball.at) continue;
      const count = Math.round(ball.speckCount * Math.min(1.4, Math.max(0.5, (width * height) / 1_000_000)));
      while (ball.specks.length < count) ball.specks.push(newSpeck());
      ball.specks.length = count;
      if (!wasPlaced && !ball.landed) ball.lift = restingLift(ball);
    }
  };

  const drawStill = () => {
    for (const ball of balls) {
      ball.lift = 0;
      ball.fall = 0;
      ball.landed = true;
      ball.flash = 0;
    }
    scatter();
    glints = Array.from({ length: 5 }, () => ({ x: random(0, width), y: random(0, height), size: random(8, 14), age: 0.5, life: 1 }));
    draw();
  };

  const resize = () => {
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    width = scene.clientWidth;
    height = scene.clientHeight;
    frontCanvas.width = Math.round(width * ratio);
    frontCanvas.height = Math.round(height * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
    wallCanvas.width = width;
    wallCanvas.height = height;
    placeBalls();
    if (reducedMotion.matches) drawStill();
  };

  const tick = (now: number) => {
    const dt = Math.min(0.05, last ? (now - last) / 1000 : 0);
    last = now;
    step(dt);
    draw();
    frame = requestAnimationFrame(tick);
  };

  const start = () => {
    cancelAnimationFrame(frame);
    if (reducedMotion.matches) {
      drawStill();
      return;
    }
    last = 0;
    frame = requestAnimationFrame(tick);
  };

  window.addEventListener("resize", resize);
  reducedMotion.addEventListener("change", start);
  resize();
  scatter();
  start();
})();
