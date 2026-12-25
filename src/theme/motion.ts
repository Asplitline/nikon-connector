// 时长（毫秒）和弹簧的唯一来源，含义见 DESIGN.md「动效」
export const MOTION = {
  fast: 120,
  base: 200,
  slow: 320,
  stagger: 30,
  snappy: { stiffness: 620, damping: 36, mass: 1 },
  soft: { stiffness: 300, damping: 30, mass: 1 },
} as const;
