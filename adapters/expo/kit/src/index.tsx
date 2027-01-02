// Shoot mode for an Expo or React Native app. See ../../README.md for how an app adopts it.
//
// The toolkit opens the app with a deep link, then tells it step by step what to show. The app shows it,
// says so, and holds still until the next step; the toolkit takes the picture in between. Time in a scene
// is the step's t, never the real clock, so the same step gives the same picture on any machine.
import {
  Component, createContext, useContext, useEffect, useRef, useState,
} from 'react';
import type { ComponentRef, ComponentType, ReactNode } from 'react';
import {
  Linking, PixelRatio, StatusBar, StyleSheet, View, useWindowDimensions,
} from 'react-native';
import { readLink } from './link';

type Box = { x: number; y: number; w: number; h: number };

// What the toolkit sends. Sizes and places are in pixels of the screen.
type Step = {
  step: number;
  // a new take starts the scene from nothing
  take: string;
  // null: draw the marker only
  scene: string | null;
  settings: Record<string, unknown>;
  interface: 'on' | 'off';
  t: number;
  // where to lay the scene out; null is the whole screen
  stage: Box | null;
  // a row of black and white squares that says in the picture itself which step it shows
  marker: { x: number; y: number; cell: number; bits: string } | null;
};
type Answer = { step: number; error?: string; stage?: Box; scenes?: string[] };

export type Shoot = {
  // true only while a scene is being shot
  active: boolean;
  interface: 'on' | 'off';
  // the size to lay out for, in points. Use this and not the window's.
  width: number;
  height: number;
  // true when the scene is drawn in a box smaller than the screen: treat safe-area insets as 0
  boxed: boolean;
  settings: Record<string, unknown>;
};

type Props = {
  // pass process.env.EXPO_PUBLIC_STORESHOOT === '1', written out in the app's own code
  enabled: boolean;
  scenes: Record<string, ComponentType>;
  children: ReactNode;
};

const SURROUND = '#ff00ff';
// screen refreshes to let pass after a change is committed; the marker in the picture is the real proof
const SETTLE_FRAMES = 2;

const ShootContext = createContext<Omit<Shoot, 'width' | 'height'> & { size: Box | null } | null>(null);
const ClockContext = createContext<number | null>(null);
const HoldContext = createContext<{ current: number } | null>(null);

// Around the whole app. Without the flag it is not there at all.
export function StoreShoot({ enabled, scenes, children }: Props) {
  return enabled ? <ShootMode scenes={scenes}>{children}</ShootMode> : <>{children}</>;
}

export function useShoot(): Shoot {
  const shoot = useContext(ShootContext);
  const window = useWindowDimensions();
  if (!shoot) {
    return { active: false, interface: 'on', boxed: false, settings: {}, width: window.width, height: window.height };
  }
  const { size, ...rest } = shoot;
  return { ...rest, width: size?.w ?? window.width, height: size?.h ?? window.height };
}

// Seconds since the scene began: the fixed time while shooting, the real time otherwise.
export function useShootClock(): number {
  const fixed = useContext(ClockContext);
  const [now, setNow] = useState(0);
  const real = fixed === null;
  useEffect(() => {
    if (!real) return undefined;
    let from: number | null = null;
    let id = requestAnimationFrame(function tick(at: number) {
      from ??= at;
      setNow((at - from) / 1000);
      id = requestAnimationFrame(tick);
    });
    return () => cancelAnimationFrame(id);
  }, [real]);
  return fixed ?? now;
}

// Keeps the picture waiting while busy is true: a picture, a font or data that is still loading.
export function useShootHold(busy: boolean): void {
  const holds = useContext(HoldContext);
  useEffect(() => {
    if (!holds || !busy) return undefined;
    holds.current += 1;
    return () => { holds.current -= 1; };
  }, [holds, busy]);
}

