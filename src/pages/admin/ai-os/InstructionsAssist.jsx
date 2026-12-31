// Agent instructions editor: type, dictate by voice (with auto-correct), tidy up or write with AI.
// Speech recognition runs in the browser. "Tidy up" and "Write with AI" call the
// ai-os-instructions-assist edge function; the AI key stays on the server. Nothing is saved
// until the person presses "Save agent", and Undo restores the text from before the AI changed it.
import React, { useEffect, useRef, useState } from "react";
import { Mic, Sparkles, Square, Undo2, Wand2 } from "lucide-react";
import { supabase } from "../../../lib/supabase";
import { SELF_HOSTED } from "../../../lib/aiOs/constants";
import { INSTRUCTIONS_MAX, appendDictation, buildAssistRequest, speechRecognitionClass, stripSecrets } from "../../../lib/aiOs/instructionsAssist";
import { Button, Textarea } from "./ui";

export default function InstructionsAssist({ draft, disabled, onChange }) {
  const value = draft.instructions || "";
  const valueRef = useRef(value);
  valueRef.current = value;
  const recRef = useRef(null);
  const wantRef = useRef(false);
  const [listening, setListening] = useState(false);
  const [interim, setInterim] = useState("");
  const [busy, setBusy] = useState("");
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [undo, setUndo] = useState(null);
  const Speech = speechRecognitionClass();
  // Employees on our own AI servers have no length limit. The AI helper reads at most INSTRUCTIONS_MAX, so it is off above that.
  const max = draft.provider === SELF_HOSTED ? Infinity : INSTRUCTIONS_MAX;
  const tooLong = value.length > INSTRUCTIONS_MAX;

  useEffect(() => () => { wantRef.current = false; recRef.current?.abort?.(); }, []);

  const set = (text) => { const t = text.slice(0, max); valueRef.current = t; onChange(t); };

  function startDictation() {
    setError(""); setNote("");
    if (!Speech) { setError("Voice typing is not available in this browser. Use Chrome or Edge, or type instead."); return; }
    const rec = new Speech();
    rec.lang = "en-IN";
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = (e) => {
      let live = "";
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const r = e.results[i];
        if (r.isFinal) {
          const { text, removed } = stripSecrets(r[0].transcript);
          if (removed) setNote("A password or code was heard and left out. Never put passwords in instructions.");
          set(appendDictation(valueRef.current, text, max));
        } else live += r[0].transcript;
      }
      setInterim(live);
    };
    rec.onerror = (e) => {
      if (e.error === "no-speech" || e.error === "aborted") return;
      wantRef.current = false;
      setError(e.error === "not-allowed" || e.error === "service-not-allowed"
        ? "Microphone access was blocked. Allow the microphone for this site in the browser, then try again."
        : "Voice typing stopped because of a problem. Try again.");
    };
    // Browsers stop listening after a pause; carry on until the person presses Stop.
    rec.onend = () => {
      setInterim("");
      if (wantRef.current) { try { rec.start(); return; } catch { /* fall through */ } }
      wantRef.current = false;
      setListening(false);
    };
    recRef.current = rec;
    wantRef.current = true;
    try { rec.start(); setListening(true); } catch { wantRef.current = false; setError("Could not start the microphone. Try again."); }
  }

  function stopDictation() {
    wantRef.current = false;
    recRef.current?.stop?.();
    setListening(false);
  }

  async function assist(mode) {
    if (listening) stopDictation();
    setError(""); setNote("");
    setBusy(mode);
    try {
      const { data, error: fnErr } = await supabase.functions.invoke("ai-os-instructions-assist", {
        body: buildAssistRequest(mode, { ...draft, instructions: valueRef.current }),
      });
      let message = data?.error;
      if (fnErr && !message) {
        try { message = (await fnErr.context?.json?.())?.error; } catch { /* ignore */ }
        message = message || "The AI could not write this right now. Try again.";
      }
      if (message) { setError(message); return; }
      setUndo(valueRef.current);
      set(String(data?.text || ""));
      setNote(mode === "tidy"
        ? "Tidied by AI. Read it through, then press Save agent."
        : "Written by AI. Check every step and any line marked TO CONFIRM, then press Save agent.");
    } finally {
      setBusy("");
    }
  }

  const hasText = value.trim().length > 0;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        {listening
          ? <Button variant="danger" onClick={stopDictation} disabled={disabled}><Square className="h-4 w-4" />Stop</Button>
          : <Button onClick={startDictation} disabled={disabled || !!busy} title="Speak your instructions. Say “full stop”, “comma”, “new line” or “bullet”."><Mic className="h-4 w-4" />Dictate</Button>}
        <Button onClick={() => assist("tidy")} disabled={disabled || !!busy || !hasText || tooLong} title="Fix spelling, grammar and punctuation without changing the meaning">
          <Wand2 className="h-4 w-4" />{busy === "tidy" ? "Tidying…" : "Tidy up"}
        </Button>
        <Button variant="primary" onClick={() => assist("write")} disabled={disabled || !!busy || tooLong || !(hasText || draft.role || draft.name)}
          title={hasText ? "Improve and complete these instructions" : "Draft instructions from the name, department and role"}>
          <Sparkles className="h-4 w-4" />{busy === "write" ? "Writing…" : hasText ? "Improve with AI" : "Write with AI"}
        </Button>
        {undo !== null && !busy && (
          <Button variant="ghost" disabled={disabled} onClick={() => { set(undo); setUndo(null); setNote("Restored the previous text."); }}>
            <Undo2 className="h-4 w-4" />Undo AI change
          </Button>
        )}
      </div>
      {listening && (
        <p className="rounded-md border border-emerald-200 bg-emerald-50 px-2 py-1 text-xs text-emerald-800">
          <span className="mr-1 inline-block h-2 w-2 animate-pulse rounded-full bg-red-500 align-middle" />
          Listening… Say “full stop”, “comma”, “new line” or “bullet”. Spelling is corrected as you go.
          {interim && <span className="mt-1 block italic text-emerald-900">{interim}</span>}
        </p>
      )}
      <Textarea rows={10} maxLength={Number.isFinite(max) ? max : undefined} value={value} disabled={disabled || !!busy}
        onChange={(e) => { setUndo(null); set(e.target.value); }} />
      <div className="flex items-start justify-between gap-2 text-xs">
        <span className={error ? "text-red-600" : "text-slate-600"}>{error || note}</span>
        <span className="shrink-0 text-slate-400">{Number.isFinite(max) ? `${value.length}/${max}` : `${value.length.toLocaleString("en-IN")} characters, no limit`}</span>
      </div>
    </div>
  );
}
