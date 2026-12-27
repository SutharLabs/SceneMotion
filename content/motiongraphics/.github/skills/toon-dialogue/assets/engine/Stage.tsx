import React from "react";
import { AbsoluteFill, useVideoConfig } from "remotion";
import { toon } from "./palette";

export type Cam = { x: number; y: number; z: number; r?: number };
/** Full frame in the 16:9 design space. For other formats use `wide(useStage())`. */
export const WIDE: Cam = { x: 960, y: 540, z: 1 };

export type StageSize = { W: number; H: number; portrait: boolean; square: boolean };

/**
 * Design space for the current composition: 1920 wide for landscape (16:9 film and 1280x720 thumbnails alike),
 * 1080 wide for portrait (9:16 = 1080x1920) and square. Characters keep their size; layouts read W/H from here.
 */
export const useStage = (): StageSize => {
  const { width, height } = useVideoConfig();
  const a = width / height;
  const W = a >= 1.01 ? 1920 : 1080;
  return { W, H: Math.round(W / a), portrait: a < 0.99, square: a >= 0.99 && a < 1.01 };
};

export const wide = (s: StageSize): Cam => ({ x: s.W / 2, y: s.H / 2, z: 1 });

/** Hard-cut camera: the latest shot whose `at` <= f, with a slow push-in while it holds. */
export const camCut = (f: number, shots: (Cam & { at: number })[], push = 0.0005): Cam => {
  let s = shots[0];
  for (const c of shots) if (f >= c.at) s = c;
  return { ...s, z: s.z * (1 + Math.max(0, f - s.at) * push) };
};

export const Stage: React.FC<{
  bg: readonly [string, string];
  cam?: Cam;
  under?: React.ReactNode;
  overlay?: React.ReactNode;
  shake?: number;
  children?: React.ReactNode;
}> = ({ bg, cam, under, overlay, shake = 0, children }) => {
  const st = useStage();
  const backgroundId = `toon-bg-${React.useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const { W, H } = st;
  const c = cam ?? wide(st);
  const sx = shake ? Math.sin(shake * 7.3) * shake * 0.6 : 0;
  const sy = shake ? Math.cos(shake * 5.1) * shake * 0.6 : 0;
  return (
    <AbsoluteFill>
      <svg viewBox={`0 0 ${W} ${H}`} width="100%" height="100%">
        <defs>
          <linearGradient id={backgroundId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor={bg[0]} />
            <stop offset="1" stopColor={bg[1]} />
          </linearGradient>
          <radialGradient id="vig" cx="0.5" cy="0.5" r="0.75">
            <stop offset="0.55" stopColor={toon.ink} stopOpacity={0} />
            <stop offset="1" stopColor={toon.ink} stopOpacity={0.55} />
          </radialGradient>
          <pattern id="dots" width={7} height={7} patternUnits="userSpaceOnUse">
            <circle cx={3.5} cy={3.5} r={1.3} fill={toon.sugar.dots} />
          </pattern>
          <pattern id="grain" width={6} height={6} patternUnits="userSpaceOnUse" patternTransform="rotate(30)">
            <circle cx={3} cy={3} r={1.1} fill={toon.ink} />
          </pattern>
        </defs>
        <rect width={W} height={H} fill={`url(#${backgroundId})`} />
        {under}
        <g transform={`translate(${W / 2 + sx} ${H / 2 + sy}) rotate(${c.r ?? 0}) scale(${c.z}) translate(${-c.x} ${-c.y})`}>{children}</g>
        <rect width={W} height={H} fill="url(#grain)" opacity={0.05} />
        <rect width={W} height={H} fill="url(#vig)" />
        {overlay}
      </svg>
    </AbsoluteFill>
  );
};
