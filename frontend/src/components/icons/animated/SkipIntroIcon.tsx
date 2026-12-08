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
    const done = setTimeout(() => setPlaying('rest'), 560);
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
      fill="none"
      initial="rest"
      animate={playing}
    >
      {/* Curved chapter jump-over arc */}
      <motion.g
        variants={{
          rest: { x: 0, y: 0 },
          hover: {
            x: [0, 1.4, 0],
            y: [0, -1, 0],
            transition: { duration: 0.36, times: [0, 0.5, 1], ease: ['easeOut', 'easeInOut'] },
          },
          tap: {
            x: [0, 2.2, 0],
            y: [0, -1.5, 0],
            transition: { duration: 0.42, ease: 'easeInOut' },
          },
        }}
      >
        <path
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M4 13a8 8 0 0 1 14.2-4.8L20 10.5"
        />
        <path
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M20 6v4.5h-4.5"
        />
      </motion.g>
      {/* Skipped intro/outro timeline block */}
      <rect
        x="4"
        y="16.5"
        width="16"
        height="3"
        rx="1.5"
        stroke="currentColor"
        strokeWidth="1.8"
        opacity="0.55"
      />
    </motion.svg>
  );
}
