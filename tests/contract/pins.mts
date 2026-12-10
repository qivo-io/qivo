/* Byte pins shared by the contract suites.
 *
 * The two tools/list sha256 hashes and INSTRUCTIONS are copied VERBATIM from
 * convex/tests/mcp.test.ts (SHA_TOOLS_LEGACY / SHA_TOOLS_MODERN): the hash of
 * the legacy SSE `data:` payload (id 2) and of the whole modern JSON body (id 3),
 * and the instructions of the initialize and server/discover answers.
 * If a tool's wire bytes ever change deliberately, regenerate BOTH pins there
 * first — this file only mirrors them. */

export const SHA_TOOLS_LEGACY = '3ea5768a13d50ae07160afa036905b76f140daf6fc076a610b44b6ad9df47541'
export const SHA_TOOLS_MODERN = '4e44614c87042d99a6c45e46c4aeaecded6ffb712757ee105b96587989c1336a'

export const INSTRUCTIONS = [
  'Qivo plans work as projects, sub-projects and tasks. For tasks assigned to you, call list_tasks with assignee_id "me" and status ["todo","progress","review"]. owner_id "me" lists what is yours to act on now, reviews included.',
  '- You need no get_me call and no project for that. The statuses are backlog, todo, progress, review and done. Without status, a list also holds Backlog and Done tasks and groups, the tasks that have subtasks.',
  '- To find a task by its words, call list_tasks with search. It searches the active tasks of every project you can read, and project is only one more filter.',
  '- A task ref is a key such as QN-482, its number or its uuid. A project ref is its number, key or uuid.',
  '- A list that answers next_cursor holds one page. Pass next_cursor back as cursor, with the same other arguments, until it is null. A page can hold fewer rows than limit, even none.',
  '- list_tasks rows leave out the description unless the call sends include_description: true. get_task reads one task with its description.',
  "- get_me answers your user id, your organization's settings, such as the first day of its week, and whether this credential can make changes. Call it when you need one of those.",
  '- A read-only credential has every change refused. Tell the person instead of retrying.',
  '- A refusal that says the request changed nothing and to send it again is safe to send again unchanged. A refusal about expected values means someone changed the record since you read it, so read it again before you decide.',
  '- The guide for agents is https://qivo.io/skill.md.',
].join('\n')
