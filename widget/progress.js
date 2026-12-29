const labels = new Map([
  ['list_data_science_projects', 'List data science projects'],
  ['list_workbenches', 'List workbenches'],
  ['list_pipelines', 'List pipelines'],
  ['list_pipeline_runs', 'List pipeline runs'],
  ['list_model_deployments', 'List model deployments'],
]);

function toolName(item) {
  if (item?.type === 'file_search_call') return 'Search files';
  const name = item?.name;
  if (typeof name !== 'string' || !/^[\w.-]{1,80}$/.test(name)) return 'Tool call';
  return labels.get(name) || name;
}

// A single call can appear in several lifecycle events and in the final output.
export function toolProgress(publish) {
  const calls = new Map();
  function record(item, id, status) {
    const previous = calls.get(id);
    const label = item?.name || !previous ? toolName(item) : previous.label;
    if (previous?.status === status && previous.label === label) return;
    const change = { label, status };
    calls.set(id, change);
    publish([...calls.values()], change);
  }

  function output(item, index, done) {
    if (!['mcp_call', 'function_call', 'file_search_call'].includes(item?.type)) return;
    const id = item.id ?? item.call_id ?? index;
    // Native MCP items have output/error instead of a status in the final envelope.
    if (!item.status && !item.error && item.output == null && !done && calls.has(id)) return;
    const status = item.error || item.status === 'failed' ? 'Failed' :
      item.status === 'incomplete' ? 'Interrupted' :
        item.status === 'completed' || item.output != null || done ? 'Completed' : 'Running';
    record(item, id, status);
  }

  return event => {
    if (event.type === 'response.output_item.added' || event.type === 'response.output_item.done') {
      output(event.item, event.output_index, event.type.endsWith('.done'));
    } else if (/^response\.(mcp_call|file_search_call)\.(in_progress|completed|failed)$/.test(event.type)) {
      record(null, event.item_id ?? event.output_index, event.type.endsWith('.completed') ? 'Completed' :
        event.type.endsWith('.failed') ? 'Failed' : 'Running');
    } else if (Array.isArray(event.response?.output)) {
      event.response.output.forEach((item, index) => output(item, index, false));
    }
  };
}
