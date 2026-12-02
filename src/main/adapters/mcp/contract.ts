export { validateArguments } from '../../../shared/contracts/json-schema'

// Existing text remains available to text-only clients. Every result additionally
// has an object representation: JSON objects, {items}, or {text} for reports.
export const RESULT_SCHEMA = {
  type: 'object',
  properties: {
    text: { type: 'string', description: '文本报告（没有专用 JSON 数据时）' },
    items: { type: 'array', items: {} },
    operation: {
      type: ['object', 'null'],
      description:
        '写入/付费 AI 调用的执行记录。id 可用于 get_operation；running/succeeded/failed/interrupted 不等于业务目标已全部完成；replayed 表示返回历史结果。',
      properties: {
        id: { type: 'string' },
        tool: { type: 'string' },
        status: { type: 'string', enum: ['running', 'succeeded', 'failed', 'interrupted'] },
        startedAt: { type: 'number' },
        expiresAt: { type: 'number' },
        replayed: { type: 'boolean' },
        nextAction: { type: 'string' },
      },
      required: ['id', 'tool', 'status', 'startedAt', 'expiresAt', 'nextAction'],
    },
    error: {
      type: 'object',
      properties: {
        code: { type: 'string' },
        message: { type: 'string' },
        retryable: { type: 'boolean' },
        nextAction: { type: 'string' },
      },
      required: ['code', 'message', 'retryable', 'nextAction'],
    },
  },
  additionalProperties: true,
}
export function errorDetails(message: string, code?: string) {
  if (code == null) {
    if (/已变化|已更新|别处更新|已改变/.test(message)) {
      code = 'STATE_CONFLICT'
    } else {
      if (/未接管|未连接|连接已断开/.test(message)) {
        code = 'AGENT_OWNERSHIP'
      } else {
        if (/正在编辑|仍在执行|请等待|仍在运行/.test(message)) {
          code = 'BUSY'
        } else {
          if (/不存在|找不到/.test(message)) {
            code = 'NOT_FOUND'
          } else {
            code = 'OPERATION_FAILED'
          }
        }
      }
    }
  }
  const resolveNextAction = () => {
    if (code === 'STATE_CONFLICT') {
      return '重新读取状态并核对用户改动后再决定下一步，勿原样重放。' as const
    }
    if (code === 'PERMISSION_DENIED') {
      return '在应用设置中检查权限；未执行操作。' as const
    }
    if (code === 'AGENT_OWNERSHIP') {
      return '重新连接并显式接管目标项目。' as const
    }
    if (code === 'INVALID_ARGUMENTS') {
      return '按工具 inputSchema 修正参数；未执行操作。' as const
    }
    if (code === 'BUSY') {
      return '等待当前操作完成后重新读取状态。' as const
    }
    return '检查目标和当前状态后决定下一步。' as const
  }
  return {
    code,
    message,
    retryable: ['STATE_CONFLICT', 'BUSY'].includes(code),
    nextAction: resolveNextAction(),
  }
}
