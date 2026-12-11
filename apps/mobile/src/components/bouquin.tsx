import Svg, { Circle, G, Path, Rect } from 'react-native-svg';

import { useColors } from '@/theme';

type Props = {
  size?: number;
  /** happy: big smile and a few confetti (a scan, the 100th book). calm: empty states. */
  mood?: 'happy' | 'calm';
};

/**
 * Bouquin, the mascot: a tomato book with dot eyes and rosy cheeks, on a butter disc.
 * Only for big moments (scan results, empty screens, welcome), never in lists or the tab bar.
 * Decorative: the text next to it always says what matters.
 */
export function Bouquin({ size = 160, mood = 'calm' }: Props) {
  const colors = useColors();
  const ink = colors.text;
  return (
    <Svg
      width={size}
      height={size * 0.75}
      viewBox="0 0 200 150"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Circle cx={100} cy={78} r={64} fill={colors.butter} />
      {mood === 'happy' ? (
        <>
          <Rect
            x={22}
            y={30}
            width={10}
            height={6}
            rx={2}
            fill={colors.bouquin}
            rotation={25}
            origin="27, 33"
          />
          <Circle cx={176} cy={40} r={4.5} fill={colors.sage} stroke={ink} strokeWidth={1.5} />
          <Rect
            x={166}
            y={112}
            width={10}
            height={6}
            rx={2}
            fill={colors.accentDeep}
            rotation={-30}
            origin="171, 115"
          />
          <Circle cx={28} cy={116} r={4} fill={colors.bouquin} />
        </>
      ) : null}
      <G rotation={6} origin="100, 80">
        <Rect
          x={68}
          y={30}
          width={64}
          height={88}
          rx={10}
          fill={colors.bouquin}
          stroke={ink}
          strokeWidth={2}
        />
        <Path d="M80 30 v88" stroke={ink} strokeWidth={2} />
        {mood === 'happy' ? (
          <>
            <Path
              d="M94 66 q5 -5 10 0 M114 66 q5 -5 10 0"
              fill="none"
              stroke={ink}
              strokeWidth={2.4}
              strokeLinecap="round"
            />
            <Path
              d="M98 82 q11 12 22 0"
              fill="none"
              stroke={ink}
              strokeWidth={2.4}
              strokeLinecap="round"
            />
          </>
        ) : (
          <>
            <Circle cx={99} cy={66} r={3.2} fill={ink} />
            <Circle cx={119} cy={66} r={3.2} fill={ink} />
            <Path
              d="M102 84 q7 6 14 0"
              fill="none"
              stroke={ink}
              strokeWidth={2.4}
              strokeLinecap="round"
            />
          </>
        )}
        <Circle cx={92} cy={80} r={4} fill={colors.bouquinCheek} />
        <Circle cx={124} cy={80} r={4} fill={colors.bouquinCheek} />
      </G>
    </Svg>
  );
}
