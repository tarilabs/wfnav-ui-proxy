import { createParser } from 'eventsource-parser';

export async function streamResponse(input, previousResponseId, append) {
  const response = await fetch(__RESPONSES_URL__, {
    method: 'POST',
    credentials: 'include',
    redirect: 'error',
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

  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error?.message || `Lightspeed request failed (HTTP ${response.status}).`);
  }
  if (!response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
    throw new Error('Lightspeed did not return a response stream. Check your login and the chat endpoint.');
  }

  let completed;
  const parser = createParser({
    onEvent({ data }) {
      if (data === '[DONE]') return;
      const event = JSON.parse(data);
      switch (event.type) {
        case 'response.output_text.delta':
        case 'response.refusal.delta':
          append(event.delta);
          break;
        case 'response.completed':
          if (event.response.output?.some((item) => item.status === 'failed')) {
            throw new Error('A Lightspeed tool call failed.');
          }
          completed = event.response;
          break;
        case 'response.failed':
        case 'response.incomplete':
        case 'error':
          throw new Error(event.response?.error?.message || event.message ||
            'Lightspeed could not complete the reply.');
      }
    },
  });

  for await (const chunk of response.body.pipeThrough(new TextDecoderStream())) {
    parser.feed(chunk);
  }
  // Lightspeed records the turn after emitting response.completed.
  if (!completed?.id) throw new Error('The Lightspeed stream ended before the reply completed.');
  return completed.id;
}
