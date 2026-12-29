'use client';

import { motion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import type { SVGProps } from 'react';
import { useIconHost } from './useIconHost';

export interface MergeClipsIconProps extends Omit<SVGProps<SVGSVGElement>, 'ref'> {
  size?: number | string;
  className?: string;
}

export function MergeClipsIcon({ size = '1em', className, ...rest }: MergeClipsIconProps) {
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
      {/* Solid left clip bracket + inward arrow snapping right */}
      <motion.g
        variants={{
          rest: { x: 0 },
          hover: {
            x: [0, 1.4, 0],
            transition: { duration: 0.28, times: [0, 0.45, 1], ease: ['easeOut', 'easeInOut'] },
          },
          tap: {
            x: [0, 2.4, 0],
            transition: { duration: 0.4, times: [0, 0.4, 1], ease: ['easeOut', 'easeInOut'] },
          },
        }}
      >
        <path d="M7.5 4.8H4.6A2.6 2.6 0 0 0 2 7.4v9.2a2.6 2.6 0 0 0 2.6 2.6h2.9a1.25 1.25 0 0 0 0-2.5H4.8a.3.3 0 0 1-.3-.3V7.6a.3.3 0 0 1 .3-.3h2.7a1.25 1.25 0 0 0 0-2.5Z" />
        <path d="M6.4 8.9a1.15 1.15 0 0 1 1.85-.9l3.2 2.95a1.4 1.4 0 0 1 0 2.1l-3.2 2.95a1.15 1.15 0 0 1-1.85-.9V8.9Z" />
      </motion.g>

      {/* Solid right clip bracket + inward arrow snapping left */}
      <motion.g
        variants={{
          rest: { x: 0 },
          hover: {
            x: [0, -1.4, 0],
            transition: { duration: 0.28, times: [0, 0.45, 1], ease: ['easeOut', 'easeInOut'] },
          },
          tap: {
            x: [0, -2.4, 0],
            transition: { duration: 0.4, times: [0, 0.4, 1], ease: ['easeOut', 'easeInOut'] },
          },
        }}
      >
        <path d="M16.5 4.8h2.9A2.6 2.6 0 0 1 22 7.4v9.2a2.6 2.6 0 0 1-2.6 2.6h-2.9a1.25 1.25 0 0 1 0-2.5h2.7a.3.3 0 0 0 .3-.3V7.6a.3.3 0 0 0-.3-.3h-2.7a1.25 1.25 0 0 1 0-2.5Z" />
        <path d="M17.6 8.9a1.15 1.15 0 0 0-1.85-.9l-3.2 2.95a1.4 1.4 0 0 0 0 2.1l3.2 2.95a1.15 1.15 0 0 0 1.85-.9V8.9Z" />
      </motion.g>
    </motion.svg>
  );
}
