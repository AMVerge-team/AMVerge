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
      {/* Two streams converging into one upward merge arrow */}
      <motion.g
        variants={{
          rest: { y: 0 },
          hover: {
            y: [0, -1.6, 0],
            transition: { duration: 0.34, times: [0, 0.5, 1], ease: ['easeOut', 'easeInOut'] },
          },
          tap: {
            y: [0, -2.5, 0],
            transition: { duration: 0.4, ease: 'easeInOut' },
          },
        }}
      >
        <path
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M8 6.5L12 2.5L16 6.5"
        />
        <path
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M12 2.5v10a4 4 0 0 1-1.17 2.83L4.5 21.5"
        />
        <path
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          d="M19.5 21.5l-4.8-4.8"
        />
      </motion.g>
    </motion.svg>
  );
}