function ShootMode({ scenes, children }: Omit<Props, 'enabled'>) {
  const [step, setStep] = useState<Step | null>(null);
  const shown = useRef<((answer: Answer) => void) | null>(null);
  const names = useRef(Object.keys(scenes));

  useEffect(() => {
    let latest = 0;
    let busy: string | null = null;
    const open = async (url: string | null) => {
      const link = readLink(url);
      // the link that started the app can arrive twice
      if (!link || (link.control && link.control === busy)) return;
      busy = link.control;
      latest += 1;
      const mine = latest;
      if (!link.control) {
        setStep({ ...link, step: 0, take: `link ${mine}`, stage: null, marker: null });
        return;
      }
      let answer: Answer = { step: 0, scenes: names.current };
      // a failed request ends the loop: the toolkit notices the silence and opens the app again
      while (mine === latest) {
        const reply = await fetch(link.control, { method: 'POST', body: JSON.stringify(answer) });
        const next = await reply.json() as Step | { done: true };
        if ('done' in next || mine !== latest) return;
        answer = await new Promise<Answer>((resolve) => {
          shown.current = resolve;
          setStep(next);
        });
      }
    };
    const go = (url?: string | null) => { open(url ?? null).catch(() => { busy = null; }); };
    Linking.getInitialURL().then(go, () => {});
    const listener = Linking.addEventListener('url', ({ url }) => go(url));
    return () => {
      latest = -1;
      listener.remove();
    };
  }, []);

  if (!step) return <>{children}</>;
  return <StepView step={step} scenes={scenes} onShown={(answer) => shown.current?.(answer)} />;
}

function StepView({ step, scenes, onShown }: {
  step: Step; scenes: Record<string, ComponentType>; onShown: (answer: Answer) => void;
}) {
  const holds = useRef(0);
  const stage = useRef<ComponentRef<typeof View>>(null);
  const answer = useRef(onShown);
  answer.current = onShown;
  const ratio = PixelRatio.get();
  const size = step.stage && inPoints(step.stage, ratio);
  const Scene = step.scene !== null && Object.hasOwn(scenes, step.scene) ? scenes[step.scene] : null;
  const unknown = step.scene !== null && !Scene;

  useEffect(() => {
    if (unknown) {
      answer.current({ step: step.step, error: `the app has no scene "${step.scene}"` });
      return undefined;
    }
    let quiet = 0;
    let id = requestAnimationFrame(function look() {
      quiet = holds.current > 0 ? 0 : quiet + 1;
      if (quiet <= SETTLE_FRAMES) {
        id = requestAnimationFrame(look);
        return;
      }
      stage.current?.measureInWindow((x, y, w, h) => {
        answer.current({ step: step.step, stage: inPixels({ x, y, w, h }, ratio) });
      });
    });
    return () => cancelAnimationFrame(id);
  }, [step, unknown, ratio]);

  const boxed = size !== null;
  return (
    <View style={[styles.screen, (boxed || !Scene) && styles.surround]}>
      <StatusBar hidden={boxed || !Scene} />
      <View
        ref={stage}
        collapsable={false}
        style={size ? [styles.stage, { left: size.x, top: size.y, width: size.w, height: size.h }] : styles.screen}
      >
        {Scene && (
          <HoldContext.Provider value={holds}>
            <ShootContext.Provider value={{ active: true, interface: step.interface, boxed, settings: step.settings, size }}>
              <ClockContext.Provider value={step.t}>
                <Catch key={step.take} onError={(error) => answer.current({ step: step.step, error })}>
                  <Scene />
                </Catch>
              </ClockContext.Provider>
            </ShootContext.Provider>
          </HoldContext.Provider>
        )}
      </View>
      {step.marker && <Marker {...step.marker} ratio={ratio} />}
    </View>
  );
}

function Marker({ x, y, cell, bits, ratio }: NonNullable<Step['marker']> & { ratio: number }) {
  return (
    <>
      {[...bits].map((bit, i) => (
        <View
          key={i}
          style={{
            position: 'absolute',
            left: (x + i * cell) / ratio,
            top: y / ratio,
            width: cell / ratio,
            height: cell / ratio,
            backgroundColor: bit === '1' ? '#ffffff' : '#000000',
          }}
        />
      ))}
    </>
  );
}

// A scene that throws is one failed picture, not the end of the shoot.
class Catch extends Component<{ children: ReactNode; onError: (message: string) => void }, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidCatch(error: unknown) {
    this.props.onError(`the scene threw: ${error instanceof Error ? error.message : String(error)}`);
  }

  override render() {
    return this.state.failed ? null : this.props.children;
  }
}

const inPoints = (b: Box, ratio: number): Box => ({ x: b.x / ratio, y: b.y / ratio, w: b.w / ratio, h: b.h / ratio });
const inPixels = (b: Box, ratio: number): Box => ({
  x: Math.round(b.x * ratio), y: Math.round(b.y * ratio), w: Math.round(b.w * ratio), h: Math.round(b.h * ratio),
});

const styles = StyleSheet.create({
  screen: { flex: 1 },
  surround: { backgroundColor: SURROUND },
  stage: { position: 'absolute', overflow: 'hidden' },
});
