// 画面の主役：AIの姿。会話を重ねてレベルが上がるほど、頭の芽が育ちます。
// 状態（聞いている・考えている・話している）は、外側の data-state 属性と CSS で表します。

import { MAX_LEVEL } from './persona';

interface Leaf {
  /** 茎の根元からの高さ（0〜1） */
  at: number;
  len: number;
  /** 角度（度）。0 が右、-90 が真上 */
  angle: number;
}

interface Stage {
  stem: number;
  leaves: Leaf[];
  bud: number;
  flower: number;
  sparkles: boolean;
}

function stageFor(level: number): Stage {
  const l = Math.max(1, Math.min(MAX_LEVEL, level));
  const s: Stage = { stem: 8, leaves: [], bud: 0, flower: 0, sparkles: false };
  const top = (len: number): Leaf[] => [
    { at: 1, len, angle: -32 },
    { at: 1, len, angle: -148 },
  ];
  switch (l) {
    case 1:
      s.stem = 7;
      s.leaves = [
        { at: 1, len: 9, angle: -62 },
        { at: 1, len: 9, angle: -118 },
      ];
      break;
    case 2:
      s.stem = 13;
      s.leaves = top(15);
      break;
    case 3:
      s.stem = 19;
      s.leaves = top(21);
      break;
    case 4:
      s.stem = 25;
      s.leaves = [...top(24), { at: 0.45, len: 13, angle: -12 }];
      break;
    case 5:
      s.stem = 29;
      s.leaves = [...top(26), { at: 0.45, len: 15, angle: -12 }, { at: 0.3, len: 13, angle: -168 }];
      break;
    case 6:
      s.stem = 32;
      s.leaves = [{ at: 0.62, len: 25, angle: -24 }, { at: 0.62, len: 25, angle: -156 }, { at: 0.3, len: 15, angle: -10 }];
      s.bud = 5;
      break;
    case 7:
      s.stem = 34;
      s.leaves = [{ at: 0.6, len: 26, angle: -24 }, { at: 0.6, len: 26, angle: -156 }, { at: 0.3, len: 16, angle: -10 }, { at: 0.22, len: 14, angle: -170 }];
      s.bud = 7.5;
      break;
    case 8:
      s.stem = 35;
      s.leaves = [{ at: 0.58, len: 26, angle: -22 }, { at: 0.58, len: 26, angle: -158 }, { at: 0.28, len: 16, angle: -10 }, { at: 0.22, len: 14, angle: -170 }];
      s.flower = 7;
      break;
    case 9:
      s.stem = 36;
      s.leaves = [{ at: 0.58, len: 28, angle: -22 }, { at: 0.58, len: 28, angle: -158 }, { at: 0.28, len: 17, angle: -10 }, { at: 0.22, len: 15, angle: -170 }];
      s.flower = 9;
      break;
    default:
      s.stem = 37;
      s.leaves = [{ at: 0.58, len: 29, angle: -22 }, { at: 0.58, len: 29, angle: -158 }, { at: 0.28, len: 18, angle: -10 }, { at: 0.22, len: 16, angle: -170 }];
      s.flower = 10;
      s.sparkles = true;
  }
  return s;
}

function leafPath(len: number): string {
  const w = len * 0.36;
  return `M0 0 C ${len * 0.28} ${-w}, ${len * 0.78} ${-w}, ${len} 0 C ${len * 0.78} ${w}, ${len * 0.28} ${w}, 0 0 Z`;
}

const f = (n: number) => Math.round(n * 10) / 10;

