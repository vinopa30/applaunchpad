// Files what the owner approved in their task list, each thing once. ClickUp is the first service; another
// needs the same five things in SERVICES.
import path from 'node:path';
import { approvedAsk, listAsks } from '../desk.mjs';
import { modeFor } from '../live-gate.mjs';
import { once, onceState } from '../once.mjs';
import { writeJsonAtomic } from '../run-record.mjs';
import { clean, roundFor } from './files.mjs';
import { ranked, recordTask } from './feedback.mjs';
import { openRemote } from './open.mjs';
import { firmly } from './send.mjs';
import { effect, offer } from './work.mjs';

const SERVICES = {
  // https://developer.clickup.com/reference/createtask and https://developer.clickup.com/docs/authentication
  clickup: {
    name: 'ClickUp', host: 'api.clickup.com', keyName: 'clickup',
    auth: (key) => key.trim(), // a personal token goes in as it is, without "Bearer"
    request: ({ list, title, text, severity }) => ({
      method: 'POST', url: `https://api.clickup.com/api/v2/list/${encodeURIComponent(list)}/task`,
      // 1 urgent, 2 high, 3 normal, 4 low: https://developer.clickup.com/docs/tasks
      body: { name: title, description: text, priority: { 3: 2, 2: 3, 1: 4 }[severity] },
    }),
    made: (body) => (typeof body?.id === 'string' ? { id: body.id, url: body.url ?? null } : null),
  },
};

function serviceOf(profile) {
  const name = profile.care?.taskService ?? 'clickup';
  if (!Object.hasOwn(SERVICES, name)) throw new Error(`care.taskService "${name}" is not one this can file to (${Object.keys(SERVICES).join(', ')})`);
  return SERVICES[name];
}

function listOf(profile) {
  const list = profile.care?.taskList;
  if (/^\w+$/.test(String(list ?? ''))) return String(list);
  if (modeFor(profile, 'tasks') === 'live') throw new Error('the owner has not decided where tasks go (care.taskList in the profile: the list\'s id)');
  return 'not-decided';
}

const taskId = (group) => `care.task.${group.id}`;

// Only the session's own words and the stores' crash facts: a stranger's text would reach whoever, or
// whatever, works through that list.
function textOf(g) {
  const out = [g.details, '', `${g.kind}, severity ${g.severity} of 3. ${g.people} people so far${g.last ? `, last seen ${g.last}` : ''}.`, `From: ${Object.entries(g.sources).map(([s, n]) => `${n} ${s}`).join(', ')}.`];
  for (const c of g.crashes) out.push('', `Crash: ${c.cause} at ${c.location}, ${c.users ?? '?'} users, versions ${c.versions.join(' to ') || 'not known'}`, ...(c.trace ? [clean(c.trace, 1500)] : []));
  return out.join('\n');
}

// Puts the groups asked for, or the top ones, on the desk. Those already filed or approved are left alone.
export function putTasks({ dir, profile, today, ids = [], top = 10 }) {
  const service = serviceOf(profile);
  const list = listOf(profile);
  const all = ranked(dir, { today }).groups;
  const missing = ids.find((id) => !all.some((g) => g.id === id));
  if (missing) throw new Error(`there is no group "${missing}" in the feedback list`);
  const out = { asked: [], kept: [] };
  const chosen = ids.length > 0 ? all.filter((g) => ids.includes(g.id)) : all.filter((g) => !g.task && !g.fixed && g.people > 0).slice(0, top);
  for (const g of chosen) {
    const id = taskId(g);
    const left = g.task ? 'it is filed already' : offer(dir, {
      id, part: 'care', kind: 'task', title: g.title, text: textOf(g),
      facts: [{ label: 'Rank', value: g.working }, { label: 'List', value: `${service.name}, ${list}` }, effect(profile, 'tasks', `One task with this title and text is made in ${service.name}`)],
      data: { group: g.id, people: g.people, severity: g.severity, list, mode: modeFor(profile, 'tasks') },
    });
    if (left) out.kept.push({ id, why: left });
    else out.asked.push(id);
  }
  return out;
}

// {mode, filed, held, wouldSend?}
export async function fileTasks({ dir, profile, today, open = openRemote }) {
  const service = serviceOf(profile);
  const mode = modeFor(profile, 'tasks');
  const list = listOf(profile);
  const out = { mode, filed: [], held: [] };
  const would = [];
  const groups = new Map(ranked(dir, { today }).groups.map((g) => [g.id, g]));
  for (const { ask, state } of listAsks(dir, { part: 'care', kind: 'task' })) {
    const { group, people, severity } = ask.data;
    if (state !== 'ok' || !groups.has(group) || groups.get(group).task) continue;
    const { text } = approvedAsk(dir, ask.id);
    const request = service.request({ list, title: ask.title, text, severity });
    if (mode !== 'live') {
      would.push({ id: ask.id, ...request });
      continue;
    }
    const act = `care.task:${group}`;
    const known = onceState(dir, act)?.state;
    const why = ask.data.mode !== 'live' ? 'it was approved as a rehearsal; run sl-care tasks again so the owner can approve the real one'
      : ask.data.list !== list ? 'it was approved for another list; run sl-care tasks again'
        : known === 'started' ? 'it was started and its result is not known; look in the task list before anything else' : null;
    if (why) {
      out.held.push({ id: ask.id, why });
      continue;
    }
    try {
      const file = () => open({ dir, profile, host: service.host, hosts: [service.host], what: 'tasks', keyName: service.keyName, auth: service.auth },
        (remote) => once(dir, act, async () => {
          const { body } = await firmly(() => remote.send(request.method, request.url, request.body));
          const made = service.made(body);
          if (!made) throw new Error(`${service.name} took it but named no task`);
          return { ...made, filedOn: today, peopleWhenFiled: people };
        }));
      const result = known === 'done' ? onceState(dir, act).result : (await file()).result;
      recordTask(dir, group, result);
      out.filed.push({ id: ask.id, ...result });
    } catch (err) {
      out.held.push({ id: ask.id, why: err.message });
    }
  }
  if (mode !== 'live') {
    out.wouldSend = path.join(roundFor(dir, 'file', today).dir, 'would-send.json');
    writeJsonAtomic(out.wouldSend, would);
    out.say = `Rehearsal: nothing was filed. ${would.length} approved ${would.length === 1 ? 'task is' : 'tasks are'} written in would-send.json.`;
  }
  return out;
}
