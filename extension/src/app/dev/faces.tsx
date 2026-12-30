// Developer tool: would keepers chosen by their faces agree with the user better than today's? (faceKeepers.ts)
// Reads this account's saved analysis and decisions; saves nothing and changes nothing in Google Photos.

import { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { GroupMember } from '../duplicates/rules';
import { accountLabel } from '../shared/jobView';
import { previewDataUrl } from '../shared/previews';
import { previewProblem } from '../shared/googleProblems';
import { useAccount } from '../ui/hooks';
import { facesText, STARTING_RULE, trial, trialLines, verdictKey, type Compared, type FaceRule, type Verdict } from './faceKeepers';
import { loadFaceTrial, type FaceTrialData } from './faceKeepersWork';

/** Groups on the page at first, and how many more each time: their previews come from Google Photos one by one. */
const AT_A_TIME = 10;

const RULE_FIELDS: { key: keyof FaceRule; label: string; step: number }[] = [
  { key: 'minCertainty', label: 'Least certainty of a face', step: 0.05 },
  { key: 'minSize', label: 'Least share of the photo', step: 0.001 },
  { key: 'lead', label: 'How much better its faces must be', step: 0.05 },
  { key: 'minSharpness', label: "Least share of today's keeper's sharpness", step: 0.05 },
];

const VERDICTS: { verdict: Verdict; label: string }[] = [
  { verdict: 'today', label: "Today's is better" },
  { verdict: 'equal', label: 'No difference' },
  { verdict: 'faces', label: 'Face pick is better' },
];

function Photo({ account, photo, title, note }: { account: string; photo: GroupMember; title: string; note: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    setSrc(null);
    setProblem(photo.thumbUrl === null ? 'In the trash: no preview' : null);
    if (photo.thumbUrl !== null) {
      void previewDataUrl(account, photo.thumbUrl, 512).then(
        (url) => { if (alive) setSrc(url); },
        (error: unknown) => { if (alive) setProblem(previewProblem('Duplicates', error)); },
      );
    }
    return () => { alive = false; };
  }, [account, photo.mediaKey, photo.thumbUrl]);
  return (
    <figure className="tile" style={{ width: 360 }}>
      <div className="tile-image" style={{ width: 360, height: 360 }}>{src ? <img src={src} alt="" /> : <span className="muted">{problem ?? 'Loading…'}</span>}</div>
      <figcaption><strong>{title}</strong><span>{note}</span></figcaption>
    </figure>
  );
}

function Pair({ account, compared, data, rule }: { account: string; compared: Compared; data: FaceTrialData; rule: FaceRule }) {
  const note = (m: GroupMember) => facesText(data.facts.get(m.mediaKey)!, rule);
  return (
    <div className="buttons">
      <Photo account={account} photo={compared.today} title="Today's pick" note={note(compared.today)} />
      <Photo account={account} photo={compared.byFaces} title="Face pick" note={note(compared.byFaces)} />
    </div>
  );
}

function FaceTrial() {
  const { answer } = useAccount();
  const account = new URLSearchParams(location.search).get('account') ?? answer?.account?.fingerprint ?? null;
  const [data, setData] = useState<FaceTrialData | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [rule, setRule] = useState(STARTING_RULE);
  const [verdicts, setVerdicts] = useState<ReadonlyMap<string, Verdict>>(new Map());
  const [shown, setShown] = useState(AT_A_TIME);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (account === null) return;
    void loadFaceTrial(account).then(setData, (error: unknown) => setProblem(error instanceof Error ? error.message : String(error)));
  }, [account]);

  const result = useMemo(() => (data ? trial(data.groups, data.decisions, data.facts, rule) : null), [data, rule]);
  const lines = result ? trialLines(result, rule, verdicts) : [];
  const judge = (c: Compared, verdict: Verdict) => {
    setVerdicts(new Map(verdicts).set(verdictKey(c), verdict));
    setCopied(false);
  };

  return (
    <main className="review calibration">
      <header>
        <h1>Photo Cleaner <span className="muted">/ faces (developer tool)</span></h1>
        <p className="account mono">{account ? accountLabel(account, answer?.account?.email ?? null) : 'No account yet: open Google Photos'}</p>
        <p className="muted">Compares the photo Duplicates keeps today with the one it would keep by its faces. It only reads: nothing is trashed or saved, and your answers go when the page closes.</p>
      </header>
      {problem && <p className="warn">{problem}</p>}
      {account && !data && !problem && <p className="muted">Working out the groups…</p>}
      {result && data && account && (
        <>
          <section className="card">
            <h2>Results</h2>
            <div className="report-lines">{lines.map((line) => <p key={line} className="mono">{line}</p>)}</div>
            <p className="muted">Your past picks lean towards today's, as it came already chosen. The groups below are the fairer test.</p>
            <div className="buttons">
              <button onClick={() => void navigator.clipboard.writeText(lines.join('\n')).then(() => setCopied(true), (error: unknown) => setProblem(String(error)))}>{copied ? 'Copied' : 'Copy results'}</button>
            </div>
          </section>
          <section className="card">
            <h2>The rule</h2>
            {RULE_FIELDS.map(({ key, label, step }) => (
              <label key={key}>{label} <input type="number" min={0} max={1} step={step} value={rule[key]} onChange={(e) => {
                const value = e.target.valueAsNumber;
                if (value >= 0 && value <= 1) setRule({ ...rule, [key]: value });
                setCopied(false);
              }} /></label>
            ))}
          </section>
          <section className="card">
            <h2>Still to review: which would you keep?</h2>
            {result.waiting.length === 0 && <p className="muted">The two picks never differ in the groups still to review.</p>}
            {result.waiting.slice(0, shown).map((c) => (
              <div key={verdictKey(c)}>
                <Pair account={account} compared={c} data={data} rule={rule} />
                <div className="buttons">
                  {VERDICTS.map(({ verdict, label }) => (
                    <button key={verdict} className={verdicts.get(verdictKey(c)) === verdict ? 'primary' : ''} aria-pressed={verdicts.get(verdictKey(c)) === verdict} onClick={() => judge(c, verdict)}>{label}</button>
                  ))}
                </div>
              </div>
            ))}
            {result.waiting.length > shown && <div className="buttons"><button onClick={() => setShown(shown + AT_A_TIME)}>Show more</button></div>}
          </section>
        </>
      )}
    </main>
  );
}

createRoot(document.getElementById('root')!).render(<FaceTrial />);
