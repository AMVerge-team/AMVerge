'use client';

import { motion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import type { SVGProps } from 'react';
import { useIconHost } from './useIconHost';

export interface SceneScoutIconProps extends Omit<SVGProps<SVGSVGElement>, 'ref'> {
  size?: number | string;
  className?: string;
}

export function SceneScoutIcon({ size = '1em', className, ...rest }: SceneScoutIconProps) {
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
      {/* Magnifying glass angled top-right + inner glint */}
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
        style={{ transformBox: 'view-box', originX: '13px', originY: '13px' }}
      >
        <circle
          cx="11"
          cy="14.2"
          r="6.2"
          stroke="currentColor"
          strokeWidth={3.1}
        />
        <path
          d="M 8.4 12 A 3.4 3.4 0 0 1 13.6 12"
          stroke="currentColor"
          strokeWidth={1.6}
          strokeLinecap="round"
          strokeOpacity={0.55}
        />
        <line
          x1="15.7"
          y1="9.7"
          x2="21.4"
          y2="4.6"
          stroke="currentColor"
          strokeWidth={3.8}
          strokeLinecap="round"
        />
      </motion.g>

      {/* Floating pixel squares top-left */}
      <motion.rect
        x="1.8"
        y="1.8"
        width="3.8"
        height="3.8"
        rx="0.6"
        fill="currentColor"
        variants={{
          rest: { x: 0, y: 0, opacity: 1 },
          hover: {
            x: [0, -1.2, 0],
            y: [0, -1.2, 0],
            transition: { duration: 0.36, ease: 'easeInOut' },
          },
          tap: {
            x: [0, -1.8, 0],
            y: [0, -1.8, 0],
            transition: { duration: 0.45, ease: 'easeInOut' },
          },
        }}
      />
      <motion.rect
        x="6.8"
        y="3.4"
        width="2.9"
        height="2.9"
        rx="0.5"
        fill="currentColor"
        fillOpacity={0.9}
        variants={{
          rest: { x: 0, y: 0 },
          hover: {
            x: [0, -0.6, 0],
            y: [0, -1.4, 0],
            transition: { duration: 0.36, delay: 0.04, ease: 'easeInOut' },
          },
          tap: {
            x: [0, -1, 0],
            y: [0, -2, 0],
            transition: { duration: 0.45, delay: 0.04, ease: 'easeInOut' },
          },
        }}
      />
      <motion.rect
        x="2.4"
        y="7.1"
        width="2.8"
        height="2.8"
        rx="0.5"
        fill="currentColor"
        fillOpacity={0.8}
        variants={{
          rest: { x: 0, y: 0 },
          hover: {
            x: [0, -1.4, 0],
            y: [0, -0.5, 0],
            transition: { duration: 0.36, delay: 0.06, ease: 'easeInOut' },
          },
          tap: {
            x: [0, -2, 0],
            y: [0, -0.8, 0],
            transition: { duration: 0.45, delay: 0.06, ease: 'easeInOut' },
          },
        }}
      />
    </motion.svg>
  );
}
