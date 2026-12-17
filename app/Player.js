import { useEffect, useRef, useState } from "react";
import { CHOSEN, MIX, downloadOptions } from "../lib/masteringClient.mjs";
import { Icon } from "./Artwork";

function clock(seconds) {
  return Math.floor(seconds / 60) + ":" + String(Math.floor(seconds % 60)).padStart(2, "0");
}

function usePeaks(file) {
  const [peaks, setPeaks] = useState(null);
  useEffect(() => {
    // Keep playback and seeking available on large or unsupported previews.
    if (!file || !window.OfflineAudioContext || file.size > 32 * 1048576) return;
    let active = true;
    (async () => {
      const bytes = await file.arrayBuffer();
      if (!active) return;
      const decoded = await new OfflineAudioContext(1, 1, 12000).decodeAudioData(bytes);
      if (!active) return;
      const samples = decoded.getChannelData(0);
      const bars = Array.from({ length: 180 }, (_, i) => {
        const from = Math.floor(i * samples.length / 180);
        const to = Math.floor((i + 1) * samples.length / 180);
        let peak = 0;
        for (let n = from; n < to; n++) peak = Math.max(peak, Math.abs(samples[n]));
        return peak;
      });
      const loudest = Math.max(0.001, ...bars);
      setPeaks(bars.map(peak => Math.max(4, 100 * peak / loudest)));
    })().catch(() => {});
    return () => { active = false; };
  }, [file]);
  return peaks;
}

export default function Player({ file, original, levels, job, setPlaying, playing }) {
  const audio = useRef(null);
  const position = useRef(0);
  const resume = useRef(false);
  const [duration, setDuration] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const [selected, setSelected] = useState(null);
  const [compareOriginal, setCompareOriginal] = useState(false);
  const [playError, setPlayError] = useState(false);
  const [format, setFormat] = useState(null);
  const peaks = usePeaks(file);
  const mix = job?.engine === MIX;
  const native = mix || job?.engine === CHOSEN;
  const master = levels.find(item => item.level === selected) || levels.find(item => item.level === 3) || levels[0];
  const active = !compareOriginal && master;
  const source = active?.url || original;
  const choices = downloadOptions(master, job?.engine);
  const chosen = choices.find(item => item.format === format) || choices[0];

  function play() {
    const element = audio.current;
    element.play().catch(error => {
      if (error.name !== "AbortError" && element === audio.current) setPlayError(true);
    });
  }

  function switchTo(level) {
    if ((active?.level || 0) === level) return;
    position.current = audio.current?.currentTime || 0;
    resume.current = playing;
    setPlayError(false);
    setCompareOriginal(level === 0);
    if (level) setSelected(level);
  }

  return (
    <div className="player">
      <div className="between">
        <h3>{mix ? "Listen to your mix" : "Listen"}</h3>
        {!mix && <div className="segmented" role="group" aria-label="Compare versions">
          <button aria-pressed={!active} onClick={() => switchTo(0)}>Original</button>
          <button disabled={!master} aria-pressed={Boolean(active)} onClick={() => switchTo(master.level)}>Master</button>
        </div>}
      </div>
      <div className="transport">
        <audio key={source} ref={audio} src={source} preload="metadata"
          onLoadedMetadata={e => {
            const node = e.currentTarget;
            if (!Number.isFinite(node.duration)) return;
            setDuration(node.duration);
            node.currentTime = Math.min(position.current, node.duration);
            setElapsed(node.currentTime);
            setPlayError(false);
            if (resume.current) play();
            resume.current = false;
          }}
          onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
          onEnded={() => setPlaying(false)}
          onError={() => { setPlaying(false); setPlayError(true); }}
          onTimeUpdate={e => {
            position.current = e.currentTarget.currentTime;
            setElapsed(position.current);
            resume.current = !e.currentTarget.paused;
          }} />
        <button className="play" aria-label={playing ? "Pause" : "Play"} disabled={!source}
          onClick={() => {
            if (playing) audio.current.pause();
            else { setPlayError(false); play(); }
          }}><Icon name={playing ? "pause" : "play"} /></button>
        <div className="seek" style={{ "--played": (duration ? elapsed / duration * 100 : 0) + "%" }}>
          <div className="bars" aria-hidden="true">
            {peaks ? peaks.map((h, i) => <i key={i} style={{ height: h + "%" }} />) : <i className="line" />}
          </div>
          <input aria-label="Playback position" aria-valuetext={clock(elapsed)} type="range" min="0"
            step="0.01" max={duration || 1} disabled={!duration} value={elapsed}
            onChange={e => { audio.current.currentTime = Number(e.target.value); setElapsed(audio.current.currentTime); }} />
        </div>
      </div>
      <div className="between time"><span>{clock(elapsed)}</span><span>{clock(duration)}</span></div>
      {playError && <p role="alert">This file can’t play in this browser. {master && "You can still download the master."}</p>}
      {master && !native && (
        <div className="between intensity">
          <span>Intensity</span>
          <div className="segmented" role="group" aria-label="Master intensity">
            {[1,2,3,4,5].map(n => <button key={n} aria-pressed={master.level === n}
              disabled={!levels.some(item => item.level === n)} onClick={() => switchTo(n)}>{n}</button>)}
          </div>
        </div>
      )}
      {chosen && (
        <div className="downloads">
          {choices.length > 1 && <select aria-label="Download format" value={chosen.format} onChange={e => setFormat(e.target.value)}>
            {choices.map(item => <option key={item.format}>{item.format}</option>)}
          </select>}
          <Download key={chosen.url} url={chosen.url}
            name={job.title + (mix ? "-mix." : "-master.") + chosen.format.toLowerCase()} native={native} />
        </div>
      )}
    </div>
  );
}

// Cross-origin audio links may play in the browser instead of downloading.
// Save a local blob when allowed and leave a direct link for restricted CDNs.
function Download({ url, name, native }) {
  const [state, setState] = useState("ready");
  const controller = useRef(null);
  useEffect(() => () => controller.current?.abort(), []);

  async function save(event) {
    if (state === "direct" || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (controller.current) return;
    const current = new AbortController();
    controller.current = current;
    setState("saving");
    try {
      const response = await fetch(url, { signal: current.signal, credentials: "omit" });
      if (!response.ok) throw new Error("Download unavailable");
      const audio = await response.blob();
      if (current.signal.aborted) return;
      const anchor = document.createElement("a");
      anchor.download = name;
      anchor.href = URL.createObjectURL(audio);
      document.body.append(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(anchor.href), 60000);
      setState("ready");
    } catch {
      if (!current.signal.aborted) setState("direct");
    } finally {
      controller.current = null;
    }
  }

  return <a className="secondary" href={url} target="_blank" rel="noopener noreferrer"
    download={name} onClick={save} aria-live="polite">
    <Icon name="download"/>
    {state === "saving" ? "Downloading…" : state === "direct" ? "Open audio to save" : native ? "Download 24-bit WAV" : "Download master"}
  </a>;
}
