'use client';

import { motion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import type { SVGProps } from 'react';
import { useIconHost } from './useIconHost';

export interface QueueAddIconProps extends Omit<SVGProps<SVGSVGElement>, 'ref'> {
  size?: number | string;
  className?: string;
}

export function QueueAddIcon({ size = '1em', className, ...rest }: QueueAddIconProps) {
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
      <motion.path
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        d="M6.5 4.5h11M5 8.5h14"
        variants={{
          rest: { y: 0 },
          hover: {
            y: [0, 1.2, 0],
            transition: { duration: 0.34, times: [0, 0.5, 1], ease: ['easeOut', 'easeInOut'] },
          },
          tap: {
            y: [0, 2, 0],
            transition: { duration: 0.4, ease: 'easeInOut' },
          },
        }}
      />
      <path
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M20.5 13v-.5h-4.2l-1.6 2.5H9.3l-1.6-2.5H3.5V18a2 2 0 0 0 2 2h8"
      />
      <motion.path
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        d="M18.5 16.2v4.6M16.2 18.5h4.6"
        variants={{
          rest: { rotate: 0, scale: 1 },
          hover: {
            rotate: [0, 90],
            transition: { duration: 0.3, ease: 'easeOut' },
          },
          tap: {
            scale: [1, 1.2, 1],
            rotate: [0, 90],
            transition: { duration: 0.36, ease: 'easeInOut' },
          },
        }}
        style={{ transformBox: 'view-box', originX: '18.5px', originY: '18.5px' }}
      />
    </motion.svg>
  );
}
