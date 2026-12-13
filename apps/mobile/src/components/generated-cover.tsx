import { useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';

import { COVER_BOX, coverDesign } from '@/lib/cover-design';
import { fonts } from '@/theme';

type Props = {
  title: string;
  author?: string | null;
  width: number;
  height: number;
};

/**
 * The cover of a book that has none: a pattern on a cloth colour, the title and the author. Same
 * book, same cover (see `coverDesign`).
 */
export function GeneratedCover({ title, author, width, height }: Props) {
  const design = useMemo(() => coverDesign(title, author), [title, author]);
  const scale = width / COVER_BOX.width;
  const { text } = design;
  const pad = 7 * scale;
  const titleSize = Math.max(5, width * 0.125);
  const authorSize = Math.max(4, width * 0.07);
  const textAlign = text.align;
  const justifyContent =
    text.justify === 'start' ? 'flex-start' : text.justify === 'end' ? 'flex-end' : 'center';

  return (
    <View style={{ width, height }} accessible={false}>
      <Svg
        width={width}
        height={height}
        viewBox={`0 0 ${COVER_BOX.width} ${COVER_BOX.height}`}
        preserveAspectRatio="none"
      >
        <Rect
          x={0}
          y={0}
          width={COVER_BOX.width}
          height={COVER_BOX.height}
          fill={design.palette.bg}
        />
        {design.shapes.map((shape, i) => (
          <Path
            key={i}
            d={shape.d}
            fill={shape.fill ?? 'none'}
            stroke={shape.stroke}
            strokeWidth={shape.strokeWidth}
          />
        ))}
      </Svg>
      <View
        style={[
          styles.text,
          {
            left: text.x * scale,
            top: text.y * scale,
            width: text.width * scale,
            height: text.height * scale,
            padding: pad,
            justifyContent,
            gap: titleSize * 0.35,
          },
        ]}
      >
        <Text
          style={{
            fontFamily: fonts.display,
            fontSize: titleSize,
            lineHeight: titleSize * 1.08,
            letterSpacing: -titleSize * 0.02,
            color: text.color,
            textAlign,
          }}
          numberOfLines={4}
          adjustsFontSizeToFit
          minimumFontScale={0.55}
          allowFontScaling={false}
        >
          {title}
        </Text>
        {author ? (
          <Text
            style={{
              fontFamily: fonts.bodySemi,
              fontSize: authorSize,
              lineHeight: authorSize * 1.25,
              letterSpacing: authorSize * 0.06,
              textTransform: 'uppercase',
              color: text.color,
              textAlign,
            }}
            numberOfLines={2}
            allowFontScaling={false}
          >
            {author}
          </Text>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  text: {
    position: 'absolute',
    overflow: 'hidden',
  },
});
