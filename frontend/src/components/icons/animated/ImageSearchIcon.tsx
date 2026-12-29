'use client';

import { motion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import type { SVGProps } from 'react';
import { useIconHost } from './useIconHost';

export interface ImageSearchIconProps extends Omit<SVGProps<SVGSVGElement>, 'ref'> {
  size?: number | string;
  className?: string;
}

export function ImageSearchIcon({ size = '1em', className, ...rest }: ImageSearchIconProps) {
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
      <path
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        d="M10.5 5H5.5A2.5 2.5 0 0 0 3 7.5v11A2.5 2.5 0 0 0 5.5 21h11a2.5 2.5 0 0 0 2.5-2.5V14"
      />
      <path
        fill="currentColor"
        d="M6.2 18.2h9.6a.7.7 0 0 0 .56-1.12l-2.6-3.45a.8.8 0 0 0-1.28 0l-1.58 2.1-1.05-1.26a.8.8 0 0 0-1.22 0l-2.96 2.66a.65.65 0 0 0 .53 1.07Z"
      />
      <circle cx="8" cy="10" r="1.4" fill="currentColor" />
      <motion.g
        variants={{
          rest: { rotate: 0 },
          hover: {
            rotate: [0, -8, 0],
            transition: { duration: 0.34, times: [0, 0.45, 1], ease: ['easeOut', 'easeInOut'] },
          },
          tap: {
            rotate: [0, 6, -12, 0],
            transition: { duration: 0.5, ease: 'easeInOut' },
          },
        }}
        style={{ transformBox: 'view-box', originX: '15.5px', originY: '8.5px' }}
      >
        <circle cx="15.5" cy="8.5" r="3.4" stroke="currentColor" strokeWidth="2" />
        <path stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" d="M18 6l3-3" />
      </motion.g>
    </motion.svg>
  );
}
