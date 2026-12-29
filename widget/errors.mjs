// Only visit known message fields. Validation errors can include the entire input.
const sensitive = /[<>\r\n{}]|https?:\/\/|bearer|authorization|cookie|password|token|secret|api[-_ ]?key|traceback|[\w.-]{40}/i;

function detail(value, depth = 0) {
  if (depth > 5 || !value) return '';
  if (typeof value === 'string') {
    const text = value.trim();
    if (!text || text.length > 500 || sensitive.test(text)) return '';
    return text;
  }
  if (Array.isArray(value)) {
    return value.slice(0, 3).map(item => detail(item, depth + 1)).filter(Boolean).join(' · ');
  }
  if (typeof value === 'object') {
    const parts = [value.response, value.cause].map(item => detail(item, depth + 1)).filter(Boolean);
    if (parts.length) return [...new Set(parts)].join(' · ');
    for (const key of ['detail', 'error', 'message', 'msg']) {
      const message = detail(value[key], depth + 1);
      if (message) return message;
    }
  }
  return '';
}

export function errorDetail(value) {
  return detail(value).slice(0, 300);
}

export function httpError(status, body) {
  const message = errorDetail(body);
  const hint = {
    404: 'Check the Lightspeed Responses endpoint and model.',
    429: 'Wait a moment before retrying.',
    502: 'Check that Lightspeed is running.',
    503: 'The service is unavailable. Try again later.',
    504: 'The service timed out. Check whether tools already ran before retrying.',
  }[status];
  return [`Lightspeed request failed (HTTP ${status}).`, message, hint].filter(Boolean).join(' ');
}
