// Copyright (c) 2026 SolPortal. All rights reserved. Proprietary — see LICENSE.
import { useEffect, useRef } from "react";

/**
 * Real moving dragon fire (Joe, 2026-12-15: the scaled static sprite read as an
 * eye laser that did not move). Hundreds of short-lived flame particles are born
 * at the mouth, stream out with turbulence, grow, cool from white-gold to deep
 * red and die, plus drifting embers — no two frames share a shape.
 *
 * Decorative only: absolute canvas, pointer-events none, aria-hidden. It never
 * touches the scan request. "burst" breathes on a cycle — one breath, then a
 * natural pause, so the dragon stays alive without becoming a flamethrower
 * over the grade (Joe, 2026-12-15: "it only does it once can it be repeating");
 * "ember" is a small continuous breath while the address field is focused.
 * Paused offscreen and in a hidden tab. Reduced motion: nothing.
 */

type Particle = {
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  life: number;
  size: number;
  seed: number;
  ember: boolean;
  crop: number;
};

/** One breath (~1.4s of fire) then a quiet pause before the next. */
const BREATH_CYCLE_MS = 4200;

/** Soft flame puff, pre-rendered once per colour so frames only blit images. */
function puff(stops: [number, string][]): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = c.height = 64;
  const g = c.getContext("2d");
  if (g) {
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    for (const [at, color] of stops) grad.addColorStop(at, color);
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
  }
  return c;
}