/** AIの姿の SVG を作る */
export function presenceSVG(level: number): string {
  const st = stageFor(level);
  const baseX = 100;
  const baseY = 90; // 体のてっぺん
  const tipX = baseX + 2;
  const tipY = baseY - st.stem;
  const stem = `M${baseX} ${baseY + 2} C ${baseX - 3} ${f(baseY - st.stem * 0.4)}, ${baseX + 4} ${f(baseY - st.stem * 0.7)}, ${tipX} ${tipY}`;

  const leaves = st.leaves
    .map((lf) => {
      const x = f(baseX + (tipX - baseX) * lf.at);
      const y = f(baseY - st.stem * lf.at);
      return `<g transform="translate(${x} ${y}) rotate(${lf.angle})"><path class="pr-leaf" d="${leafPath(lf.len)}"/><path class="pr-vein" d="M1 0 L${f(lf.len * 0.82)} 0"/></g>`;
    })
    .join('');

  let crown = '';
  if (st.bud) {
    crown = `<g transform="translate(${tipX} ${tipY - st.bud + 1})"><ellipse class="pr-bud" rx="${f(st.bud * 0.72)}" ry="${st.bud}"/><path class="pr-bud-tip" d="M${f(-st.bud * 0.4)} ${f(-st.bud * 0.5)} Q0 ${f(-st.bud * 1.25)} ${f(st.bud * 0.4)} ${f(-st.bud * 0.5)}"/></g>`;
  }
  if (st.flower) {
    const r = st.flower;
    const petals = Array.from({ length: 5 }, (_, i) => {
      const a = (i * 72 - 90) * (Math.PI / 180);
      return `<circle class="pr-petal" cx="${f(Math.cos(a) * r * 0.95)}" cy="${f(Math.sin(a) * r * 0.95)}" r="${f(r * 0.72)}"/>`;
    }).join('');
    crown = `<g class="pr-flower" transform="translate(${tipX} ${tipY - r * 0.6})">${petals}<circle class="pr-heart" r="${f(r * 0.5)}"/></g>`;
  }
  const sparkles = st.sparkles
    ? [
        [62, 52, 5],
        [142, 60, 4],
        [150, 30, 3],
      ]
        .map(([x, y, s]) => `<path class="pr-spark" d="M${x} ${y - s} L${x + s * 0.3} ${y - s * 0.3} L${x + s} ${y} L${x + s * 0.3} ${y + s * 0.3} L${x} ${y + s} L${x - s * 0.3} ${y + s * 0.3} L${x - s} ${y} L${x - s * 0.3} ${y - s * 0.3} Z"/>`)
        .join('')
    : '';

  return `<svg class="pr" viewBox="0 0 200 210" role="img" aria-hidden="true" focusable="false">
  <defs>
    <radialGradient id="pr-body" cx="38%" cy="30%" r="78%">
      <stop offset="0" stop-color="var(--body-hi)"/>
      <stop offset="0.55" stop-color="var(--body-mid)"/>
      <stop offset="1" stop-color="var(--body-lo)"/>
    </radialGradient>
  </defs>
  <ellipse class="pr-shadow" cx="100" cy="196" rx="46" ry="6"/>
  <g class="pr-rings">
    <circle class="pr-ring pr-ring-a" cx="100" cy="140" r="70"/>
    <circle class="pr-ring pr-ring-b" cx="100" cy="140" r="70"/>
    <circle class="pr-progress" cx="100" cy="140" r="74" pathLength="100"/>
  </g>
  <g class="pr-figure">
    <g class="pr-sprout">
      <path class="pr-stem" d="${stem}"/>
      ${leaves}
      ${crown}
    </g>
    <path class="pr-body" d="M100 88 C 136 88, 160 116, 160 146 C 160 176, 134 192, 100 192 C 66 192, 40 176, 40 146 C 40 116, 64 88, 100 88 Z" fill="url(#pr-body)"/>
    <ellipse class="pr-sheen" cx="78" cy="112" rx="15" ry="9" transform="rotate(-28 78 112)"/>
    <g class="pr-face">
      <g class="pr-eyes">
        <ellipse class="pr-eye" cx="84" cy="142" rx="5.6" ry="8"/>
        <ellipse class="pr-eye" cx="116" cy="142" rx="5.6" ry="8"/>
        <path class="pr-eye-closed" d="M78 143 Q84 147 90 143 M110 143 Q116 147 122 143"/>
      </g>
      <ellipse class="pr-cheek" cx="72" cy="158" rx="7" ry="4"/>
      <ellipse class="pr-cheek" cx="128" cy="158" rx="7" ry="4"/>
      <path class="pr-mouth" d="M93 160 Q100 166 107 160"/>
      <ellipse class="pr-mouth-open" cx="100" cy="162" rx="5" ry="4"/>
    </g>
  </g>
  ${sparkles}
</svg>`;
}
