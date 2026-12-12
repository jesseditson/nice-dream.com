(() => {
  const scene = document.querySelector<HTMLElement>(".shabu-scene");
  const confettiCanvas = scene?.querySelector<HTMLCanvasElement>(".shabu-scene__confetti");
  const steamCanvas = scene?.querySelector<HTMLCanvasElement>(".shabu-scene__steam");
  const confettiContext = confettiCanvas?.getContext("2d");
  const steamContext = steamCanvas?.getContext("2d");
  if (!scene || !confettiCanvas || !steamCanvas || !confettiContext || !steamContext) return;
  const confettiCtx = confettiContext;
  const steamCtx = steamContext;
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

  /** Steam is soft, so its canvas runs at a fraction of the screen's resolution. */
  const STEAM_RESOLUTION = 0.5;

  type Kind = { src: string; size: [number, number]; weight: number; flutter: boolean };
  const KINDS: Kind[] = [
    { src: "/img/shabu/shimeji.svg", size: [28, 46], weight: 3, flutter: false },
    { src: "/img/shabu/shimeji-pair.svg", size: [34, 52], weight: 2, flutter: false },
    { src: "/img/shabu/napa-leaf.svg", size: [28, 46], weight: 3, flutter: true },
    { src: "/img/shabu/napa-leaf-green.svg", size: [26, 42], weight: 2, flutter: true },
    { src: "/img/shabu/napa-ribbon.svg", size: [38, 60], weight: 2, flutter: true },
  ];

  const random = (min: number, max: number) => min + Math.random() * (max - min);

  type Sprite = { image: HTMLCanvasElement; aspect: number; kind: Kind };
  const loadSprite = (kind: Kind) =>
    new Promise<Sprite | null>((resolve) => {
      const image = new Image();
      image.onload = () => {
        const aspect = image.naturalWidth / image.naturalHeight || 1;
        const raster = document.createElement("canvas");
        raster.height = Math.ceil(kind.size[1] * 2);
        raster.width = Math.ceil(raster.height * aspect);
        raster.getContext("2d")?.drawImage(image, 0, 0, raster.width, raster.height);
        resolve({ image: raster, aspect, kind });
      };
      image.onerror = () => resolve(null);
      image.src = kind.src;
    });

  const paintedSprite = (size: number, paint: (sprite: CanvasRenderingContext2D) => void) => {
    const sprite = document.createElement("canvas");
    sprite.width = sprite.height = size;
    const spriteContext = sprite.getContext("2d");
    if (spriteContext) paint(spriteContext);
    return sprite;
  };

  /** Lumpy wisps, each a cluster of soft blobs, so steam breaks into curls instead of smooth bands. */
  const puffSprites = Array.from({ length: 5 }, () =>
    paintedSprite(128, (sprite) => {
      for (let i = 0; i < 7; i++) {
        const angle = random(0, Math.PI * 2);
        const reach = random(0, 30);
        const x = 64 + Math.cos(angle) * reach;
        const y = 64 + Math.sin(angle) * reach * 1.3;
        const radius = random(18, 34);
        const fill = sprite.createRadialGradient(x, y, 0, x, y, radius);
        fill.addColorStop(0, "rgba(255, 250, 248, 0.5)");
        fill.addColorStop(0.5, "rgba(255, 248, 246, 0.22)");
        fill.addColorStop(1, "rgba(255, 246, 244, 0)");
        sprite.fillStyle = fill;
        sprite.fillRect(0, 0, 128, 128);
      }
    }),
  );

  const glintSprite = paintedSprite(48, (sprite) => {
    const glow = sprite.createRadialGradient(24, 24, 0, 24, 24, 14);
    glow.addColorStop(0, "rgba(255, 255, 255, 0.9)");
    glow.addColorStop(1, "rgba(255, 255, 255, 0)");
    sprite.fillStyle = glow;
    sprite.fillRect(0, 0, 48, 48);
    sprite.fillStyle = "#fff";
    sprite.beginPath();
    sprite.moveTo(24, 0);
    sprite.quadraticCurveTo(26, 22, 48, 24);
    sprite.quadraticCurveTo(26, 26, 24, 48);
    sprite.quadraticCurveTo(22, 26, 0, 24);
    sprite.quadraticCurveTo(22, 22, 24, 0);
    sprite.fill();
  });

  type Piece = {
    sprite: Sprite;
    x: number;
    y: number;
    height: number;
    fall: number;
    angle: number;
    spin: number;
    flip: number;
    flipSpeed: number;
    sway: number;
    swaySpeed: number;
    swayAmount: number;
  };
  /** A column of steam rising from below the screen, which fades in, wanders, and fades out again. */
  type Stream = { slot: number; at: number; phase: number; drift: number; age: number; life: number; carry: number };
  type Puff = {
    x: number;
    sprite: HTMLCanvasElement;
    spread: number;
    born: number;
    phase: number;
    drift: number;
    rise: number;
    size: number;
    grow: number;
    age: number;
    life: number;
    peak: number;
  };
  type Glint = { x: number; y: number; size: number; age: number; life: number };

  let sprites: Sprite[] = [];
  let pieces: Piece[] = [];
  let streams: Stream[] = [];
  let puffs: Puff[] = [];
  let glints: Glint[] = [];
  let width = 0;
  let height = 0;
  let clock = 0;
  let fallCarry = 0;
  let glintCarry = 0;
  let frame = 0;
  let last = 0;

  const pickSprite = () => {
    const total = sprites.reduce((sum, sprite) => sum + sprite.kind.weight, 0);
    let pick = Math.random() * total;
    for (const sprite of sprites) {
      pick -= sprite.kind.weight;
      if (pick <= 0) return sprite;
    }
    return sprites[0];
  };

  const addPiece = (y: number) => {
    const sprite = pickSprite();
    if (!sprite) return;
    const flutter = sprite.kind.flutter;
    pieces.push({
      sprite,
      x: random(-20, width + 20),
      y,
      height: random(sprite.kind.size[0], sprite.kind.size[1]),
      fall: random(50, 100) * (flutter ? 0.85 : 1.15),
      angle: random(-Math.PI, Math.PI),
      spin: random(-1.6, 1.6) * (flutter ? 1 : 0.6),
      flip: random(0, Math.PI * 2),
      flipSpeed: flutter ? random(2.2, 4.4) : random(0.6, 1.4),
      sway: random(0, Math.PI * 2),
      swaySpeed: random(1.2, 2.4),
      swayAmount: random(18, 46),
    });
  };

  /** How many pieces are in the air at once, by the size of the screen. */
  const crowd = () => Math.max(18, Math.min(72, Math.round((width * height) / 22000)));

  const STEAM_LIFE: [number, number] = [11, 15];
  const PUFFS_PER_SECOND = 3;
  const streamCount = () => Math.max(4, Math.min(10, Math.round(width / 190)));

  const newStream = (slot: number, midway = false): Stream => {
    const life = random(18, 34);
    return {
      slot,
      at: (slot + random(0.15, 0.85)) / streamCount(),
      phase: random(0, Math.PI * 2),
      drift: random(-6, 6),
      age: midway ? random(0, life) : 0,
      life,
      carry: Math.random(),
    };
  };

  const emit = (stream: Stream, born: number) => {
    const life = random(...STEAM_LIFE);
    const strength = Math.sin(Math.PI * Math.min(1, stream.age / stream.life));
    const gust = 0.5 + 0.5 * Math.sin(stream.phase + born * 1.7);
    puffs.push({
      x: stream.at * width + random(-14, 14),
      sprite: puffSprites[Math.floor(Math.random() * puffSprites.length)],
      spread: random(-12, 12),
      born,
      phase: stream.phase,
      drift: stream.drift,
      rise: ((height + 420) / life) * random(0.92, 1.08),
      size: random(60, 100),
      grow: random(12, 24),
      age: 0,
      life,
      peak: random(0.45, 0.75) * (0.15 + 0.85 * strength) * (0.3 + 0.7 * gust * gust),
    });
  };

  const step = (dt: number) => {
    clock += dt;
    const count = streamCount();
    streams = streams.slice(0, count);
    while (streams.length < count) streams.push(newStream(streams.length));
    streams = streams.map((stream) => {
      stream.age += dt;
      const current = stream.age > stream.life ? newStream(stream.slot) : stream;
      current.carry += dt * PUFFS_PER_SECOND;
      while (current.carry >= 1) {
        current.carry -= 1;
        emit(current, clock);
      }
      return current;
    });

    if (sprites.length) {
      fallCarry += (dt * crowd() * 80) / (height + 120);
      while (fallCarry >= 1) {
        fallCarry -= 1;
        addPiece(-60);
      }
    }

    glintCarry += dt * 2.2;
    while (glintCarry >= 1) {
      glintCarry -= 1;
      if (glints.length < 6) glints.push({ x: random(0, width), y: random(0, height), size: random(8, 18), age: 0, life: random(0.7, 1.2) });
    }

    pieces = pieces.filter((piece) => {
      piece.x += Math.sin(piece.sway + clock * piece.swaySpeed) * piece.swayAmount * dt;
      piece.y += piece.fall * dt;
      piece.angle += piece.spin * dt;
      piece.flip += piece.flipSpeed * dt;
      return piece.y - piece.height < height + 40;
    });

    puffs = puffs.filter((puff) => (puff.age += dt) < puff.life);

    glints = glints.filter((glint) => (glint.age += dt) < glint.life);
  };

  const drawPuff = (puff: Puff) => {
    const t = puff.age / puff.life;
    const alpha = puff.peak * Math.min(1, t / 0.1) * Math.min(1, (1 - t) / 0.3);
    if (alpha <= 0.003) return;
    const sway = (16 + puff.age * 7) * Math.sin(puff.phase + puff.born * 0.6 + puff.age * 0.5);
    const x = puff.x + sway + (puff.drift + puff.spread) * puff.age;
    const y = height + 140 - puff.rise * puff.age;
    const size = puff.size + puff.grow * puff.age;
    steamCtx.globalAlpha = alpha;
    steamCtx.drawImage(puff.sprite, x - size / 2, y - size * 0.65, size, size * 1.3);
  };

  const drawPiece = (piece: Piece) => {
    const drawHeight = piece.height;
    const drawWidth = drawHeight * piece.sprite.aspect;
    const flutter = piece.sprite.kind.flutter;
    const flip = flutter ? Math.cos(piece.flip) : 1;
    const angle = flutter ? piece.angle : piece.angle * 0.3 + Math.sin(piece.flip) * 0.5;
    confettiCtx.save();
    confettiCtx.translate(piece.x, piece.y);
    confettiCtx.rotate(angle);
    confettiCtx.scale(Math.abs(flip) < 0.08 ? 0.08 * Math.sign(flip || 1) : flip, 1);
    confettiCtx.drawImage(piece.sprite.image, -drawWidth / 2, -drawHeight / 2, drawWidth, drawHeight);
    confettiCtx.restore();
  };

  const drawGlint = (glint: Glint) => {
    const scale = Math.sin((glint.age / glint.life) * Math.PI);
    if (scale <= 0) return;
    const size = glint.size * (0.4 + scale * 0.6);
    confettiCtx.globalAlpha = scale * 0.9;
    confettiCtx.drawImage(glintSprite, glint.x - size, glint.y - size, size * 2, size * 2);
  };

  const draw = () => {
    confettiCtx.clearRect(0, 0, width, height);
    confettiCtx.globalAlpha = 1;
    pieces.forEach(drawPiece);
    glints.forEach(drawGlint);
    confettiCtx.globalAlpha = 1;
    steamCtx.clearRect(0, 0, width, height);
    puffs.forEach(drawPuff);
    steamCtx.globalAlpha = 1;
  };

  /** Fill the air as though it had been falling and steaming all along. */
  const settle = () => {
    pieces = [];
    for (let i = 0; i < crowd(); i++) addPiece(random(-40, height));
    puffs = [];
    streams = Array.from({ length: streamCount() }, (_, slot) => newStream(slot, true));
    for (const stream of streams) {
      for (let age = 0; age < STEAM_LIFE[1]; age += 1 / PUFFS_PER_SECOND) {
        emit(stream, clock - age);
        const puff = puffs[puffs.length - 1];
        puff.age = age;
        if (puff.age >= puff.life) puffs.pop();
      }
    }
  };

  const drawStill = () => {
    settle();
    glints = Array.from({ length: 6 }, () => ({ x: random(0, width), y: random(0, height), size: random(8, 16), age: 0.5, life: 1 }));
    draw();
  };

  const resize = () => {
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    width = scene.clientWidth;
    height = scene.clientHeight;
    confettiCanvas.width = Math.round(width * ratio);
    confettiCanvas.height = Math.round(height * ratio);
    confettiCtx.setTransform(ratio, 0, 0, ratio, 0, 0);
    steamCanvas.width = Math.round(width * STEAM_RESOLUTION);
    steamCanvas.height = Math.round(height * STEAM_RESOLUTION);
    steamCtx.setTransform(STEAM_RESOLUTION, 0, 0, STEAM_RESOLUTION, 0, 0);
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

  Promise.all(KINDS.map(loadSprite)).then((loaded) => {
    sprites = loaded.filter((sprite): sprite is Sprite => sprite !== null);
    settle();
    start();
  });
})();
