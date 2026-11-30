import { StyleSheet, Text, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import { colors, fontSize, fontWeight } from '../theme/tokens';

type Props = {
  value: number;
  target: number | null;
  unit?: string;
  label: string;
  color: string;
  trackColor: string;
  size?: number;
};

export default function ProgressRing({
  value,
  target,
  unit = '',
  label,
  color,
  trackColor,
  size = 92,
}: Props) {
  const stroke = 9;
  const r = (size - stroke) / 2;
  const circumference = 2 * Math.PI * r;
  const progress = target ? Math.min(value / target, 1) : 0;
  const center = size / 2;

  return (
    <View style={styles.wrap}>
      <View style={{ width: size, height: size }}>
        <Svg width={size} height={size}>
          <Circle cx={center} cy={center} r={r} stroke={trackColor} strokeWidth={stroke} fill="none" />
          {progress > 0 && (
            <Circle
              cx={center}
              cy={center}
              r={r}
              stroke={color}
              strokeWidth={stroke}
              fill="none"
              strokeDasharray={`${circumference} ${circumference}`}
              strokeDashoffset={circumference * (1 - progress)}
              strokeLinecap="round"
              transform={`rotate(-90 ${center} ${center})`}
            />
          )}
        </Svg>
        <View style={styles.center}>
          <Text style={styles.value}>{Math.round(value).toLocaleString()}</Text>
          <Text style={styles.target}>
            / {target ? `${Math.round(target).toLocaleString()}${unit}` : '--'}
          </Text>
        </View>
      </View>
      <Text style={styles.label}>{label}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { alignItems: 'center' },
  center: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  value: { fontSize: fontSize.lg, fontWeight: fontWeight.bold, color: colors.heading },
  target: { fontSize: fontSize.xs, color: colors.textMuted, marginTop: 2 },
  label: { fontSize: fontSize.sm, color: colors.textMuted, marginTop: 8 },
});