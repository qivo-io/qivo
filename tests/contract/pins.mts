import { expect } from 'vitest'

export const SHA_TOOLS_LEGACY = '65fac8554f92611813519c4b84b7ca40be5b9f7ed4a9297c08e0e0946040fe9b'
export const SHA_TOOLS_MODERN = '0a5b088e5fcd02a2fb0fd781f21fdc8e83a62be0ba8ac26c6108ca7626e98b3f'

export const INSTRUCTIONS = [
  'Qivo plans work as projects, sub-projects and tasks. For tasks assigned to you, call list_tasks with assignee_id "me". Add status ["todo","progress","review"] to keep only current tasks.',
  '- owner_id "me" with that status lists what is yours to act on now, reviews included. You need no get_me call and no project for either, and "me" is the user this credential acts as.',
  '- The statuses are backlog, todo, progress, review and done, which the app names Backlog, To Do, In Progress, In Review and Done. Without status, a list also holds Backlog and Done tasks and groups, the tasks that have subtasks.',
  '- To find a task by its words, call list_tasks with search. It searches every project you can read that is not archived, and project narrows it to one.',
  '- A task ref is a key such as QN-482, its number or its uuid. A project ref is its number, key or uuid.',
  '- A list that answers next_cursor holds one page. Pass next_cursor back as cursor, with the same other arguments, until it is null. A page can hold fewer rows than limit, even none.',
  '- list_tasks rows leave out the description unless the call sends include_description: true. get_task reads one task with its description.',
  "- get_me answers your user id, your organization's settings, such as the first day of its week, and whether this credential can make changes. Call it when you need one of those.",
  '- A read-only credential has every tool that changes data refused. Tell the person instead of retrying. A personal token or an OAuth connection cannot gain access later, so making changes takes a new token created with Allow changes, or a new connection approved with it. An agent key can make changes once an organization admin makes its agent an active Standard user.',
  '- A refusal that says the request changed nothing and to send it again is safe to send again unchanged. A refusal that says a field changed since you read it means the record changed after your read, so read it again before you decide.',
].join('\n')

export const SERVER_INFO = { name: 'qivo', version: '1.0.0' }
export const SERVER_META = { 'io.modelcontextprotocol/serverInfo': SERVER_INFO }
const SHA_QIVO_ICON = '155a534e4adb8678b62f3930d6c9bd9e5a36b4eb2462b006c6f8bd94de3c5f58'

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
