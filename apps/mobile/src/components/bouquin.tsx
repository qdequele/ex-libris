import { useEffect, useState } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';
import Svg, { Circle, Path, Rect } from 'react-native-svg';

import { useReduceMotion } from '@/hooks/use-reduce-motion';
import { fonts, useColors } from '@/theme';

/**
 * Bouquin, the mascot: a tomato book with dot eyes and rosy cheeks. It moves a little wherever
 * it shows: it blinks in the library's header, opens and closes while something loads, reads
 * along during a shelf scan, hops when there is something to celebrate and naps on an empty
 * screen. Decorative: the text next to it always says what matters. With the system "Reduce
 * Motion" setting on, every pose is still.
 *
 * The moves are plain `Animated` transforms on views (native driver) and a few redrawn faces, so
 * they need nothing beyond react-native-svg.
 */

/** The book alone, upright, in the drawing's units: x 68 to 132, y 30 to 118. */
const BOOK_BOX = { x: 66, y: 28, width: 68, height: 92 };
const BOOK_RATIO = BOOK_BOX.height / BOOK_BOX.width;
const TILT = '6deg';

type Eyes = 'open' | 'closed' | 'happy' | 'asleep';
type Mouth = 'calm' | 'happy' | 'asleep';

type FaceProps = {
  eyes: Eyes;
  mouth: Mouth;
  /** Moves the pupils sideways, in drawing units (reading). */
  eyeShift?: number;
  stroke: number;
};

function Face({ eyes, mouth, eyeShift = 0, stroke }: FaceProps) {
  const colors = useColors();
  const ink = colors.text;
  const line = { fill: 'none', stroke: ink, strokeWidth: stroke, strokeLinecap: 'round' } as const;
  return (
    <>
      {eyes === 'open' ? (
        <>
          <Circle cx={99 + eyeShift} cy={66} r={3.2} fill={ink} />
          <Circle cx={119 + eyeShift} cy={66} r={3.2} fill={ink} />
        </>
      ) : (
        <Path
          d={
            eyes === 'closed'
              ? 'M95.5 66 h7 M115.5 66 h7'
              : eyes === 'happy'
                ? 'M94 66 q5 -5 10 0 M114 66 q5 -5 10 0'
                : 'M94 65 q5 5 10 0 M114 65 q5 5 10 0'
          }
          {...line}
        />
      )}
      {mouth === 'asleep' ? (
        <Circle cx={109} cy={85} r={3} {...line} />
      ) : (
        <Path d={mouth === 'happy' ? 'M98 82 q11 12 22 0' : 'M102 84 q7 6 14 0'} {...line} />
      )}
      <Circle cx={92} cy={80} r={4} fill={colors.bouquinCheek} />
      <Circle cx={124} cy={80} r={4} fill={colors.bouquinCheek} />
    </>
  );
}

type BookProps = Omit<FaceProps, 'stroke'> & { width: number; stroke?: number };

/** The closed book with its face, upright: the caller tilts and moves the view around it. */
function Book({ width, stroke = 2, ...face }: BookProps) {
  const colors = useColors();
  return (
    <Svg
      width={width}
      height={width * BOOK_RATIO}
      viewBox={`${BOOK_BOX.x} ${BOOK_BOX.y} ${BOOK_BOX.width} ${BOOK_BOX.height}`}
    >
      <Rect
        x={68}
        y={30}
        width={64}
        height={88}
        rx={10}
        fill={colors.bouquin}
        stroke={colors.text}
        strokeWidth={stroke}
      />
      <Path d="M80 30 v88" stroke={colors.text} strokeWidth={stroke} />
      <Face stroke={stroke * 1.2} {...face} />
    </Svg>
  );
}

