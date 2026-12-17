"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { useDropzone } from "react-dropzone";
import { Icon, Record } from "./Artwork";
import Player from "./Player";
import StemRack, { QuoteCard, Slider } from "./StemRack";
import {
  CLASSIC, CHOSEN, MIX, capabilities, extensions, fileProblem, followJob, modes, probeClassic, startJob,
  quoteMix, stemProblem, submitMix,
} from "../lib/masteringClient.mjs";

const engines = [
  { id: CLASSIC, name: "Classic", description: "5 intensities · MP3 & WAV", cost: 1, icon: "classic" },
  { id: CHOSEN, name: "Chosen Master", description: "Single master · 24-bit WAV", cost: 2, icon: "native" },
  { id: MIX, name: "Chosen Mix", description: "2–12 stems · Stereo WAV", icon: "mix" },
];
const descriptions = {
  process: "Balanced compression and a bright top end.",
  warm: "More low-end weight with a softer top end.",
  lite: "Lighter compression for a more open mix.",
};
const phases = {
  quoting: "Calculating quote", quoted: "Quote ready",
  signing: "Preparing upload", uploading: "Uploading", submitting: "Submitting job",
  processing: "Mastering your track", checking: "Checking delivery", ready: "Master ready",
  paused: "Checking paused", failed: "Couldn’t finish", partial: "More levels on the way",
};

