"use client";

import { useState } from "react";
import { Icon } from "../Artwork";

export default function Snippet({ label, code }) {
  const [feedback, setFeedback] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setFeedback("Copied");
    } catch {
      setFeedback("Select text");
    }
    setTimeout(() => setFeedback(""), 2400);
  }
  return (
    <div className="snippet">
      <div className="between">
        <span>{label}</span>
        <button className="textBtn" onClick={copy} aria-live="polite">
          <Icon name={feedback === "Copied" ? "check" : "copy"} />{feedback || "Copy"}
        </button>
      </div>
      <pre tabIndex={0}><code>{code}</code></pre>
    </div>
  );
}