/** 0 to 1 in a loop, on the native driver; stays at 0 when not active. */
function useLoopValue(active: boolean, duration: number, delay = 0): Animated.Value {
  const [value] = useState(() => new Animated.Value(0));
  useEffect(() => {
    if (!active) {
      value.setValue(0);
      return;
    }
    const animation = Animated.loop(
      Animated.timing(value, {
        toValue: 1,
        duration,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
    );
    const timer = setTimeout(() => animation.start(), delay);
    return () => {
      clearTimeout(timer);
      animation.stop();
    };
  }, [active, duration, delay, value]);
  return value;
}

/** True for a short moment every few seconds. */
function useBlink(active: boolean): boolean {
  const [closed, setClosed] = useState(false);
  useEffect(() => {
    if (!active) return;
    let timer: ReturnType<typeof setTimeout>;
    const close = () => {
      setClosed(true);
      timer = setTimeout(open, 140);
    };
    const open = () => {
      setClosed(false);
      timer = setTimeout(close, 3000 + Math.random() * 2500);
    };
    timer = setTimeout(close, 1600);
    return () => clearTimeout(timer);
  }, [active]);
  return active && closed;
}

const READING_STEPS = [-3, -1.5, 0, 1.5, 3, 3];

/** The pupils sweep from left to right, then jump back to the next line. */
function useReadingEyes(active: boolean): number {
  const [step, setStep] = useState(0);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(
      () => setStep((current) => (current + 1) % READING_STEPS.length),
      320,
    );
    return () => clearInterval(timer);
  }, [active]);
  return active ? (READING_STEPS[step] ?? 0) : 0;
}

export type BouquinMove = 'blink' | 'read' | 'hop' | 'nap' | 'still';

type Props = {
  size?: number;
  /** happy: big smile and a few confetti (a scan, the 100th book). calm: everything else. */
  mood?: 'happy' | 'calm';
  /** What Bouquin does. Default: it hops when happy, and blinks otherwise. */
  move?: BouquinMove;
  /** Overrides the mouth (the welcome animation goes from the calm smile to the big one). */
  mouth?: Mouth;
};

/** Bouquin on its butter disc, for the big moments: welcome, empty screens, a finished scan. */
export function Bouquin({ size = 160, mood = 'calm', move, mouth }: Props) {
  const colors = useColors();
  const reduced = useReduceMotion();
  const wanted = move ?? (mood === 'happy' ? 'hop' : 'blink');
  const current = reduced ? 'still' : wanted;
  const unit = size / 200;
  const ink = colors.text;

  const blinking = useBlink(current === 'blink');
  const eyeShift = useReadingEyes(current === 'read');
  const hop = useLoopValue(current === 'hop', 1500);
  const breath = useLoopValue(current === 'blink' || current === 'nap', 3800);
  const firstZ = useLoopValue(current === 'nap', 4000);
  const secondZ = useLoopValue(current === 'nap', 4000, 1300);

  const asleep = wanted === 'nap';
  const eyes: Eyes = asleep ? 'asleep' : mood === 'happy' ? 'happy' : blinking ? 'closed' : 'open';
  const face: Mouth = mouth ?? (asleep ? 'asleep' : mood === 'happy' ? 'happy' : 'calm');

  const lift = size * 0.07;
  const bookStyle = {
    left: BOOK_BOX.x * unit,
    top: BOOK_BOX.y * unit,
    transform:
      current === 'hop'
        ? [
            {
              translateY: hop.interpolate({
                inputRange: [0, 0.18, 0.36, 1],
                outputRange: [0, -lift, 0, 0],
              }),
            },
            {
              rotate: hop.interpolate({
                inputRange: [0, 0.18, 0.36, 1],
                outputRange: [TILT, '0deg', TILT, TILT],
              }),
            },
            {
              scaleY: hop.interpolate({
                inputRange: [0, 0.18, 0.36, 0.5, 1],
                outputRange: [0.94, 1.05, 0.94, 1, 1],
              }),
            },
          ]
        : current === 'nap'
          ? [
              {
                rotate: breath.interpolate({
                  inputRange: [0, 0.5, 1],
                  outputRange: [TILT, '9deg', TILT],
                }),
              },
              {
                scale: breath.interpolate({
                  inputRange: [0, 0.5, 1],
                  outputRange: [1, 1.03, 1],
                }),
              },
            ]
          : [
              {
                translateY: breath.interpolate({
                  inputRange: [0, 0.25, 0.5, 0.75, 1],
                  outputRange: [0, -size * 0.012, -size * 0.016, -size * 0.012, 0],
                }),
              },
              { rotate: TILT },
            ],
  };

  return (
    <View
      style={{ width: size, height: size * 0.75 }}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Svg width={size} height={size * 0.75} viewBox="0 0 200 150" style={StyleSheet.absoluteFill}>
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
      </Svg>
      <Animated.View style={[styles.layer, bookStyle]}>
        <Book width={BOOK_BOX.width * unit} eyes={eyes} mouth={face} eyeShift={eyeShift} />
      </Animated.View>
      {current === 'nap' ? (
        <>
          <Snore value={firstZ} left={138 * unit} top={30 * unit} fontSize={18 * unit} />
          <Snore value={secondZ} left={150 * unit} top={16 * unit} fontSize={13 * unit} />
        </>
      ) : null}
    </View>
  );
}

