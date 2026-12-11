/**
 * Page tools the voice model calls itself (AmphionLive session_tools), for one small step the user
 * asked for: say what is on the page, fill one or two fields, click a button they named, scroll.
 * Anything with more steps the model delegates to DSH, which uses the browser_* tools.
 *
 * Each tool is carried out as livecode.browser.v1 requests through `act`, the same path DSH's
 * requests take in the session: the site has to be allowed, and submit, pay, send or delete is
 * confirmed by the user first. The model never gets refs: it names fields by label and buttons by
 * their text, and this file finds them in a fresh snapshot.
 *
 * The wording below was tried on the real model: with it the model
 * used these tools for small steps and delegated whole forms; without the limits it filled whole
 * forms itself, badly, and clicked submit unasked.
 */
import type {BrowserRequest, BrowserResult, PageSnapshot, SnapshotElement} from '@littlea/protocol';

export interface ModelTool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

/** What the model is told, as this call's memories, when it has the page tools. */
export const MODEL_PAGE_NOTES: readonly string[] = [
  'The user is talking to you inside their web browser, on the web page they have open. You can see and operate that page with your page tools: read_page, fill_fields, click, scroll.',
  'Use the page tools yourself only for one small step the user asked for: say what is on the page, fill one or two fields, click a button the user named, scroll.',
  "Anything with more steps - filling in a whole form, several fields and then submitting, working across pages, looking things up - call delegate with the user's own words. The background agent does it on the same page.",
  'Never click submit, pay, send or delete unless the user asked for exactly that.',
  'Small talk, jokes, and questions about you or what you can do: just answer, with no tool and no delegate.',
  'Only say something is done after a tool result says so. Never say you cannot see or operate the page.',
  'Asked what is on the page, call read_page every time, even if you read it before: the user may have switched tabs or sites since.',
];

/** The same without delegation (no executor): every step is the model's own. */
export const MODEL_PAGE_NOTES_ALONE: readonly string[] = [
  MODEL_PAGE_NOTES[0]!,
  'Use them for what the user asked, step by step, reading the page again after it changes.',
  MODEL_PAGE_NOTES[3]!,
  MODEL_PAGE_NOTES[4]!.replace(' and no delegate', ''),
  MODEL_PAGE_NOTES[5]!,
  MODEL_PAGE_NOTES[6]!,
];

const NO_ARGS = {type: 'object', properties: {}, additionalProperties: false};

export const MODEL_PAGE_TOOLS: readonly ModelTool[] = [
  {
    name: 'read_page',
    description: 'Read the page the user has open: its title, text, form fields with their current values, and buttons.',
    parameters: NO_ARGS,
  },
  {
    name: 'fill_fields',
    description: 'Fill one or two form fields, each found by its label as read_page shows it. For a whole form, delegate instead.',
    parameters: {
      type: 'object',
      properties: {
        fields: {
          type: 'array',
          maxItems: 2,
          items: {
            type: 'object',
            properties: {label: {type: 'string', description: 'The field label, e.g. 申请人'}, value: {type: 'string'}},
            required: ['label', 'value'],
            additionalProperties: false,
          },
        },
      },
      required: ['fields'],
      additionalProperties: false,
    },
  },
  {
    name: 'click',
    description: 'Click the button or link the user named, by its visible text. Submit, pay, send and delete ask the user to confirm first; never click them unless the user asked.',
    parameters: {type: 'object', properties: {text: {type: 'string'}}, required: ['text'], additionalProperties: false},
  },
  {
    name: 'scroll',
    description: 'Scroll the page up or down.',
    parameters: {type: 'object', properties: {direction: {type: 'string', enum: ['up', 'down']}}, required: ['direction'], additionalProperties: false},
  },
];

export const MODEL_TOOL_NAMES: ReadonlySet<string> = new Set(MODEL_PAGE_TOOLS.map(tool => tool.name));

/** Carries out one request on the page, after the site and confirmation checks. */
export type PageAct = (request: BrowserRequest) => Promise<BrowserResult>;

const FIELD_ROLES = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton', 'checkbox', 'radio', 'switch', 'listbox']);
const PRESS_ROLES = new Set(['button', 'link', 'menuitem', 'tab', 'option', 'switch']);
const TEXT_CHARS = 1500;
const MAX_FIELDS = 6;