export function DragonFireCanvas({
  mode,
  originX,
  originY,
  reach,
  className,
}: {
  mode: "ember" | "burst";
  /** Mouth position as a fraction of the canvas box. */
  originX: number;
  originY: number;
  /** How far the breath travels, as a fraction of canvas width. */
  reach: number;
  className?: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    // Real flame texture (the loading sprite's plume, never its thin jet):
    // each particle is a different crop of it, so tongues have torn edges.
    const texture = new Image();
    let tongues: HTMLCanvasElement[] = [];
    texture.onload = () => {
      // Feather every crop, or its rectangular edge shows in the dark.
      tongues = (
        [
          [0, 16, 300, 250],
          [110, 36, 320, 210],
          [30, 66, 360, 180],
          [190, 56, 280, 170],
          [60, 10, 240, 190],
        ] as [number, number, number, number][]
      ).map(([sx, sy, sw, sh]) => {
        const c = document.createElement("canvas");
        c.width = 180;
        c.height = 100;
        const g = c.getContext("2d");
        if (g) {
          g.drawImage(texture, sx, sy, sw, sh, 0, 0, 180, 100);
          g.globalCompositeOperation = "destination-in";
          const mask = g.createRadialGradient(90, 50, 8, 90, 50, 92);
          mask.addColorStop(0, "rgba(0,0,0,1)");
          mask.addColorStop(0.62, "rgba(0,0,0,0.85)");
          mask.addColorStop(1, "rgba(0,0,0,0)");
          g.fillStyle = mask;
          g.fillRect(0, 0, 180, 100);
        }
        return c;
      });
    };
    texture.src = "/brand/xray-dragon-fire.svg";
    const sprites = [
      puff([[0, "rgba(255,244,200,0.95)"], [0.35, "rgba(255,196,84,0.75)"], [1, "rgba(255,140,30,0)"]]),
      puff([[0, "rgba(255,190,80,0.9)"], [0.4, "rgba(244,116,26,0.65)"], [1, "rgba(180,50,8,0)"]]),
      puff([[0, "rgba(226,96,24,0.75)"], [0.5, "rgba(150,42,8,0.45)"], [1, "rgba(90,18,4,0)"]]),
    ];

    let width = 0;
    let height = 0;
    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      width = rect.width;
      height = rect.height;
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(canvas);
    let onScreen = true;
    const visibility = new IntersectionObserver((entries) => {
      onScreen = entries.some((e) => e.isIntersecting);
    });
    visibility.observe(canvas);

    const particles: Particle[] = [];
    let carry = 0;
    let frame = 0;
    let last = performance.now();
    // Active time only: hidden/offscreen pauses the cycle instead of skipping it.
    let activeMs = 0;

    const spawn = (now: number, strength: number) => {
      const mouthX = width * originX;
      const mouthY = height * originY;
      // The whole tongue lashes: its aim swings on two incommensurate beats.
      const lash = Math.sin(now / 83) * 0.09 + Math.sin(now / 31) * 0.045;
      const ember = Math.random() < 0.16;
      const life = ember ? 0.7 + Math.random() * 0.7 : 0.38 + Math.random() * 0.38;
      // Snout points left and a little down; spread widens the cone, never a laser.
      const angle = Math.PI + 0.1 + lash + (Math.random() + Math.random() - 1) * (ember ? 0.36 : 0.27);
      const speed = ((width * reach * (0.72 + Math.random() * 0.5)) / life) * (0.55 + strength * 0.45);
      particles.push({
        x: mouthX + (Math.random() - 0.5) * 3,
        y: mouthY + (Math.random() - 0.5) * (mode === "burst" ? 7 : 4),
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed,
        age: 0,
        life,
        size: (mode === "burst" ? 14 : 11) * (0.7 + Math.random() * 0.7),
        seed: Math.random() * Math.PI * 2,
        ember,
        crop: Math.floor(Math.random() * 5),
      });
    };

    const tick = (now: number) => {
      const dt = Math.min((now - last) / 1000, 0.05);
      last = now;
      if (!onScreen || document.hidden) {
        frame = requestAnimationFrame(tick);
        return;
      }
      activeMs += dt * 1000;
      const elapsed = activeMs;

      // Breath envelope: ramps in fast, sustains, tapers, rests, breathes again.
      let strength = mode === "ember" ? 0.6 + Math.sin(elapsed / 240) * 0.1 : 0;
      if (mode === "burst") {
        const phase = elapsed % BREATH_CYCLE_MS;
        if (phase < 160) strength = phase / 160;
        else if (phase < 950) strength = 1;
        else if (phase < 1400) strength = 1 - (phase - 950) / 450;
      }
      if (strength > 0.02 && width > 0) {
        carry += dt * (mode === "burst" ? 290 : 150) * strength;
        while (carry >= 1) {
          carry -= 1;
          spawn(elapsed, strength);
        }
      }

      ctx.clearRect(0, 0, width, height);
      ctx.globalCompositeOperation = "lighter";
      for (let i = particles.length - 1; i >= 0; i--) {
        const p = particles[i];
        p.age += dt;
        if (p.age >= p.life) {
          particles.splice(i, 1);
          continue;
        }
        const t = p.age / p.life;
        // Drag slows the jet, heat lifts it, turbulence curls each tongue.
        const drag = Math.exp(-dt * (p.ember ? 1.1 : 2.4));
        p.vx *= drag;
        p.vy = p.vy * drag - dt * (p.ember ? 26 : 74) + Math.sin(elapsed / 57 + p.seed * 3) * dt * 190;
        p.x += p.vx * dt;
        p.y += p.vy * dt + Math.sin(elapsed / 43 + p.seed * 5) * dt * 26;

        if (p.ember) {
          ctx.globalAlpha = (1 - t) * (0.55 + 0.45 * Math.sin(elapsed / 39 + p.seed * 7));
          ctx.fillStyle = t < 0.5 ? "#ffd98a" : "#f08a2e";
          ctx.beginPath();
          ctx.arc(p.x, p.y, 1.15, 0, Math.PI * 2);
          ctx.fill();
          continue;
        }
        const sprite = sprites[t < 0.28 ? 0 : t < 0.62 ? 1 : 2];
        const radius = p.size * (0.55 + t * 1.15) * (1 + Math.sin(elapsed / 47 + p.seed * 4) * 0.16);
        // Fast in (no gap at the snout), long cooling tail out.
        const fade = Math.min(t / 0.07, 1) * (1 - Math.max(0, (t - 0.55) / 0.45));
        ctx.save();
        ctx.translate(p.x, p.y);
        ctx.rotate(Math.atan2(p.vy, p.vx));
        if (tongues.length) {
          ctx.globalAlpha = fade * 0.36;
          // Texture plume already points left; undo the travel flip, keep the tilt.
          ctx.rotate(Math.PI);
          ctx.drawImage(tongues[p.crop], -radius * 2.1, -radius * 1.05, radius * 4.2, radius * 2.1);
          ctx.rotate(Math.PI);
        }
        ctx.globalAlpha = fade * 0.12;
        // Hot core stretched along travel, so tongues read as flame, not bubbles.
        ctx.drawImage(sprite, -radius * 1.5, -radius * 0.6, radius * 3, radius * 1.2);
        ctx.restore();
      }
      ctx.globalAlpha = 1;
      ctx.globalCompositeOperation = "source-over";

      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      visibility.disconnect();
    };
  }, [mode, originX, originY, reach]);

  return <canvas ref={ref} className={`xray-dragon-fire-canvas ${className ?? ""}`} aria-hidden />;
}