function Snore({
  value,
  left,
  top,
  fontSize,
}: {
  value: Animated.Value;
  left: number;
  top: number;
  fontSize: number;
}) {
  const colors = useColors();
  return (
    <Animated.Text
      allowFontScaling={false}
      style={[
        styles.layer,
        {
          left,
          top,
          fontFamily: fonts.display,
          fontSize,
          color: colors.text,
          opacity: value.interpolate({ inputRange: [0, 0.3, 1], outputRange: [0, 1, 0] }),
          transform: [
            { translateX: value.interpolate({ inputRange: [0, 1], outputRange: [-4, 6] }) },
            { translateY: value.interpolate({ inputRange: [0, 1], outputRange: [8, -10] }) },
          ],
        },
      ]}
    >
      z
    </Animated.Text>
  );
}

/** The small Bouquin next to the wordmark: no disc, it just blinks now and then. */
export function BouquinMark({ width = 30 }: { width?: number }) {
  const reduced = useReduceMotion();
  const blinking = useBlink(!reduced);
  return (
    <View
      style={{ transform: [{ rotate: TILT }] }}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Book width={width} stroke={3} eyes={blinking ? 'closed' : 'open'} mouth="calm" />
    </View>
  );
}

/** The front cover alone (x 80 to 132), which swings open on the spine. */
const COVER_BOX = { x: 79, width: 55 };

/**
 * The loading mark: Bouquin's cover opens on its pages and closes again. Stands in for the
 * system spinner wherever a whole screen or list is waiting.
 */
export function BouquinLoader({ width = 44 }: { width?: number }) {
  const colors = useColors();
  const reduced = useReduceMotion();
  const turn = useLoopValue(!reduced, 1600);
  const unit = width / BOOK_BOX.width;
  const height = width * BOOK_RATIO;
  const ink = colors.text;
  const viewBox = `${BOOK_BOX.x} ${BOOK_BOX.y} ${BOOK_BOX.width} ${BOOK_BOX.height}`;
  return (
    <View
      style={{ width, height, transform: [{ rotate: TILT }] }}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Svg width={width} height={height} viewBox={viewBox} style={StyleSheet.absoluteFill}>
        <Rect
          x={68}
          y={30}
          width={64}
          height={88}
          rx={10}
          fill={colors.accent}
          stroke={ink}
          strokeWidth={2.4}
        />
        <Rect
          x={83}
          y={35}
          width={45}
          height={78}
          rx={4}
          fill={colors.bg}
          stroke={ink}
          strokeWidth={2}
        />
        <Path
          d="M90 52 h30 M90 64 h30 M90 76 h22"
          stroke={colors.textFaint}
          strokeWidth={2.4}
          strokeLinecap="round"
        />
        <Path
          d="M80 30 h-2 a10 10 0 0 0 -10 10 v68 a10 10 0 0 0 10 10 h2 z"
          fill={colors.bouquin}
          stroke={ink}
          strokeWidth={2.4}
        />
      </Svg>
      <Animated.View
        style={[
          styles.layer,
          {
            left: (COVER_BOX.x - BOOK_BOX.x) * unit,
            top: 0,
            transformOrigin: 'left center',
            transform: [
              {
                scaleX: turn.interpolate({
                  inputRange: [0, 0.15, 0.55, 0.7, 1],
                  outputRange: [1, 1, 0.14, 0.14, 1],
                }),
              },
            ],
          },
        ]}
      >
        <Svg
          width={COVER_BOX.width * unit}
          height={height}
          viewBox={`${COVER_BOX.x} ${BOOK_BOX.y} ${COVER_BOX.width} ${BOOK_BOX.height}`}
        >
          <Path
            d="M80 30 h42 a10 10 0 0 1 10 10 v68 a10 10 0 0 1 -10 10 h-42 z"
            fill={colors.bouquin}
            stroke={ink}
            strokeWidth={2.4}
          />
          <Face eyes="open" mouth="calm" stroke={2.4} />
        </Svg>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  layer: {
    position: 'absolute',
  },
});