/** Runs one tool call of the model; the result is the text for input.text role "tool". */
export async function runModelTool(name: string, rawArgs: unknown, act: PageAct): Promise<string> {
  const args = parse(rawArgs);
  let seq = 0;
  const request = <R extends BrowserRequest>(r: Omit<R, 'type' | 'call_id'>): R =>
    ({type: 'browser.request', call_id: `model-${Date.now().toString(36)}-${++seq}`, ...r}) as R;
  const snapshot = async (): Promise<PageSnapshot | string> => {
    const result = await act(request({action: 'snapshot', args: {}}));
    return result.ok ? (result.data as PageSnapshot) : result.error.message;
  };
  try {
    switch (name) {
      case 'read_page': {
        const page = await snapshot();
        if (typeof page === 'string') return out({error: page});
        const read = await act(request({action: 'read', args: {}}));
        const text = read.ok ? String((read.data as {text?: unknown}).text ?? '') : '';
        return out({
          title: page.title,
          url: page.url,
          text: clip(text, TEXT_CHARS),
          fields: page.elements.filter(e => FIELD_ROLES.has(e.role)).map(e => ({label: e.name, ...(e.value ? {value: e.value} : {}), ...(e.checked !== undefined ? {checked: e.checked} : {}), ...(e.disabled ? {disabled: true} : {})})),
          buttons: page.elements.filter(e => PRESS_ROLES.has(e.role) && e.name).map(e => e.name).slice(0, 30),
        });
      }
      case 'fill_fields': {
        const fields = parseFields(args['fields']).slice(0, MAX_FIELDS);
        if (!fields.length) return out({error: 'Give fields as [{label, value}].'});
        const page = await snapshot();
        if (typeof page === 'string') return out({error: page});
        const results = [];
        for (const {label, value} of fields) {
          const element = findField(page.elements, label);
          if (!element) {
            results.push({label, filled: false, error: `No field labelled "${label}". Fields: ${page.elements.filter(e => FIELD_ROLES.has(e.role)).map(e => e.name).join(', ')}`});
            continue;
          }
          const text = element.role === 'spinbutton' ? numberOf(value) : value;
          if (text === undefined) {
            results.push({label, filled: false, error: `"${value}" is not a number.`});
            continue;
          }
          const result = await act(request({action: 'fill', args: {ref: element.ref, text}}));
          results.push(result.ok ? {label: element.name, value: text, filled: true} : {label, filled: false, error: result.error.message});
        }
        return out({fields: results});
      }
      case 'click': {
        const wanted = typeof args['text'] === 'string' ? args['text'].trim() : '';
        if (!wanted) return out({error: 'Say which button: its visible text.'});
        const page = await snapshot();
        if (typeof page === 'string') return out({error: page});
        const element = findPress(page.elements, wanted);
        // 「取消提交」, 「不提交」: the user said no, and there is no such button. Not doing it is all there is to do.
        if (!element && /^(?:(?:取消|不要?|别|先不)(?:提交|付款|支付|发送|删除)?|(?:cancel|don'?t|donot)(?:submit|submission|send|pay|delete)?)$/.test(bare(wanted)))
          return out({clicked: false, note: 'The user declined; nothing needs clicking. Just say it was not done, and do not offer to click anything.'});
        if (!element) return out({error: `Nothing to click named "${wanted}". Buttons: ${page.elements.filter(e => PRESS_ROLES.has(e.role) && e.name).map(e => e.name).slice(0, 20).join(', ')}`});
        const result = await act(request({action: 'click', args: {ref: element.ref}}));
        return out(result.ok ? result.data : {clicked: false, error: result.error.message});
      }
      case 'scroll': {
        const direction = args['direction'] === 'up' ? 'up' : 'down';
        const result = await act(request({action: 'scroll', args: {direction}}));
        return out(result.ok ? result.data : {error: result.error.message});
      }
      default:
        return out({error: `No tool named ${name}.`});
    }
  } catch (error) {
    return out({error: error instanceof Error ? error.message : String(error)});
  }
}

/** Arguments may come as a JSON string, and so may a value inside them. */
function parse(raw: unknown): Record<string, unknown> {
  if (typeof raw === 'string') {
    try {
      return parse(JSON.parse(raw));
    } catch {
      return {};
    }
  }
  return raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

function parseFields(raw: unknown): {label: string; value: string}[] {
  let list = raw;
  if (typeof list === 'string') {
    try {
      list = JSON.parse(list);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  return list
    .map(item => parse(item))
    .filter(item => typeof item['label'] === 'string' && item['value'] !== undefined)
    .map(item => ({label: String(item['label']).trim(), value: String(item['value']).trim()}));
}

/** 「住宿费」 finds 「住宿费（元）」; the closest label wins. */
export function findField(elements: readonly SnapshotElement[], label: string): SnapshotElement | undefined {
  const fields = elements.filter(e => FIELD_ROLES.has(e.role) && !e.disabled);
  const want = bare(label);
  if (!want) return undefined;
  return (
    fields.find(e => bare(e.name) === want) ??
    fields.find(e => bare(stripUnit(e.name)) === want) ??
    fields.filter(e => bare(e.name).includes(want)).sort((a, b) => a.name.length - b.name.length)[0] ??
    fields.find(e => e.name && want.includes(bare(stripUnit(e.name)))) ??
    // Said in other words (「出差城市」 for 「出差地点」, 「住宿金额」 for 「住宿费」): only when one field fits.
    only(fields.filter(e => e.name && sameMeaning(bare(stripUnit(e.name))) === sameMeaning(want)))
  );
}

/** Words a user and a form use for the same thing, made one. */
function sameMeaning(label: string): string {
  return label.replace(/城市|目的地|地区|地方/g, '地点').replace(/金额|费用|花费|钱/g, '费');
}

function only<T>(items: T[]): T | undefined {
  return items.length === 1 ? items[0] : undefined;
}

export function findPress(elements: readonly SnapshotElement[], text: string): SnapshotElement | undefined {
  const items = elements.filter(e => PRESS_ROLES.has(e.role) && e.name && !e.disabled);
  const want = bare(text);
  return items.find(e => bare(e.name) === want) ?? items.filter(e => bare(e.name).includes(want)).sort((a, b) => a.name.length - b.name.length)[0];
}

/** 「2360元」 → 「2360」, 「1,200」 → 「1200」. */
export function numberOf(value: string): string | undefined {
  return /-?\d+(\.\d+)?/.exec(value.replace(/[,，\s]/g, ''))?.[0];
}

function stripUnit(name: string): string {
  return name.replace(/[（(][^）)]*[）)]/g, '');
}

function bare(text: string): string {
  return text.replace(/[\s:：*＊]/g, '').toLowerCase();
}

function clip(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

function out(data: unknown): string {
  return JSON.stringify(data);
}
