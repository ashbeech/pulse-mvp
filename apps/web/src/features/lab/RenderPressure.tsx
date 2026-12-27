// Concept: decouple the update rate from the render rate, and measure the difference. Synthetic updates go to a separate
// store and a grid of 300 cells, so the live dashboard is not affected. Batching can be switched off to see the cost.
import { memo, useEffect, useRef, useState } from 'react';
import { create, type StoreApi, type UseBoundStore } from 'zustand';
import { FLUSH_MS } from '../../live/event-buffer.ts';
import { Segmented } from '../../ui/Segmented.tsx';

const CELLS = 300;
const TICK_MS = 10;
const MAX_RATE = 40_000;
type Grid = { values: number[] };
type GridStore = UseBoundStore<StoreApi<Grid>>;
type Result = { framesPerSecond: number; longestFrameMs: number; storeUpdates: number };

const createGrid = (): GridStore => create<Grid>()(() => ({ values: new Array<number>(CELLS).fill(0) }));

const Cell = memo(function Cell({ store, index }: { store: GridStore; index: number }) {
  const value = store((state) => state.values[index] ?? 0);
  return <span className="pressure-cell" style={{ opacity: 0.15 + value * 0.85 }} />;
});

/** Sends `rate` updates per second and measures real frames with requestAnimationFrame. */
function usePressure(store: GridStore, rate: number, batched: boolean): Result | null {
  const [result, setResult] = useState<Result | null>(null);
  useEffect(() => {
    setResult(null);
    if (rate === 0) return;
    let pending = new Map<number, number>();
    let owed = 0;
    let updates = 0;
    let frames = 0;
    let longest = 0;
    let lastFrame = performance.now();
    let lastTick = lastFrame;
    let lastReport = lastFrame;

    const write = (changes: Map<number, number>) => {
      updates += 1;
      store.setState(({ values }) => {
        const next = [...values];
        for (const [index, value] of changes) next[index] = value;
        return { values: next };
      });
    };
    const produce = setInterval(() => {
      const now = performance.now();
      // Follows the clock, but never owes more than a tenth of a second, so a slow browser can still respond.
      owed = Math.min(rate / 10, owed + (rate * (now - lastTick)) / 1_000);
      lastTick = now;
      for (; owed >= 1; owed -= 1) {
        const index = Math.floor(Math.random() * CELLS);
        if (batched) pending.set(index, Math.random());
        else write(new Map([[index, Math.random()]]));
      }
    }, TICK_MS);
    const flush = setInterval(() => {
      if (pending.size === 0) return;
      const changes = pending;
      pending = new Map();
      write(changes);
    }, FLUSH_MS);

    let handle = requestAnimationFrame(function frame(now) {
      frames += 1;
      longest = Math.max(longest, now - lastFrame);
      lastFrame = now;
      if (now - lastReport >= 1_000) {
        const seconds = (now - lastReport) / 1_000;
        setResult({ framesPerSecond: Math.round(frames / seconds), longestFrameMs: Math.round(longest), storeUpdates: Math.round(updates / seconds) });
        [frames, longest, updates, lastReport] = [0, 0, 0, now];
      }
      handle = requestAnimationFrame(frame);
    });
    return () => {
      clearInterval(produce);
      clearInterval(flush);
      cancelAnimationFrame(handle);
    };
  }, [store, rate, batched]);
  return result;
}

export function RenderPressure() {
  const store = useRef<GridStore>(null);
  store.current ??= createGrid();
  const [rate, setRate] = useState(0);
  const [batching, setBatching] = useState<'on' | 'off'>('on');
  const result = usePressure(store.current, rate, batching === 'on');
  const facts = [
    ['Frames per second', result?.framesPerSecond.toLocaleString()],
    ['Longest frame', result && `${result.longestFrameMs.toLocaleString()} ms`],
    ['Store updates per second', result?.storeUpdates.toLocaleString()],
  ] as const;
  return (
    <section className="card" aria-label="Render pressure">
      <h2 className="scenario-group">Render pressure</h2>
      <div className="pressure">
        <div className="pressure-controls">
          <p className="muted small">Synthetic updates in this browser only. Turn batching off to see each update become its own render.</p>
          <label>
            <span>Updates per second <strong className="numeric">{rate.toLocaleString()}</strong></span>
            <input type="range" min={0} max={MAX_RATE} step={1_000} value={rate} onChange={(event) => setRate(Number(event.target.value))} />
          </label>
          <Segmented label="Batching" value={batching} onChange={setBatching} options={[{ value: 'on', label: `Batch every ${FLUSH_MS} ms` }, { value: 'off', label: 'No batching' }]} />
        </div>
        <dl className="facts">{facts.map(([label, value]) => <div key={label}><dt>{label}</dt><dd className="numeric">{value ?? 'Not running'}</dd></div>)}</dl>
        <div className="pressure-grid" aria-hidden="true">
          {Array.from({ length: CELLS }, (_, index) => <Cell key={index} store={store.current!} index={index} />)}
        </div>
      </div>
    </section>
  );
}
