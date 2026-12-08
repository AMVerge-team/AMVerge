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
      {/* Left clip edge + inward chevron snapping right */}
      <motion.g
        variants={{
          rest: { x: 0 },
          hover: {
            x: [0, 1.4, 0],
            transition: { duration: 0.34, times: [0, 0.5, 1], ease: ['easeOut', 'easeInOut'] },
          },
          tap: {
            x: [0, 2.2, 0],
            transition: { duration: 0.4, ease: 'easeInOut' },
          },
        }}
      >
        <path
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M7.5 6H4.5A2 2 0 0 0 2.5 8v8a2 2 0 0 0 2 2h3"
        />
        <path
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M7.5 9.5L10 12l-2.5 2.5"
        />
      </motion.g>

      {/* Right clip edge + inward chevron snapping left */}
      <motion.g
        variants={{
          rest: { x: 0 },
          hover: {
            x: [0, -1.4, 0],
            transition: { duration: 0.34, times: [0, 0.5, 1], ease: ['easeOut', 'easeInOut'] },
          },
          tap: {
            x: [0, -2.2, 0],
            transition: { duration: 0.4, ease: 'easeInOut' },
          },
        }}
      >
        <path
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M16.5 6h3a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-3"
        />
        <path
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M16.5 9.5L14 12l2.5 2.5"
        />
      </motion.g>
    </motion.svg>
  );
}
