import { useEffect, useState } from 'react';
import { Animated, Easing, StyleSheet } from 'react-native';

import { useReduceMotion } from '@/hooks/use-reduce-motion';
import { strings } from '@/strings';
import { spacing, typography, useColors } from '@/theme';

import { Bouquin } from './bouquin';

/** Same size as the native splash image (160 pt wide), so Bouquin does not jump when it takes over. */
const SPLASH_BOUQUIN = 240;

/**
 * The welcome, once per launch: it covers the app right after the native splash, with Bouquin in
 * the same place. Bouquin hops, breaks into a smile, the name appears, then the whole thing fades
 * into the app. About a second and a half; skipped with "Reduce Motion".
 */
export function Hello({ onDone }: { onDone: () => void }) {
  const colors = useColors();
  const reduced = useReduceMotion();
  const [smiling, setSmiling] = useState(false);
  const [hop] = useState(() => new Animated.Value(0));
  const [name] = useState(() => new Animated.Value(0));
  const [fade] = useState(() => new Animated.Value(1));

  useEffect(() => {
    if (reduced) {
      onDone();
      return;
    }
    const smile = setTimeout(() => setSmiling(true), 380);
    const animation = Animated.sequence([
      Animated.timing(hop, {
        toValue: 1,
        duration: 520,
        easing: Easing.linear,
        useNativeDriver: true,
      }),
      Animated.timing(name, {
        toValue: 1,
        duration: 320,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.delay(420),
      Animated.timing(fade, { toValue: 0, duration: 260, useNativeDriver: true }),
    ]);
    animation.start(({ finished }) => {
      if (finished) onDone();
    });
    return () => {
      clearTimeout(smile);
      animation.stop();
    };
  }, [reduced, hop, name, fade, onDone]);

  if (reduced) return null;

  return (
    <Animated.View
      style={[styles.cover, { backgroundColor: colors.bg, opacity: fade }]}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
    >
      <Animated.View
        style={{
          transform: [
            {
              translateY: hop.interpolate({
                inputRange: [0, 0.4, 0.75, 1],
                outputRange: [0, -22, 0, 0],
              }),
            },
            {
              scale: hop.interpolate({
                inputRange: [0, 0.4, 0.75, 0.88, 1],
                outputRange: [1, 1.06, 0.96, 1.02, 1],
              }),
            },
          ],
        }}
      >
        <Bouquin size={SPLASH_BOUQUIN} move="still" mouth={smiling ? 'happy' : 'calm'} />
      </Animated.View>
      <Animated.Text
        allowFontScaling={false}
        style={[
          typography.display,
          styles.name,
          {
            color: colors.text,
            opacity: name,
            transform: [
              { translateY: name.interpolate({ inputRange: [0, 1], outputRange: [10, 0] }) },
            ],
          },
        ]}
      >
        {strings.auth.title}
      </Animated.Text>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  cover: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  name: {
    position: 'absolute',
    top: '50%',
    marginTop: SPLASH_BOUQUIN * 0.375 + spacing.lg,
  },
});
