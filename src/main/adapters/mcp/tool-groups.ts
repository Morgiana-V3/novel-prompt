import type { McpTool } from './types'

export const TOOL_GROUPS = {
  core: '指南、状态、任务与恢复（始终保留）',
  tags: '标签检索、提示词检查与提示词片段',
  workspace: '后台工作台、需求、版本与区域管理',
  frontend: '前台创作、图片反推、画布、工作台与 Skill 对照',
  images: '图库、生图、局部重绘、收藏与图片反推',
  ai: '应用 AI 和当前 Agent 的模型接管',
  skills: '读取和管理提示词规则',
} as const
export type ToolGroup = keyof typeof TOOL_GROUPS
export function initialToolGroups(value?: unknown): ToolGroup[] {
  if (value === undefined) {
    return ['core', 'tags']
  }
  if (value === 'all') {
    return Object.keys(TOOL_GROUPS) as ToolGroup[]
  }
  const groups = typeof value === 'string' ? value.split(',').map((text) => text.trim()) : value
  if (
    !Array.isArray(groups) ||
    groups.some((group) => typeof group !== 'string' || !Object.hasOwn(TOOL_GROUPS, group))
  ) {
    throw Error(
      'NOVELPROMPT_MCP_GROUPS 须为 all 或 core,tags,workspace,frontend,images,ai,skills 的逗号分隔组合',
    )
  }
  return [...new Set<ToolGroup>(['core', ...(groups as ToolGroup[])])]
}
const CORE = new Set([
  'agent_guide',
  'get_app_state',
  'list_tasks',
  'cancel_task',
  'configure_tools',
  'get_operation',
])
const TAGS = new Set(['search_tags', 'validate_tags', 'related_tags', 'tag_wiki', 'analyze_prompt'])
const AI = new Set([
  'optimize_prompt',
  'preview_prompt',
  'preview_tag_translations',
  'plan_inpaint',
  'set_ai_session',
  'read_ai_request',
  'answer_ai_request',
])
export function toolGroup(name: string): ToolGroup {
  if (CORE.has(name)) {
    return 'core'
  }
  if (name === 'get_infinite_canvas_context') {
    return 'frontend'
  }
  if (name.startsWith('ui_') || ['navigate_app', 'apply_app_prompt'].includes(name)) {
    return 'frontend'
  }
  if (name.includes('workspace')) {
    return 'workspace'
  }
  if (TAGS.has(name) || name.includes('snippet')) {
    return 'tags'
  }
  if (AI.has(name)) {
    return 'ai'
  }
  if (name.includes('skill') || name === 'prompt_guide') {
    return 'skills'
  }
  return 'images'
}
export function groupCatalog(tools: McpTool[]) {
  return Object.entries(TOOL_GROUPS).map(([id, description]) => ({
    id,
    description,
    tools: tools.filter((tool) => toolGroup(tool.name) === id).map((tool) => tool.name),
  }))
}
