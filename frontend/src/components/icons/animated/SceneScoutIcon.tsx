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
      {/* Dissolving magnifying glass angled top-right */}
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
        <path
          d="M 8.2 8.7 A 6.2 6.2 0 1 1 5.1 15.8"
          stroke="currentColor"
          strokeWidth={3.2}
          strokeLinecap="round"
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

      {/* Floating pixel squares dissolving from top-left rim */}
      <motion.rect
        x="1.8"
        y="2"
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
        y="3.8"
        width="2.9"
        height="2.9"
        rx="0.5"
        fill="currentColor"
        fillOpacity={0.92}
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
        y="7.4"
        width="3.1"
        height="3.1"
        rx="0.5"
        fill="currentColor"
        fillOpacity={0.85}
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
      <motion.rect
        x="6.4"
        y="9"
        width="2.5"
        height="2.5"
        rx="0.4"
        fill="currentColor"
        variants={{
          rest: { x: 0, y: 0 },
          hover: {
            x: [0, -0.7, 0],
            y: [0, -0.7, 0],
            transition: { duration: 0.34, delay: 0.02, ease: 'easeInOut' },
          },
          tap: {
            x: [0, -1.2, 0],
            y: [0, -1.2, 0],
            transition: { duration: 0.42, delay: 0.02, ease: 'easeInOut' },
          },
        }}
      />
    </motion.svg>
  );
}
