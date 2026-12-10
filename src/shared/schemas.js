(function (root) {
  const TAB = { type: 'integer', minimum: 0 };

  const ACTIONS = [
    {
      name: 'page_snapshot',
      description: 'Look at the page. Gives the title, url and a numbered list of buttons, links and fields. Set text to true for a short text excerpt too.',
      schema: { type: 'object', properties: { text: { type: 'boolean' }, tab_id: TAB } }
    },
    {
      name: 'read_page',
      description: 'Read the main text of the page. If it says there is more, call again with more set to the number it gives.',
      schema: { type: 'object', properties: { more: { type: 'integer', minimum: 0 }, tab_id: TAB } }
    },
    {
      name: 'click',
      description: 'Click an element by its number from the latest page_snapshot.',
      schema: { type: 'object', properties: { element_id: { type: 'integer', minimum: 1 }, tab_id: TAB }, required: ['element_id'] }
    },
    {
      name: 'type_text',
      description: 'Type text into a text field by its number. Set submit to true to press Enter after.',
      schema: {
        type: 'object',
        properties: { element_id: { type: 'integer', minimum: 1 }, text: { type: 'string', maxLength: 500 }, submit: { type: 'boolean' }, tab_id: TAB },
        required: ['element_id', 'text']
      }
    },
    {
      name: 'select_option',
      description: 'Choose an option in a dropdown by its number. value is the option text.',
      schema: {
        type: 'object',
        properties: { element_id: { type: 'integer', minimum: 1 }, value: { type: 'string', maxLength: 200 }, tab_id: TAB },
        required: ['element_id', 'value']
      }
    },
    {
      name: 'press_key',
      description: 'Press one key on the page.',
      schema: {
        type: 'object',
        properties: { key: { type: 'string', enum: ['Enter', 'Escape', 'Tab', 'ArrowUp', 'ArrowDown', 'PageUp', 'PageDown'] }, tab_id: TAB },
        required: ['key']
      }
    },
    {
      name: 'scroll',
      description: 'Scroll the page up, down, to the top or to the bottom. amount is optional pixels.',
      schema: {
        type: 'object',
        properties: { direction: { type: 'string', enum: ['up', 'down', 'top', 'bottom'] }, amount: { type: 'integer', minimum: 1, maximum: 5000 }, tab_id: TAB },
        required: ['direction']
      }
    },
    {
      name: 'go_to',
      description: 'Open a web address (http or https) in the current tab.',
      schema: { type: 'object', properties: { url: { type: 'string', maxLength: 2000 }, tab_id: TAB }, required: ['url'] }
    },
    {
      name: 'go_back',
      description: 'Go back one page in the current tab.',
      schema: { type: 'object', properties: { tab_id: TAB } }
    },
    {
      name: 'go_forward',
      description: 'Go forward one page in the current tab.',
      schema: { type: 'object', properties: { tab_id: TAB } }
    },
    {
      name: 'reload',
      description: 'Reload the current page.',
      schema: { type: 'object', properties: { tab_id: TAB } }
    },
    {
      name: 'search_web',
      description: 'Search the web for something in the current tab.',
      schema: { type: 'object', properties: { query: { type: 'string', minLength: 1, maxLength: 200 } }, required: ['query'] }
    },
    {
      name: 'list_tabs',
      description: 'List the open tabs with their numbers.'
    },
    {
      name: 'switch_tab',
      description: 'Make a tab the active one, by its number from list_tabs.',
      schema: { type: 'object', properties: { tab_id: TAB }, required: ['tab_id'] }
    },
    {
      name: 'open_tab',
      description: 'Open a web address (http or https) in a new tab.',
      schema: { type: 'object', properties: { url: { type: 'string', maxLength: 2000 } }, required: ['url'] }
    },
    {
      name: 'close_tab',
      description: 'Close a tab by its number from list_tabs.',
      schema: { type: 'object', properties: { tab_id: TAB }, required: ['tab_id'] }
    },
    {
      name: 'wait',
      description: 'Wait a few seconds (5 at most) for the page to finish loading.',
      schema: { type: 'object', properties: { seconds: { type: 'number', minimum: 0, maximum: 5 } }, required: ['seconds'] }
    }
  ];

  const ALLOWED_KEYWORDS = ['type', 'properties', 'required', 'enum', 'minimum', 'maximum', 'minLength', 'maxLength'];

  function validateValue(name, spec, value, coerce) {
    let v = value;
    if (spec.type === 'integer' || spec.type === 'number') {
      if (coerce && typeof v === 'string' && v.trim() !== '' && isFinite(Number(v))) v = Number(v);
      if (typeof v !== 'number' || !isFinite(v)) return { error: name + ' must be a number' };
      if (spec.type === 'integer' && !Number.isInteger(v)) return { error: name + ' must be a whole number' };
      if (spec.minimum !== undefined && v < spec.minimum) return { error: name + ' must be at least ' + spec.minimum };
      if (spec.maximum !== undefined && v > spec.maximum) return { error: name + ' must be at most ' + spec.maximum };
    } else if (spec.type === 'boolean') {
      if (coerce && v === 'true') v = true;
      if (coerce && v === 'false') v = false;
      if (typeof v !== 'boolean') return { error: name + ' must be true or false' };
    } else if (spec.type === 'string') {
      if (typeof v !== 'string') return { error: name + ' must be text' };
      if (spec.minLength !== undefined && v.length < spec.minLength) return { error: name + ' is too short' };
      if (spec.maxLength !== undefined && v.length > spec.maxLength) return { error: name + ' is too long (max ' + spec.maxLength + ' characters)' };
    }
    if (spec.enum && spec.enum.indexOf(v) === -1) {
      return { error: name + ' must be one of: ' + spec.enum.join(', ') };
    }
    return { value: v };
  }

  function validateArgs(schema, input, opts) {
    const coerce = !opts || opts.coerce !== false;
    if (!schema) return { ok: true, value: {} };
    if (input === null || typeof input !== 'object' || Array.isArray(input)) {
      return { ok: false, error: 'arguments must be a JSON object' };
    }
    const props = schema.properties || {};
    const out = {};
    const required = schema.required || [];
    for (let i = 0; i < required.length; i++) {
      const k = required[i];
      if (input[k] === undefined || input[k] === null) return { ok: false, error: 'missing ' + k };
    }
    const keys = Object.keys(props);
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      if (input[k] === undefined || input[k] === null) continue;
      const r = validateValue(k, props[k], input[k], coerce);
      if (r.error) return { ok: false, error: r.error };
      out[k] = r.value;
    }
    return { ok: true, value: out };
  }

  function parseActionData(raw) {
    if (raw === undefined || raw === null || raw === '') return { ok: true, value: {} };
    if (typeof raw === 'object') return { ok: true, value: raw };
    try {
      return { ok: true, value: JSON.parse(raw) };
    } catch (e) {
      return { ok: false, error: 'the action data is not valid JSON' };
    }
  }

  function findAction(name) {
    return ACTIONS.find(function (a) { return a.name === name; }) || null;
  }

  function wireActions() {
    return ACTIONS.map(function (a) {
      const out = { name: a.name, description: a.description };
      if (a.schema) out.schema = a.schema;
      return out;
    });
  }

  const api = {
    ACTIONS: ACTIONS,
    ALLOWED_KEYWORDS: ALLOWED_KEYWORDS,
    validateArgs: validateArgs,
    parseActionData: parseActionData,
    findAction: findAction,
    wireActions: wireActions
  };

  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.CinderSchemas = api;
})(globalThis);
