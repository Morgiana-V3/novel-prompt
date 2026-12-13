import type { McpInfo } from '@shared/contracts/mcp'
import { computed, onMounted, ref, watch } from 'vue'
import { reportError } from '../../shared/lib/notifications'
import { shellState } from '../../shared/state/shell'

export function useMcpSettings() {
  /* ---------- Agent 接入 ---------- */
  const mcp = ref<McpInfo | null>(null)

  const isPackaged = computed(() => !!mcp.value?.packaged)

  async function loadMcp() {
    mcp.value = await window.api.mcpInfo()
  }

  // 单引号字面量无法转义路径中的撇号。此时使用带反斜杠转义的基本字符串。
  const tomlStr = (text: string) => (text.includes("'") ? JSON.stringify(text) : `'${text}'`)

  const mcpScope = ref('all')

  const mcpEnv = computed(() => ({ ...mcp.value?.env, NOVELPROMPT_MCP_GROUPS: mcpScope.value }))

  const codexConfig = computed(() => {
    const mcpInfo = mcp.value
    if (!mcpInfo) {
      return ''
    }
    const env = Object.entries(mcpEnv.value).map(([k, v]) => `${k} = ${tomlStr(v)}`)
    return `[mcp_servers.${mcpInfo.serverName ?? 'novel-prompt'}]\ncommand = ${tomlStr(mcpInfo.command)}\nargs = [${mcpInfo.args.map(tomlStr).join(', ')}]\nenv = { ${env.join(', ')} }`
  })

  const launchJson = computed(() =>
    mcp.value
      ? JSON.stringify(
          { command: mcp.value.command, args: mcp.value.args, env: mcpEnv.value },
          null,
          2,
        )
      : '',
  )

  const jsonConfig = computed(() =>
    mcp.value
      ? JSON.stringify(
          {
            mcpServers: {
              [mcp.value.serverName ?? 'novel-prompt']: {
                command: mcp.value.command,
                args: mcp.value.args,
                env: mcpEnv.value,
              },
            },
          },
          null,
          2,
        )
      : '',
  )

  const agentPrompt = computed(() =>
    mcp.value
      ? [
          '请按下方选定的接入范围配置 NovelPrompt MCP 服务。',
          `- 服务名 ${mcp.value.serverName ?? 'novel-prompt'}，传输方式 stdio，启动参数如下（路径原样使用）：`,
          launchJson.value,
          `- 写进你自己的 MCP 配置文件（用户级），改之前先把原文件备份为 .bak，只新增或覆盖 ${mcp.value.serverName ?? 'novel-prompt'} 这一项，其他配置不要动。`,
          '- 保存后重连 MCP，若不支持重连再重启客户端。先调用 agent_guide、get_app_state 与 configure_tools() 核对环境、连接状态和工具组。',
          '- 本次只验证接入，不接管模型、不提交生图或付费请求。不要读取或改写应用密钥。使用具体功能前先确认任务范围及所需权限。',
        ].join('\n')
      : '',
  )

  const fmtLogTime = (t: number) =>
    new Date(t).toLocaleString(undefined, {
      month: 'numeric',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    })
  onMounted(() => loadMcp().catch(reportError))
  watch(
    () => shellState.tab,
    (tab) => {
      if (tab === 'settings') {
        void loadMcp().catch(reportError)
      }
    },
  )
  return {
    mcp,
    isPackaged,
    loadMcp,
    tomlStr,
    mcpScope,
    mcpEnv,
    codexConfig,
    launchJson,
    jsonConfig,
    agentPrompt,
    fmtLogTime,
  }
}
