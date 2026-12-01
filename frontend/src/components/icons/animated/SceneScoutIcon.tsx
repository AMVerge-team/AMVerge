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
      {/* Seamless single-path magnifying glass angled top-right (zero stroke overlap) */}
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
          fill="currentColor"
          fillRule="evenodd"
          clipRule="evenodd"
          d="M11.2 7.2a7 7 0 1 0 5.45 2.6l3.9-3.6a1.9 1.9 0 0 0-2.6-2.78l-3.9 3.6A6.97 6.97 0 0 0 11.2 7.2Zm0 3.3a3.7 3.7 0 1 1 0 7.4 3.7 3.7 0 0 1 0-7.4Z"
        />
      </motion.g>

      {/* 3 crisp floating pixel squares top-left */}
      <motion.rect
        x="1.6"
        y="1.8"
        width="3.9"
        height="3.9"
        rx="0.7"
        fill="currentColor"
        variants={{
          rest: { x: 0, y: 0 },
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
        y="3.3"
        width="3"
        height="3"
        rx="0.6"
        fill="currentColor"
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
        x="2.2"
        y="7.2"
        width="2.9"
        height="2.9"
        rx="0.6"
        fill="currentColor"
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
