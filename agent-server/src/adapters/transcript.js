// Provider-neutral transcript stored in ai_os_tasks.state, so a task can pause
// for approval on one server and resume on another — or move between engines.
//   { role: "user", text }
//   { role: "assistant", text, tool_calls: [{ id, name, input }], raw?: { provider, content } }
//   { role: "tool", results: [{ id, name, content, is_error }], note? }
// `note` carries runner information that arrived with the results (e.g. tools
// that changed while the task was paused); adapters send it as user text.
// `raw` keeps the provider's native content (e.g. Claude thinking blocks,
// Gemini thought signatures) so the same provider gets it back unchanged.

export function userEntry(text) { return { role: "user", text: String(text) }; }

export function toolResultsEntry(results, note) { return note ? { role: "tool", results, note } : { role: "tool", results }; }

export function lastAssistant(transcript) {
  for (let i = transcript.length - 1; i >= 0; i--) if (transcript[i].role === "assistant") return transcript[i];
  return null;
}

// Pending tool calls (assistant tool_calls not yet answered by a tool entry).
export function unansweredCalls(transcript) {
  const last = transcript[transcript.length - 1];
  return last?.role === "assistant" ? last.tool_calls || [] : [];
}

export function clip(text, max = 20000) {
  const s = typeof text === "string" ? text : JSON.stringify(text);
  return s.length > max ? `${s.slice(0, max)}\n…[truncated ${s.length - max} characters]` : s;
}

export class ProviderError extends Error {
  constructor(message, { retryable = false, status } = {}) {
    super(message);
    this.retryable = retryable;
    this.status = status;
  }
}
