// Concept: decouple the update rate from the render rate, and measure the difference. Synthetic updates go to a separate
// store and a grid of 300 cells, so the live dashboard is not affected. Batching can be switched off to see the cost.
import { memo, useEffect, useRef, useState } from 'react';
import { create, type StoreApi, type UseBoundStore } from 'zustand';
import { FLUSH_MS } from '../../live/event-buffer.ts';
import { PUBLIC_DEMO } from '../../public-demo.ts';
import { Segmented } from '../../ui/Segmented.tsx';

const CELLS = 300;
const TICK_MS = 10;
const MAX_RATE = 40_000;
type Grid = { values: number[] };
type GridStore = UseBoundStore<StoreApi<Grid>>;
type Result = { framesPerSecond: number; longestFrameMs: number; applied: number; cellRenders: number };
/** Counted while rendering, so it shows the work React really did. */
const renders = { count: 0 };

const createGrid = (): GridStore => create<Grid>()(() => ({ values: new Array<number>(CELLS).fill(0) }));

const Cell = memo(function Cell({ store, index }: { store: GridStore; index: number }) {
  const value = store((state) => state.values[index] ?? 0);
  renders.count += 1;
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
    let applied = 0;
    let queued = 0;
    let frames = 0;
    let longest = 0;
    let lastFrame = performance.now();
    let lastTick = lastFrame;
    let lastReport = lastFrame;

    const write = (changes: Map<number, number>, updates: number) => {
      applied += updates;
      store.setState(({ values }) => {
        const next = [...values];
        for (const [index, value] of changes) next[index] = value;
        return { values: next };
      });
    };
    // Without batching, each update is a separate task, the way separate messages from a stream arrive.
    // React would quietly merge updates made in a single task, which would hide the cost.
    const channel = new MessageChannel();
    channel.port1.onmessage = ({ data }: MessageEvent<number>) => {
      queued -= 1;
      write(new Map([[data, Math.random()]]), 1);
    };
    let batchedUpdates = 0;
    renders.count = 0;
    const produce = setInterval(() => {
      const now = performance.now();
      // Follows the clock, but never owes more than a tenth of a second, so a slow browser can still respond.
      owed = Math.min(rate / 10, owed + (rate * (now - lastTick)) / 1_000);
      lastTick = now;
      for (; owed >= 1; owed -= 1) {
        const index = Math.floor(Math.random() * CELLS);
        if (batched) {
          pending.set(index, Math.random());
          batchedUpdates += 1;
        } else if (queued < rate / 10) {
          queued += 1;
          channel.port2.postMessage(index);
        }
      }
    }, TICK_MS);
    const flush = setInterval(() => {
      if (pending.size === 0) return;
      const changes = pending;
      pending = new Map();
      write(changes, batchedUpdates);
      batchedUpdates = 0;
    }, FLUSH_MS);

    let handle = requestAnimationFrame(function frame(now) {
      frames += 1;
      longest = Math.max(longest, now - lastFrame);
      lastFrame = now;
      if (now - lastReport >= 1_000) {
        const seconds = (now - lastReport) / 1_000;
        setResult({ framesPerSecond: Math.round(frames / seconds), longestFrameMs: Math.round(longest), applied: Math.round(applied / seconds), cellRenders: Math.round(renders.count / seconds) });
        [frames, longest, applied, renders.count, lastReport] = [0, 0, 0, 0, now];
      }
      handle = requestAnimationFrame(frame);
    });
    return () => {
      clearInterval(produce);
      clearInterval(flush);
      channel.port1.close();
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
    ['Updates applied per second', result?.applied.toLocaleString()],
    ['Cell renders per second', result?.cellRenders.toLocaleString()],
  ] as const;
  return (
    <section className="card" aria-label="Render pressure">
      <h2 className="scenario-group">Render pressure</h2>
      <div className="pressure">
        <div className="pressure-controls">
          <p className="muted small">Synthetic updates in this browser only. Turn batching off to treat each update as a separate message, with its own render.{PUBLIC_DEMO && ' Unlike the rest of this page, these results are measured, on your computer.'}</p>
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
