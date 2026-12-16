import { expect } from 'vitest'

export const SHA_TOOLS_LEGACY = '2d7c661304117b893ac922855810c21167aebc98779cfe7f900f249041490243'
export const SHA_TOOLS_MODERN = '19f866be8f8e9c9f7d151352e195ba5aa1b04604db3d9a729fff3f1fb6b59f84'

export const INSTRUCTIONS = [
  'Qivo plans work as projects, sub-projects and tasks. For tasks assigned to you, call list_tasks with assignee_id "me". Add status ["todo","progress","review"] to keep only current tasks.',
  '- owner_id "me" with that status lists what is yours to act on now, reviews included. You need no get_me call and no project for either, and "me" is the user this credential acts as.',
  '- The statuses are backlog, todo, progress, review and done, which the app names Backlog, To Do, In Progress, In Review and Done. Without status, a list also holds Backlog and Done tasks and groups, the tasks that have subtasks.',
  '- To find a task by its words, call list_tasks with search. It searches every project you can read that is not archived, and project narrows it to one.',
  '- A task ref is a key such as QN-482, its number or its uuid. A project ref is its number, key or uuid.',
  '- A list that answers next_cursor holds one page. Pass next_cursor back as cursor, with the same other arguments, until it is null. A page can hold fewer rows than limit, even none.',
  '- list_tasks rows leave out the description unless the call sends include_description: true. get_task reads one task with its description.',
  "- get_me answers your user id, your organization's settings, such as the first day of its week, and whether this credential can make changes. Call it when you need one of those or the ids of your personal agents for mentions.",
  '- A read-only credential has every tool that changes data refused. Tell the person instead of retrying. A personal token or an OAuth connection cannot gain access later, so making changes takes a new token created with Allow changes, or a new connection approved with it. An organization agent key can make changes once an organization admin makes its agent an active Standard user.',
  '- A refusal that says the request changed nothing and to send it again is safe to send again unchanged. A refusal that says a field changed since you read it means the record changed after your read, so read it again before you decide.',
  '',
  "For Qivo tasks in chat, the user's scope, format and order override these defaults. Answer directly. One sentence suffices for a single fact. For plain text, omit Markdown and code fences.",
  "- Link only the task key to its returned URL in Markdown when available. Otherwise show the key. Keep titles in their original wording and language. Use Qivo's status and priority names. Show Paused separately.",
  '- For lists, prefer one compact table with Task (key and title), Project (sub-project name), Status, Priority and Due date. Omit empty columns and state shared values once above it.',
  '- For open work, put overdue tasks first. Within each set, sort by priority (Urgent, High, Medium, Low), then earliest due date, undated last. Group by sub-project and indent subtasks under listed parents when helpful and consistent with that order.',
  '- Use organization.date_format from get_me when known. Highlight unfinished tasks with due_date before today as Overdue. Keep delay.status separate. Late can mean a projected miss.',
  '- When listing your assignments and reviews together, add a "Your role" column. Distinguish Assigned to you from Waiting on your review (In Review with you as reviewer). Count each task once.',
  '- For groups (is_group: true), ignore stored status, pause and reviewer. Show progress.done / progress.total in place of status, or Completion unknown if progress.partial is true. Use group_remaining_hours, available only from get_task.',
  '- For a task overview, head it with the linked key and title. Include status or progress, priority, assignee, reviewer, project, dates, remaining hours, description and subtasks where available. Omit empty fields, internal IDs and technical metadata. Keep zero hours.',
  '- Say when results are incomplete or summarized. Do not silently truncate lists or rank a partial list as complete.',
  '- After creating or updating a task, verify it with get_task, link it and briefly summarize the confirmed change.',
].join('\n')

export const SERVER_INFO = { name: 'qivo', version: '1.0.0' }
export const SERVER_META = { 'io.modelcontextprotocol/serverInfo': SERVER_INFO }
const SHA_QIVO_ICON = '7a7de7ba8f7a855556c4cfa40eff3205754cc74effb8c31f5f63865d3336bc5c'

export async function serverInfoWithIcon(
  body: string,
  digest: (text: string) => string | Promise<string>,
) {
  const base64 = /"src":"data:image\/png;base64,([^"]+)"/.exec(body)?.[1] ?? ''
  expect(await digest(base64), 'Qivo icon in serverInfo').toBe(SHA_QIVO_ICON)
  return {
    ...SERVER_INFO,
    icons: [{ src: `data:image/png;base64,${base64}`, mimeType: 'image/png', sizes: ['64x64'] }],
  }
}

export const frame = (dataJson: string): string => `event: message\ndata: ${dataJson}\n\n`
export const initFrame = (pv: string, id: number, serverInfo: typeof SERVER_INFO): string =>
  frame(
    `{"result":{"protocolVersion":"${pv}","capabilities":{"tools":{"listChanged":true}},"serverInfo":${JSON.stringify(serverInfo)},"instructions":${JSON.stringify(INSTRUCTIONS)}},"jsonrpc":"2.0","id":${id}}`,
  )
