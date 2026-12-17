import { stemRoles } from "../lib/masteringClient.mjs";
import { Icon } from "./Artwork";

const panLabel = value => !value ? "Center" : Math.round(Math.abs(value) * 100) + (value < 0 ? " L" : " R");
const trimLabel = value => (value > 0 ? "+" : "") + value + " dB";

export function Slider({ label, name, min, max, step, value, text, change, disabled }) {
  return (
    <label className="mixControl">
      <span>{label} <output>{text}</output></span>
      <input type="range" min={min} max={max} step={step} value={value} disabled={disabled}
        aria-label={name} aria-valuetext={text} onChange={event => change(Number(event.target.value))} />
    </label>
  );
}

export default function StemRack({ stems, results, disabled, change }) {
  const edit = (index, patch) => change(stems.map((s, i) => i === index ? { ...s, ...patch } : s));
  return (
    <ol aria-label="Mix stems" className="stems">
      {stems.map(({ file, role, gainTrimDb, pan }, i) => {
        const result = results?.[i];
        const name = file.name;
        return (
          <li key={i}>
            <div className="stemHeading">
              <span>{String(i + 1).padStart(2, "0")}</span>
              <strong title={name}>{name}</strong>
              <select value={role} disabled={disabled} aria-label={"Role for " + name}
                onChange={e => edit(i, { role: e.target.value })}>
                {Object.entries(stemRoles).map(([id, text]) => <option key={id} value={id}>{text}</option>)}
              </select>
              <button className="textBtn" aria-label={"Remove " + name} disabled={disabled}
                onClick={() => change(stems.filter((_, n) => i !== n))}><Icon name="close" /></button>
            </div>
            <div className="stemControls">
              <Slider label="Trim" name={"Trim for " + name} min={-12} max={12} step={0.5}
                value={gainTrimDb} text={trimLabel(gainTrimDb)} disabled={disabled}
                change={value => edit(i, { gainTrimDb: value })} />
              <Slider label="Pan" name={"Pan for " + name} min={-1} max={1} step={0.05}
                value={pan} text={panLabel(pan)} disabled={disabled} change={value => edit(i, { pan: value })} />
            </div>
            {result && <p>{result.silent ? "Skipped · Silent stem" :
              <>Applied {stemRoles[result.role]} · Detected {stemRoles[result.detectedRole]} · Score {Math.round(result.confidence * 100)}/100</>}</p>}
          </li>
        );
      })}
    </ol>
  );
}

export function QuoteCard({ quote }) {
  const { maxCredits, benchmarkMs, benchmarkCredits, balance } = quote;
  return (
    <div className="mixQuote" role="status">
      <div className="between"><h3>Maximum charge</h3><strong>{maxCredits} {maxCredits === 1 ? "credit" : "credits"}</strong></div>
      <p>{benchmarkCredits} credits per {(benchmarkMs / 1000).toFixed(3)} processing seconds.
        We reserve the maximum when you confirm. You pay for measured processing time, rounded to 0.01 credit with a 0.01 minimum.</p>
      <p>Unused credits return to your balance. Failed mixes receive a full refund.</p>
      {Number.isFinite(balance) && <p className={balance < maxCredits ? "low" : ""}>
        {balance} credits available{balance < maxCredits && " · Add credits and refresh the quote."}
      </p>}
    </div>
  );
}
