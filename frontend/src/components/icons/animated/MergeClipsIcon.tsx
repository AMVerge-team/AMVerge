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
      {/* Left clip half sliding inward on hover/tap */}
      <motion.path
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M9.5 6H5.5A2.5 2.5 0 0 0 3 8.5v7A2.5 2.5 0 0 0 5.5 18h4"
        variants={{
          rest: { x: 0 },
          hover: {
            x: [0, 1.4, 0],
            transition: { duration: 0.36, times: [0, 0.5, 1], ease: ['easeOut', 'easeInOut'] },
          },
          tap: {
            x: [0, 2.2, 0],
            transition: { duration: 0.42, ease: 'easeInOut' },
          },
        }}
      />
      {/* Right clip half sliding inward on hover/tap */}
      <motion.path
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M14.5 6h4A2.5 2.5 0 0 1 21 8.5v7a2.5 2.5 0 0 1-2.5 2.5h-4"
        variants={{
          rest: { x: 0 },
          hover: {
            x: [0, -1.4, 0],
            transition: { duration: 0.36, times: [0, 0.5, 1], ease: ['easeOut', 'easeInOut'] },
          },
          tap: {
            x: [0, -2.2, 0],
            transition: { duration: 0.42, ease: 'easeInOut' },
          },
        }}
      />
      {/* Center join seam / arrows */}
      <path
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M12 4.5v15"
        opacity="0.55"
      />
      <path
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M7.5 12h9"
      />
    </motion.svg>
  );
}
