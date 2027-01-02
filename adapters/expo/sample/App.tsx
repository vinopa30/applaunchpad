// A few drawn shapes, enough to see whether size, time and the interface switch are right.
import { StyleSheet, Text, View } from 'react-native';
import { StoreShoot, useShoot, useShootClock } from 'storeshoot-kit';

const COLOURS = ['#ffd54a', '#ef6c57', '#5ec8d8', '#8fd16a', '#c79bf2'];

// Balls that circle the middle, once every four seconds.
function Orbit() {
  const { width, height, interface: shown, settings } = useShoot();
  const t = useShootClock();
  const balls = typeof settings.balls === 'number' ? settings.balls : 5;
  const unit = Math.min(width, height) / 10;
  return (
    <View style={[styles.fill, { backgroundColor: '#14382c' }]}>
      {Array.from({ length: balls }, (_, i) => {
        const angle = (i / balls + t / 4) * Math.PI * 2;
        return (
          <Ball
            key={i}
            x={width / 2 + Math.cos(angle) * unit * 3}
            y={height / 2 + Math.sin(angle) * unit * 3}
            size={unit * 1.6}
            colour={COLOURS[i % COLOURS.length]}
          />
        );
      })}
      {shown === 'on' && <Interface title="Orbit" value={`${t.toFixed(2)} s`} />}
    </View>
  );
}

// A row of bars going up and down.
function Wave() {
  const { width, height, interface: shown } = useShoot();
  const t = useShootClock();
  const bars = 9;
  const step = width / bars;
  return (
    <View style={[styles.fill, { backgroundColor: '#1c2a4a' }]}>
      {Array.from({ length: bars }, (_, i) => {
        const tall = height * (0.3 + 0.15 * Math.sin(t * Math.PI + i * 0.7));
        return (
          <View
            key={i}
            style={{
              position: 'absolute',
              left: i * step + step * 0.15,
              top: height / 2 - tall / 2,
              width: step * 0.7,
              height: tall,
              borderRadius: step * 0.35,
              backgroundColor: COLOURS[i % COLOURS.length],
            }}
          />
        );
      })}
      {shown === 'on' && <Interface title="Wave" value={`${t.toFixed(2)} s`} />}
    </View>
  );
}

// One shape close up, for the icon.
function Gem() {
  const { width, height } = useShoot();
  const size = Math.min(width, height) * 0.5;
  return (
    <View style={[styles.fill, { backgroundColor: '#ffd54a' }]}>
      <View
        style={{
          position: 'absolute',
          left: (width - size) / 2,
          top: (height - size) / 2,
          width: size,
          height: size,
          borderRadius: size * 0.12,
          backgroundColor: '#14382c',
          transform: [{ rotate: '45deg' }],
        }}
      />
    </View>
  );
}

function Ball({ x, y, size, colour }: { x: number; y: number; size: number; colour: string }) {
  return (
    <View
      style={{
        position: 'absolute',
        left: x - size / 2,
        top: y - size / 2,
        width: size,
        height: size,
        borderRadius: size / 2,
        backgroundColor: colour,
      }}
    />
  );
}

function Interface({ title, value }: { title: string; value: string }) {
  const { boxed } = useShoot();
  return (
    <>
      <View style={[styles.bar, { top: 0, paddingTop: boxed ? 12 : 64 }]}>
        <Text style={styles.text}>{title}</Text>
        <Text style={styles.text}>{value}</Text>
      </View>
      <View style={[styles.bar, { bottom: 0, paddingBottom: boxed ? 12 : 40 }]}>
        {['Build', 'Shop', 'Map'].map((name) => (
          <View key={name} style={styles.button}><Text style={styles.label}>{name}</Text></View>
        ))}
      </View>
    </>
  );
}

const scenes = { orbit: Orbit, wave: Wave, gem: Gem };

export default function App() {
  return (
    <StoreShoot enabled={process.env.EXPO_PUBLIC_STORESHOOT === '1'} scenes={scenes}>
      <Orbit />
    </StoreShoot>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1, overflow: 'hidden' },
  bar: {
    position: 'absolute',
    left: 0,
    right: 0,
    padding: 12,
    flexDirection: 'row',
    justifyContent: 'space-between',
    backgroundColor: '#111111cc',
  },
  text: { color: '#ffffff', fontSize: 20, fontWeight: '600' },
  button: { backgroundColor: '#f4f4f4', borderRadius: 10, paddingVertical: 10, paddingHorizontal: 22 },
  label: { color: '#111111', fontSize: 17, fontWeight: '600' },
});
