// Concept: an operations page for controlled experiments. Buttons ask the server to run a named scenario and
// the page shows what the server reports, so it never claims a result it did not measure.
import type { LabRun, LabState, StartScenario } from '@pulse/contracts';
import { useLabState, useRestoreLab, useStartScenario, useStartService } from '../../api/queries.ts';
import { PUBLIC_DEMO } from '../../public-demo.ts';
import { formatClock, formatDuration, useNow } from '../../ui/format.ts';
import { linkTo } from '../../ui/router.ts';
import { LabCharts } from './LabCharts.tsx';
import { RenderPressure } from './RenderPressure.tsx';
import { SCENARIO_GROUPS, SCENARIO_TITLES, type ScenarioInfo } from './scenarios.ts';

export function LabPage() {
  const lab = useLabState();
  const start = useStartScenario();
  const startService = useStartService();
  const restore = useRestoreLab();
  const now = useNow();
  if (!lab.data) return <main className="page"><p className="empty">{lab.isError ? `The Lab is not available. ${lab.error.message}.` : 'Loading…'}</p></main>;

  const { containers, runs, restoreAt, points, simulatedDelay } = lab.data;
  const running = runs.find((run) => run.status === 'running');
  const error = start.error ?? startService.error ?? restore.error;
  const busy = Boolean(running) || start.isPending || startService.isPending || restore.isPending;
  return (
    <main className="page lab-page">
      {PUBLIC_DEMO && <SimulationNotice />}
      <div className="page-title">
        <h1>Engineering Lab</h1>
        <Containers containers={containers} />
        <span className="push-right">
          {restoreAt && <span className="muted numeric">Restores itself in {formatDuration(restoreAt - now)} </span>}
          <button type="button" className="button" disabled={restore.isPending} onClick={() => restore.mutate()}>Restore everything</button>
        </span>
      </div>
      {error && <p className="form-error" role="alert">{error.message}.</p>}
      <div className="lab-layout">
        <div className="lab-side">
          {SCENARIO_GROUPS.map((group) => (
            <section key={group.title} className="card" aria-label={group.title}>
              <h2 className="scenario-group">{group.title}</h2>
              {group.items.map((item) => (
                <Scenario key={item.scenario} info={item} containers={containers} busy={busy} running={running?.scenario === item.scenario}
                  onStart={(body) => start.mutate(body)} onStartService={(service) => startService.mutate(service)} />
              ))}
            </section>
          ))}
        </div>
        <div className="lab-main">
          <Runs runs={runs} now={now} />
          <LabCharts points={points} runs={runs} simulatedDelay={simulatedDelay} />
          <RenderPressure />
        </div>
      </div>
    </main>
  );
}

/** Stays in view while scrolling, so no chart can be read, or captured, without its label. */
function SimulationNotice() {
  return (
    <p className="simulation-notice" role="note">
      <strong>Demo simulated data</strong>
      <span>For illustration only. Nothing on this server is stopped or put under load. See the local demo for actual conditions.</span>
    </p>
  );
}

function Containers({ containers }: Pick<LabState, 'containers'>) {
  const shown = containers.filter((item) => item.service !== 'migrate');
  return (
    <ul className="containers" aria-label="Containers">
      {shown.map((item) => (
        <li key={item.name} className={item.running ? '' : 'is-stopped'}>
          <span className="container-dot" aria-hidden="true" />{item.name.replace(/-1$/, item.service === 'api' ? '-1' : '')}{!item.running && ' stopped'}
        </li>
      ))}
    </ul>
  );
}

type ScenarioProps = Pick<LabState, 'containers'> & {
  info: ScenarioInfo;
  busy: boolean;
  running: boolean;
  onStart: (body: StartScenario) => void;
  onStartService: (service: NonNullable<ScenarioInfo['stops']>) => void;
};

function Scenario({ info, containers, busy, running, onStart, onStartService }: ScenarioProps) {
  const { scenario, stops } = info;
  const isStopped = stops !== undefined && containers.some((item) => item.service === stops && !item.running);
  return (
    <div className="scenario">
      <div>
        <h3>{info.title}</h3>
        <p className="muted small">{info.expect}</p>
      </div>
      {scenario === 'dashboard_stampede' ? (
        <span className="scenario-actions">
          <button type="button" className="button" disabled={busy} onClick={() => onStart({ scenario, protection: false })}>Protection off</button>
          <button type="button" className="button" disabled={busy} onClick={() => onStart({ scenario, protection: true })}>Protection on</button>
        </span>
      ) : isStopped ? (
        <button type="button" className="button button-start" disabled={busy} onClick={() => onStartService(stops)}>Start</button>
      ) : (
        <button type="button" className="button" disabled={busy} onClick={() => onStart({ scenario })}>{running ? 'Running' : stops ? 'Stop' : 'Run'}</button>
      )}
    </div>
  );
}

function Runs({ runs, now }: { runs: LabRun[]; now: number }) {
  const loads = runs.filter((run) => run.scenario === 'dashboard_stampede' && run.load).slice(0, 4);
  const milliseconds = (value: number | null) => (value === null ? 'None' : `${value.toLocaleString()} ms`);
  return (
    <>
      <section className="card" aria-label="Runs">
        <h2 className="scenario-group">{PUBLIC_DEMO ? 'Simulated results' : 'Results'}</h2>
        {runs.length === 0 && <p className="empty">{PUBLIC_DEMO ? 'Choose a scenario to see how the system would respond.' : 'Choose a scenario. Open the fleet page in a second window to watch its effect.'}</p>}
        <ol className="runs">
          {runs.slice(0, 5).map((run) => (
            <li key={run.id}>
              <span className="run-number numeric">{run.id}</span>
              <span className="muted numeric">{formatClock(run.startedAt)}</span>
              <strong>{SCENARIO_TITLES[run.scenario]}</strong>
              <span className={run.status === 'failed' ? 'form-error' : ''}>
                {run.summary}{run.status === 'running' && <span className="muted numeric"> ({formatDuration(now - run.startedAt)})</span>}
                {run.machineId && <> <a {...linkTo(`/machines/${run.machineId}`)}>Open machine</a></>}
              </span>
            </li>
          ))}
        </ol>
      </section>
      {loads.length > 0 && (
        <section className="card table-scroll" aria-label="Stampede comparison">
          <h2 className="scenario-group">{PUBLIC_DEMO ? 'Simulated stampede comparison' : 'Stampede comparison'}</h2>
          <table className="plain-table">
            <thead>
              <tr><th>Protection</th><th className="number">Requests</th><th className="number">Per second</th><th className="number">Database queries</th><th className="number">p50</th><th className="number">p95</th><th className="number">p99</th><th className="number">Failed</th></tr>
            </thead>
            <tbody>
              {loads.map(({ id, load }) => load && (
                <tr key={id}>
                  <td>{load.protection ? 'On' : 'Off'}</td>
                  <td className="number numeric">{load.requests.toLocaleString()}</td>
                  <td className="number numeric">{load.requestsPerSecond.toLocaleString()}</td>
                  <td className="number numeric">{load.historyQueries.toLocaleString()}</td>
                  <td className="number numeric">{milliseconds(load.p50)}</td>
                  <td className="number numeric">{milliseconds(load.p95)}</td>
                  <td className="number numeric">{milliseconds(load.p99)}</td>
                  <td className="number numeric">{(load.failed + load.refused).toLocaleString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </>
  );
}
