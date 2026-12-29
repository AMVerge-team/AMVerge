'use client';

import { motion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import type { SVGProps } from 'react';
import { useIconHost } from './useIconHost';

export interface SkipIntroIconProps extends Omit<SVGProps<SVGSVGElement>, 'ref'> {
  size?: number | string;
  className?: string;
}

export function SkipIntroIcon({ size = '1em', className, ...rest }: SkipIntroIconProps) {
  const [playing, setPlaying] = useState<string>('rest');
  const hostRef = useRef<SVGSVGElement>(null);
  const { hovered, tapped } = useIconHost(hostRef);

  useEffect(() => {
    setPlaying((now) => (hovered ? (now === 'rest' ? 'hover' : now) : now === 'hover' ? 'rest' : now));
  }, [hovered]);

  useEffect(() => {
    if (!tapped) return;
    setPlaying('tap');
    const done = setTimeout(() => setPlaying('rest'), 520);
    return () => clearTimeout(done);
  }, [tapped]);

  return (
    <motion.svg
      ref={hostRef}
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      className={className}
      {...(rest as object)}
      fill="currentColor"
      stroke="none"
      strokeWidth={0}
      initial="rest"
      animate={playing}
    >
      {/* Solid curved jump-over arrow (chapter skip) */}
      <motion.path
        d="M3.2 13.8a1.3 1.3 0 0 1-.2-1.82C4.95 9.45 7.95 7.8 11.45 7.8c2.85 0 5.45 1.12 7.3 3.05V7.9a1.25 1.25 0 0 1 2.5 0v5.85a1.25 1.25 0 0 1-1.25 1.25h-5.85a1.25 1.25 0 0 1 0-2.5h2.7c-1.38-1.35-3.28-2.15-5.4-2.15-2.66 0-4.96 1.26-6.43 3.23a1.3 1.3 0 0 1-1.82.22Z"
        variants={{
          rest: { x: 0, y: 0 },
          hover: {
            x: [0, 1.3, 0],
            y: [0, -0.8, 0],
            transition: { duration: 0.28, times: [0, 0.45, 1], ease: ['easeOut', 'easeInOut'] },
          },
          tap: {
            x: [0, 2.4, 0],
            y: [0, -1.4, 0],
            transition: { duration: 0.42, times: [0, 0.4, 1], ease: ['easeOut', 'easeInOut'] },
          },
        }}
        style={{ transformBox: 'view-box', originX: '12px', originY: '11px' }}
      />
      {/* Solid skipped intro/outro timeline bar */}
      <motion.rect
        x="3.5"
        y="17.2"
        width="17"
        height="3.4"
        rx="1.7"
        variants={{
          rest: { scaleX: 1, opacity: 0.65 },
          hover: {
            scaleX: [1, 0.94, 1],
            opacity: [0.65, 0.9, 0.65],
            transition: { duration: 0.28, times: [0, 0.45, 1], ease: ['easeOut', 'easeInOut'] },
          },
          tap: {
            scaleX: [1, 0.88, 1],
            opacity: [0.65, 1, 0.65],
            transition: { duration: 0.42, times: [0, 0.4, 1], ease: ['easeOut', 'easeInOut'] },
          },
        }}
        style={{ transformBox: 'view-box', originX: '12px', originY: '18.9px' }}
      />
    </motion.svg>
  );
}
