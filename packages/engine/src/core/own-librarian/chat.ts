// The librarian's calls to its model: OpenAI-style chat completions at temperature 0 with a JSON answer, and reading the
// JSON out of a reply that may carry a thinking block or a code fence.

import { S, strip } from "./py.ts";

export interface Message {
  role: "system" | "user";
  content: string;
}

/** Asks the model and gives its reply's text. */
export type Chat = (messages: readonly Message[], maxTokens: number) => Promise<string>;

/** Where the model's server is (`HostedEndpoint`). */
export interface ModelEndpoint {
  baseUrl: string;
  model: string;
  key: string;
}

const TRIES = 5;
const RETRY_STATUS = new Set([408, 409, 429, 500, 502, 503, 504]);

class FinalError extends Error {}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(done, ms);
    function done() {
      signal.removeEventListener("abort", stop);
      resolve();
    }
    function stop() {
      clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener("abort", stop, { once: true });
  });
}

/**
 * A `Chat` with the server at `endpoint`. A busy or starting server (408, 409, 429, 5xx), a refused connection and a reply that
 * is not a chat completion are tried again, five times in all, 2 s apart and then twice as long each time; `signal` stops it.
 */
export function chatWith(endpoint: ModelEndpoint, signal: AbortSignal): Chat {
  const headers: Record<string, string> = { "content-type": "application/json", ...(endpoint.key ? { authorization: `Bearer ${endpoint.key}` } : {}) };
  return async (messages, maxTokens) => {
    const body = JSON.stringify({
      model: endpoint.model,
      messages,
      temperature: 0,
      max_tokens: maxTokens,
      response_format: { type: "json_object" },
    });
    let pause = 2000;
    for (let attempt = 1; ; attempt++) {
      try {
        const response = await fetch(`${endpoint.baseUrl}/chat/completions`, { method: "POST", headers, body, signal });
        if (!response.ok) {
          const detail = (await response.text()).slice(0, 500);
          const failure = `${endpoint.model}: HTTP ${response.status}: ${detail}`;
          throw RETRY_STATUS.has(response.status) ? new Error(failure) : new FinalError(failure);
        }
        const data = (await response.json()) as { choices: Array<{ message: { content?: unknown } }> };
        const content = data.choices[0]!.message.content;
        return typeof content === "string" ? content : "";
      } catch (error) {
        if (signal.aborted || error instanceof FinalError) throw error;
        if (attempt === TRIES) throw new Error(`${endpoint.model}: ${error instanceof Error ? error.message : String(error)}`);
      }
      await wait(pause, signal);
      pause = Math.min(pause * 2, 60_000);
    }
  };
}

const THINKING = /<think>[\s\S]*?<\/think>/g;
const FENCED = new RegExp(`\`\`\`(?:json)?${S}*([\\s\\S]*?)${S}*\`\`\``, "u");

/**
 * The JSON in a reply: without a thinking block, inside a code fence when there is one, from the first `{` or `[` to the end of
 * that value; what follows it is ignored. Throws when there is none, or it is not JSON.
 */
export function jsonReply(reply: string): unknown {
  let text = strip(reply.replace(THINKING, ""));
  const fenced = FENCED.exec(text);
  if (fenced) text = fenced[1]!;
  const starts = [text.indexOf("{"), text.indexOf("[")].filter((at) => at >= 0);
  if (!starts.length) throw new SyntaxError("no JSON in the reply");
  const start = Math.min(...starts);
  return JSON.parse(text.slice(start, endOfValue(text, start)));
}

/** Where the object or array that opens at `start` closes, just after its last bracket. */
function endOfValue(text: string, start: number): number {
  let depth = 0;
  let quoted = false;
  for (let at = start; at < text.length; at++) {
    const char = text[at];
    if (quoted) {
      if (char === "\\") at++;
      else if (char === '"') quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === "{" || char === "[") depth++;
    else if ((char === "}" || char === "]") && --depth === 0) return at + 1;
  }
  throw new SyntaxError("the JSON in the reply does not end");
}
