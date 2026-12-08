'use client';

import { motion } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import type { SVGProps } from 'react';
import { useIconHost } from './useIconHost';

export interface SplitClipIconProps extends Omit<SVGProps<SVGSVGElement>, 'ref'> {
  size?: number | string;
  className?: string;
}

/** Solid-filled NetsuIcon-style clip split icon: two halves parting cleanly across a center cut line. */
export function SplitClipIcon({ size = '1em', className, ...rest }: SplitClipIconProps) {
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
      {/* Left clip half parting left */}
      <motion.path
        d="M4.8 5.5H9.6a.9.9 0 0 1 .9.9v11.2a.9.9 0 0 1-.9.9H4.8A2.8 2.8 0 0 1 2 15.7V8.3A2.8 2.8 0 0 1 4.8 5.5Z"
        variants={{
          rest: { x: 0 },
          hover: {
            x: [0, -1.2, 0],
            transition: { duration: 0.28, times: [0, 0.45, 1], ease: ['easeOut', 'easeInOut'] },
          },
          tap: {
            x: [0, -2.2, 0],
            transition: { duration: 0.4, times: [0, 0.4, 1], ease: ['easeOut', 'easeInOut'] },
          },
        }}
      />
      {/* Right clip half parting right */}
      <motion.path
        d="M14.4 5.5h4.8A2.8 2.8 0 0 1 22 8.3v7.4a2.8 2.8 0 0 1-2.8 2.8h-4.8a.9.9 0 0 1-.9-.9V6.4a.9.9 0 0 1 .9-.9Z"
        variants={{
          rest: { x: 0 },
          hover: {
            x: [0, 1.2, 0],
            transition: { duration: 0.28, times: [0, 0.45, 1], ease: ['easeOut', 'easeInOut'] },
          },
          tap: {
            x: [0, 2.2, 0],
            transition: { duration: 0.4, times: [0, 0.4, 1], ease: ['easeOut', 'easeInOut'] },
          },
        }}
      />
      {/* Center razor line */}
      <motion.rect
        x="11.15"
        y="2.5"
        width="1.7"
        height="19"
        rx="0.85"
        variants={{
          rest: { scaleY: 1 },
          hover: {
            scaleY: [1, 1.08, 1],
            transition: { duration: 0.28, times: [0, 0.45, 1], ease: ['easeOut', 'easeInOut'] },
          },
          tap: {
            scaleY: [1, 1.14, 1],
            transition: { duration: 0.4, times: [0, 0.4, 1], ease: ['easeOut', 'easeInOut'] },
          },
        }}
        style={{ transformBox: 'view-box', originX: '12px', originY: '12px' }}
      />
    </motion.svg>
  );
}
