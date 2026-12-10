/* Byte pins shared by the contract suites.
 *
 * The two tools/list sha256 hashes and INSTRUCTIONS are copied VERBATIM from
 * convex/tests/mcp.test.ts (SHA_TOOLS_LEGACY / SHA_TOOLS_MODERN): the hash of
 * the legacy SSE `data:` payload (id 2) and of the whole modern JSON body (id 3),
 * and the instructions of the initialize and server/discover answers.
 * If a tool's wire bytes ever change deliberately, regenerate BOTH pins there
 * first — this file only mirrors them. */

export const SHA_TOOLS_LEGACY = '651005b66d3e9e2c8e1dda746cddc6dd8dc9d379ddefc75a78be842e8dbf54c7'
export const SHA_TOOLS_MODERN = '251968818b8d12353b8653e5dfb086b19a680fac6e709602fb61273e6abe9168'

export const INSTRUCTIONS = [
  'Qivo plans work as projects, sub-projects and tasks. For tasks assigned to you, call list_tasks with assignee_id "me". Add status ["todo","progress","review"] to keep only current tasks.',
  '- owner_id "me" with that status lists what is yours to act on now, reviews included. You need no get_me call and no project for either, and "me" is the user this credential acts as.',
  '- The statuses are backlog, todo, progress, review and done. Without status, a list also holds Backlog and Done tasks and groups, the tasks that have subtasks.',
  '- To find a task by its words, call list_tasks with search. It searches every project you can read that is not archived, and project narrows it to one.',
  '- A task ref is a key such as QN-482, its number or its uuid. A project ref is its number, key or uuid.',
  '- A list that answers next_cursor holds one page. Pass next_cursor back as cursor, with the same other arguments, until it is null. A page can hold fewer rows than limit, even none.',
  '- list_tasks rows leave out the description unless the call sends include_description: true. get_task reads one task with its description.',
  "- get_me answers your user id, your organization's settings, such as the first day of its week, and whether this credential can make changes. Call it when you need one of those.",
  '- A read-only credential has every tool that changes data refused. Tell the person instead of retrying.',
  '- A refusal that says the request changed nothing and to send it again is safe to send again unchanged. A refusal that says a field changed since you read it means the record changed after your read, so read it again before you decide.',
  '- The guide for agents is https://qivo.io/skill.md.',
].join('\n')
