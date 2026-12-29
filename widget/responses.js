import { errorDetail, httpError } from './errors.mjs';
import { toolProgress } from './progress.js';
import { preview, SessionError, sessionFailure } from './session.js';
import { createParser } from 'eventsource-parser';

export async function streamResponse(input, previousResponseId, update, signal, report, onProgress) {
  const response = await fetch(__RESPONSES_URL__, {
    signal,
    method: 'POST',
    credentials: 'include',
    redirect: 'manual',
    headers: {
      'Content-Type': 'application/json',
      'X-LCS-Merge-Server-Tools': 'true',
    },
    body: JSON.stringify({
      input,
      stream: true,
      store: true,
      previous_response_id: previousResponseId,
      ...(__RESPONSES_MODEL__ && { model: __RESPONSES_MODEL__ }),
    }),
  }).catch(() => {
    throw new Error('Could not reach Lightspeed. Check your login and the chat endpoint.');
  });

  report({ http: response.status });
  if (!response.ok) {
    const text = await response.text().catch(() => '');
    let body;
    try { body = JSON.parse(text); } catch { body = text; }
    const failure = sessionFailure(response, body?.error?.code);
    if (failure === 'denied') throw new Error('Access denied. Check your permissions for Lightspeed.');
    if (!preview && failure) throw new SessionError(failure);
    throw new Error(httpError(response.status, body));
  }
  if (!response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
    throw new Error('Lightspeed did not return a response stream. Check your login and the chat endpoint.');
  }

  let reply = '';
  let lastPart;
  let completedId;
  const progress = toolProgress(onProgress);
  const parser = createParser({
    onEvent({ data }) {
      if (data === '[DONE]' || completedId) return;
      const event = JSON.parse(data);
      if (typeof event?.type !== 'string') throw new SyntaxError();
      progress(event);
      const { model, usage } = event.response ?? {};
      if (typeof model === 'string' && model.trim()) report({ model: model.trim() });
      if (Number.isSafeInteger(usage?.total_tokens)) report({ tokens: usage.total_tokens });
      switch (event.type) {
        case 'response.output_text.delta':
        case 'response.refusal.delta': {
          if (typeof event.delta !== 'string') throw new SyntaxError();
          const part = `${event.output_index ?? 0}/${event.content_index ?? 0}`;
          if (reply && part !== lastPart) reply += '\n\n';
          lastPart = part;
          reply += event.delta;
          if (reply.trim()) update(reply);
          break;
        }
        case 'response.completed':
        case 'response.failed':
        case 'response.incomplete':
        case 'error': {
          const result = event.response;
          const final = assistantText(result);
          if (final) {
            reply = final;
            update(reply);
          }
          if (event.type === 'response.incomplete' || result?.status === 'incomplete') {
            const reason = result?.incomplete_details?.reason;
            throw new StreamWarning(reason === 'max_output_tokens'
              ? 'The reply reached the output token limit. Try a shorter request or increase the token budget.'
              : `The reply was incomplete${errorDetail(reason) ? ' (' + errorDetail(reason) + ')' : ''}.`);
          }
          if (event.type !== 'response.completed' || result?.error ||
              (result?.status && result.status !== 'completed')) {
            const message = errorDetail(result?.error) || errorDetail(event.error) || errorDetail(event.message);
            throw new Error(message || 'Lightspeed could not complete the reply.');
          }
          const failed = result?.output?.find(item => item.status === 'failed' || (item.type === 'mcp_call' && item.error));
          if (failed) {
            const message = errorDetail(failed.error);
            throw new Error(['A Lightspeed tool call failed.', message].filter(Boolean).join(' '));
          }
          if (!reply.trim()) throw new Error('Lightspeed returned no text.');
          if (typeof result?.id !== 'string' || !result.id.trim()) {
            throw new Error('Lightspeed returned no response ID.');
          }
          completedId = result.id.trim();
          break;
        }
      }
    },
  });

  try {
    for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
      parser.feed(chunk);
    }
  } catch (error) {
    if (error instanceof SyntaxError) throw new Error('Lightspeed returned a malformed response.');
    if (!(error instanceof TypeError)) throw error;
    throw new StreamWarning('The connection to Lightspeed was interrupted.');
  }
  // Lightspeed records the turn after emitting response.completed.
  if (!completedId) throw new StreamWarning('The Lightspeed stream ended before the reply completed.');
  // Lightspeed rejects moderation IDs as previous_response_id.
  return completedId.startsWith('modr') ? previousResponseId : completedId;
}

export class StreamWarning extends Error {}

function assistantText(response) {
  const output = response?.output ?? [];
  if (!Array.isArray(output)) throw new SyntaxError();
  const parts = [];
  for (const item of output) {
    if (!item || typeof item !== 'object') throw new SyntaxError();
    if (item.type !== 'message' || item.role !== 'assistant') continue;
    if (!Array.isArray(item.content)) throw new SyntaxError();
    for (const part of item.content) {
      const text = part?.type === 'refusal' ? part.refusal :
        part?.type === 'output_text' ? part.text : undefined;
      if (typeof text === 'string' && text.trim()) parts.push(text);
    }
  }
  if (parts.length) return parts.join('\n\n');
  const fallback = response?.output_text;
  return typeof fallback === 'string' && fallback.trim() ? fallback : '';
}