export default function Studio() {
  const [access, setAccess] = useState(null);
  const [engine, setEngine] = useState(CLASSIC);
  const [mode, setMode] = useState("process");
  const [source, setSource] = useState(null);
  const [stems, setStems] = useState([]);
  const [mixTitle, setMixTitle] = useState("");
  const [amountPercent, setAmountPercent] = useState(18);
  const uploads = useRef(new WeakMap());
  const [title, setTitle] = useState("");
  const [run, setRun] = useState({});
  const [levels, setLevels] = useState([]);
  const [playing, setPlaying] = useState(false);
  const [notice, setNotice] = useState("");
  const work = useRef(null);
  const lookup = useRef(null);
  const { phase, job, error, quote } = run;
  const mix = engine === MIX;
  const native = engine === CHOSEN;
  const busy = ["signing", "uploading", "quoting", "submitting", "processing", "partial", "checking"].includes(phase);
  const file = source?.file;
  const problem = mix ? stemProblem(stems) : fileProblem(file, engine);
  const enough = mix ? stems.length >= 2 : Boolean(file);
  const low = quote && quote.balance < quote.maxCredits;
  const locked = busy || (job?.engine === MIX && phase === "paused");
  const missingKey = access?.configured === false;
  const unavailable = mix ? !access?.mix : native && !access?.native;
  const price = mix ? (quote && !low ? "Max " + quote.maxCredits + (quote.maxCredits === 1 ? " credit" : " credits") : "Free quote") : native ? "2 credits" : "1 credit";
  const checkService = useCallback(() => {
    lookup.current?.abort();
    const controller = new AbortController();
    lookup.current = controller;
    capabilities(controller.signal).then(result => {
      if (!controller.signal.aborted) setAccess(result);
    }).catch(() => {
      if (!controller.signal.aborted) setAccess({ configured: true, native: false, offline: true });
    });
  }, []);

  useEffect(() => {
    checkService();
    return () => { lookup.current?.abort(); work.current?.abort(); };
  }, [checkService]);
  useEffect(() => () => {
    if (source) URL.revokeObjectURL(source.url);
  }, [source]);

  const select = useCallback(next => {
    work.current?.abort();
    work.current = null;
    setPlaying(false);
    setSource(next ? { file: next, url: URL.createObjectURL(next) } : null);
    setTitle(next?.name.replace(/\.[^.]+$/, "") || "");
    setRun({});
    setLevels([]);
    setNotice("");
  }, []);
  // Any change to the selection or controls invalidates consent. Uploaded
  // objects are cached per File, never across sessions or file replacements.
  function resetMix() {
    setRun({});
    setLevels([]);
    setNotice("");
    setPlaying(false);
  }
  function editStems(next) {
    resetMix();
    setStems(next);
  }
  function changeEngine(next) {
    if (next === engine) return;
    if (next === MIX || mix) resetMix();
    setEngine(next);
  }

  const { getRootProps, getInputProps, isDragActive, open } = useDropzone({
    multiple: mix, disabled: locked, accept: mix ? { "audio/wav": [".wav", ".wave"] } : { "audio/*": extensions },
    onDrop: (files, rejected) => {
      if (mix) {
        if (rejected.length) return setNotice("Only WAV stems can be mixed. No stems were added.");
        const next = [...stems, ...files.map(file => ({ file, role: "auto", gainTrimDb: 0, pan: 0 }))];
        const issue = stemProblem(next);
        if (issue) return setNotice(issue);
        editStems(next);
        return;
      }
      if (files.length === 1) select(files[0]);
      else setNotice("Choose one audio track at a time.");
    },
  });

  async function runJob(action) {
    if (work.current || !enough) return;
    const controller = new AbortController();
    const { signal } = controller;
    work.current = controller;
    setNotice("");
    let current = job;
    const update = patch => {
      if (!signal.aborted) setRun(previous => ({ ...previous, ...patch }));
    };
    const publish = (entries, data) => {
      if (signal.aborted) return;
      setLevels(previous => {
        const byLevel = new Map(previous.map(item => [item.level, item]));
        for (const entry of entries) byLevel.set(entry.level, entry);
        return [...byLevel.values()].sort((a, b) => a.level - b.level);
      });
      update({ phase: "partial", ...(data?.billing && { billing: data.billing, balance: data.credits?.credits }) });
    };
    try {
      if (action === "quote") {
        current = null;
        resetMix();
        setRun({ phase: "signing" });
        const cost = await quoteMix({ stems, amountPercent }, signal, update, uploads.current);
        update({ phase: "quoted", quote: cost });
        return;
      }
      if (action === "confirm") {
        current = null;
        setRun({ phase: "submitting" });
        const receipt = await submitMix(quote, mixTitle, signal);
        current = { ...receipt, title: mixTitle.trim() || "Untitled mix" };
        update({ job: current, billing: receipt.billing });
      }
      if (action === "new") {
        current = null;
        setRun({ phase: "signing" });
        setLevels([]);
        const receipt = await startJob({ file, title, mode, engine }, signal, update);
        current = { ...receipt, title: title.trim() || file.name };
        update({ job: current });
      }
      if (action === "probe") {
        update({ phase: "checking", error: "" });
        const found = await probeClassic(current, signal);
        if (!found.length) throw new Error("No additional Classic files found yet.");
        publish(found);
      } else {
        update({ phase: "processing", error: "" });
        await followJob(current, signal, publish);
      }
      update({ phase: "ready" });
    } catch (err) {
      if (signal.aborted) return;
      if (err.code === "engine_unavailable") checkService();
      if (mix && err.code === "invalid_source") uploads.current = new WeakMap();
      update({
        phase: current && !err.terminal ? "paused" : "failed",
        error: err.message || "Couldn’t reach the API.",
        reference: err.jobId,
        ...(err.billing && { billing: err.billing, balance: err.balance }),
      });
    } finally {
      if (work.current === controller) work.current = null;
    }
  }

  function pause() {
    work.current?.abort();
    work.current = null;
    setRun(previous => ({ ...previous, phase: "paused", error: "" }));
  }

  const status = !access ? "Checking API" : missingKey ? "Set up API key" :
    access.offline ? "Check connection" : access.mix && access.native ? "All engines available" :
    access.mix ? "Classic + Mix" : access.native ? "Classic + Master" : "Classic API";
  const action = mix ? (quote && !low ? "confirm" : "quote") : "new";
  const label = mix ? (action === "confirm" ? "Confirm mix" : low ? "Refresh" : "Upload & quote") : job ? "Master again" : "Master track";
  const phaseLabel = mix && phase === "processing" ? "Mixing stems" : mix && phase === "ready" ? "Mix ready" : phases[phase];
  return (
    <main className="wrap studio">
      <div className="intro between">
        <div>
          <h1>Mastering studio<span>.</span></h1>
          <p>Master a track or blend individual stems into a finished mix.</p>
        </div>
        <button className="availability" onClick={checkService} title="Refresh API availability">
          <i data-ok={Boolean(access && !missingKey && !access.offline)} /> {status} <Icon name="replace" />
        </button>
      </div>

      <div className="console">
        <section className="source section" aria-labelledby="source-title">
          <div className="between heading">
            <h2 id="source-title"><span>01</span> {mix ? "Your stems" : "Your track"}</h2>
            {mix && stems.length > 0 && <button disabled={locked} className="textBtn" onClick={() => editStems([])}>Clear stems <Icon name="close" /></button>}
            {!mix && source && <div className="fileActions">
              <button disabled={busy} className="textBtn" onClick={open}><Icon name="replace" /> Replace</button>
              <button disabled={busy} aria-label="Remove track" className="textBtn" onClick={() => select(null)}><Icon name="close" /></button>
            </div>}
          </div>
          {mix ? <>
            <div {...getRootProps({ className: "drop" + (stems.length ? " loaded" : "") + (isDragActive ? " dragging" : ""),
              role: "button", "aria-label": "Add WAV stems" })}>
              <input {...getInputProps()} />
              <Record playing={playing} />
              <div className="dropText">
                <h3>{isDragActive ? "Drop to add stems" : stems.length ? "Add WAV stems" : "Drop your stems here"}</h3>
                <p>{stems.length ? stems.length + " of 12 · " + (stems.reduce((sum, stem) => sum + stem.file.size, 0) / 1048576).toFixed(2) + " MiB" :
                  "2–12 aligned WAV files · 500 MiB combined"}</p>
                {!stems.length && <span className="secondary"><Icon name="upload" /> Browse files</span>}
              </div>
            </div>
            {stems.length > 0 && <>
              <label className="titleInput">Mix title
                <input value={mixTitle} placeholder="Untitled mix" disabled={locked} maxLength={160}
                  onChange={e => { resetMix(); setMixTitle(e.target.value); }} />
              </label>
              {levels.length > 0 && <Player levels={levels} job={job} playing={playing} setPlaying={setPlaying} />}
              <StemRack stems={stems} disabled={locked} change={editStems} results={run.billing?.stems} />
            </>}
          </> : <>
          <div {...getRootProps({ className: "drop" + (file ? " loaded" : "") + (isDragActive ? " dragging" : ""),
            role: "button", "aria-label": file ? "Replace audio file" : "Choose or drop an audio file" })}>
            <input {...getInputProps()} />
            <Record playing={playing} />
            <div className="dropText">
              <h3>{isDragActive ? "Drop to load track" : file?.name || "Drop your track here"}</h3>
              <p>{file ? (file.size / 1048576).toFixed(2) + " MiB  ·  " + file.name.split(".").pop().toUpperCase()
                : native ? "WAV only · Up to 500 MiB" : "WAV, AIFF, MP3, FLAC, OGG or M4A · 500 MiB max"}</p>
              {!file && <span className="secondary"><Icon name="upload" /> Browse files</span>}
            </div>
          </div>
          {source && <>
            <label className="titleInput">Track title
              <input value={title} placeholder="Untitled" disabled={busy} onChange={e => setTitle(e.target.value)} maxLength={160} />
            </label>
            <Player key={source.url} file={file} original={source.url} levels={levels} job={job}
              playing={playing} setPlaying={setPlaying} />
          </>}
          </>}
          {(notice || problem) && <p role="alert">{notice || problem}</p>}
        </section>

        <section className={"section settings" + (mix ? " mixSettings" : "")} aria-labelledby="engine-title">
          <div className="heading"><h2 id="engine-title"><span>02</span> Processing engine</h2></div>
          <div className="engineList" role="group" aria-label="Processing engine">
            {engines.map(choice => (
              <button key={choice.id} className="engine" disabled={locked} onClick={() => changeEngine(choice.id)}
                aria-pressed={engine === choice.id}>
                <span className="engineIcon"><Icon name={choice.icon} /></span>
                <span><strong>{choice.name}</strong><small>{choice.description}</small></span>
                <span className="cost">{choice.id === MIX ? "Metered" : choice.cost + (choice.cost === 1 ? " credit" : " credits")}</span>
                <span aria-hidden="true" className="radio" />
              </button>
            ))}
          </div>
          {mix ? <div className="tone">
            <h3>Automatic stem matching</h3>
            <p>Export every part from the same start point and at the same sample rate. Let the detector choose from 22 roles or pick a role yourself.</p>
            <Slider label="Drum sidechain" name="Drum sidechain depth" min={0} max={42} step={1}
              text={amountPercent + "%"} value={amountPercent} disabled={locked}
              change={value => { resetMix(); setAmountPercent(value); }} />
            <p>Duck other parts when the drums hit. Set to 0% to turn it off.</p>
            {unavailable && !missingKey && access && <p role="status">This API hasn’t confirmed Chosen Mix yet. <button onClick={checkService}>Check again</button></p>}
          </div> : native ? <div className="tone">
            <h3>Classic Three Band</h3>
            <p>One 24-bit WAV at your source sample rate. Use a mono or stereo WAV, 22.05–192 kHz.</p>
            {unavailable && !missingKey && access && <p role="status">This API hasn’t confirmed Chosen Master yet. <button onClick={checkService}>Check again</button></p>}
          </div> : <div className="tone">
            <h3>Sound profile</h3>
            <div role="group" aria-label="Classic sound profile" className="segmented">
              {Object.entries(modes).map(([key, label]) => <button key={key} aria-pressed={mode === key}
                disabled={busy} onClick={() => setMode(key)}>{label}</button>)}
            </div>
            <p>{descriptions[mode]}</p>
          </div>}
          {missingKey && <p className="setup">Add <code>CM_API_KEY</code> to <code>.env.local</code> to enable mastering. <Link href="/mastering-docs#setup">Setup guide</Link></p>}
          {quote && <QuoteCard quote={quote} />}
          <div className="action">
            <button className="primary" onClick={() => runJob(action)}
              disabled={busy || !enough || Boolean(problem) || missingKey || unavailable || !access || phase === "paused"}>
              <span>{busy ? phaseLabel : label}</span>
              <span>{phase === "uploading" ? run.percent + "%" : mix && busy ? "" : price} {!busy && <Icon name="arrow" />}</span>
            </button>
            {phase === "uploading" && <progress aria-label="Upload progress" max="100" value={run.percent} />}
            {phase === "paused" && <p>Resume the current job below.</p>}
            {mix && !quote && !busy && phase !== "paused" && <p>{enough ? "Review the maximum before spending credits." : "Choose at least two aligned WAVs to get a quote."}</p>}
            {!mix && !phase && <p>{file ? "Starting a job uses API credits." : "Choose a track to start mastering."}</p>}
          </div>
        </section>
      </div>
      {phase && phase !== "quoted" && <section className="receipt" aria-label="Mastering job">
        <div>
          <h3 role="status">{phaseLabel}{job && " · " + (job.engine === MIX ? "Chosen Mix" : job.engine === CHOSEN ? "Chosen Master" : "Classic / " + modes[job.mode])}</h3>
          {error && <p role="alert">{error}</p>}
          {run.billing && <p>
            {Number.isFinite(run.billing.chargedCredits)
              ? <><b>{run.billing.chargedCredits.toFixed(2)} credits charged</b>
                {Number.isFinite(run.billing.processingMs) && " · " + (run.billing.processingMs / 1000).toFixed(3) + " processing seconds"}
                {" · "}{run.billing.releasedCredits} returned from {run.billing.maxCredits} reserved</>
              : <>{run.billing.maxCredits} credits reserved</>}
          </p>}
          {phase === "paused" && <p>Pausing checks leaves the job running. Resume checks without spending more credits.</p>}
          {(job?.jobId || run.reference) && <p className="jobId">Job {job?.jobId || run.reference}
            {Number.isFinite(run.balance) ? <> · {run.balance} credits remaining</> : Number.isFinite(job?.balance) && <> · {job.balance} credits after submission</>}</p>}
        </div>
        <div className="jobActions">
          {busy && job && <button className="secondary" onClick={pause}>Pause checks</button>}
          {!busy && job && phase !== "failed" && <>
            {(phase === "paused" || (job.engine === CLASSIC && levels.length < 5)) &&
              <button className="secondary" onClick={() => runJob("resume")}>Check job</button>}
            {job.engine === CLASSIC && <button className="textBtn" onClick={() => runJob("probe")}>Check CloudFront</button>}
          </>}
        </div>
      </section>}
      <footer><span>Chosen Masters · Mastering API</span><Link href="/mastering-docs">Integration guide <Icon name="arrow" /></Link></footer>
    </main>
  );
}
