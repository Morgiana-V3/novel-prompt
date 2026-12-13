<script setup lang="ts">
import { vSegIndicator } from '../../shared/lib/seg-indicator'
import { useMcpSettings } from './use-mcp-settings'
import { copy } from '../../shared/lib/notifications'
import Icon from '../../shared/ui/Icon.vue'
import ThemeSelect from '../../shared/ui/ThemeSelect.vue'

const scopeOptions = [
  { value: 'all', label: '全部功能' },
  { value: 'frontend,images,skills,tags,ai', label: '画布与 AI 接管' },
  { value: 'workspace,frontend,images,skills,tags', label: '工作台创作' },
  { value: 'workspace,images,skills,tags', label: '后台创作' },
  { value: 'tags,skills', label: '标签与提示词' },
  { value: 'core', label: '按需加载' },
]
const { mcp, isPackaged, loadMcp, mcpScope, codexConfig, jsonConfig, agentPrompt, fmtLogTime } =
  useMcpSettings()
defineProps<{ allowAi: boolean; allowGenerate: boolean; freeOnly: boolean }>()
const emit = defineEmits<{
  permission: [key: 'mcpAllowAi' | 'mcpAllowGenerate' | 'agentFreeOnly', value: boolean]
  manageSkills: []
}>()
</script>

<template>
  <div
    class="card settings-agent"
    style="--d: 120ms"
  >
    <div class="card-head">
      <span class="card-icon blue"><Icon name="agent" /></span>
      <div>
        <h2>Agent 接入（MCP）</h2>
      </div>
    </div>
    <div class="form-grid">
      <div
        v-if="mcp?.runtime"
        class="form-field full"
      >
        <label>当前环境：{{ mcp.runtime.mode === 'development' ? '开发版' : '安装版' }} </label>
      </div>

      <div class="form-field full">
        <label>Agent 仅允许免费操作</label>
        <div
          v-seg-indicator
          class="seg"
        >
          <button
            :class="{ on: freeOnly }"
            @click="emit('permission', 'agentFreeOnly', true)"
          >
            开启（推荐）
          </button>
          <button
            :class="{ on: !freeOnly }"
            @click="emit('permission', 'agentFreeOnly', false)"
          >
            允许付费操作
          </button>
        </div>
        <span class="muted small"
          >开启后，Agent 的付费或费用未知操作须由你逐次授权，包括 AI
          调用与图片处理。手动操作不受此限制，可能扣费时会提示。</span
        >
      </div>
      <div class="form-field">
        <label>允许调用 AI 服务</label>
        <div
          v-seg-indicator
          class="seg"
        >
          <button
            :class="{ on: !allowAi }"
            @click="emit('permission', 'mcpAllowAi', false)"
          >
            关闭
          </button>
          <button
            :class="{ on: allowAi }"
            @click="emit('permission', 'mcpAllowAi', true)"
          >
            开启
          </button>
        </div>
        <span
          v-if="allowAi"
          class="muted small"
          >已允许调用，费用仍受「Agent 仅允许免费操作」控制。</span
        >
      </div>
      <div class="form-field">
        <label>允许生图</label>
        <div
          v-seg-indicator
          class="seg"
        >
          <button
            :class="{ on: !allowGenerate }"
            @click="emit('permission', 'mcpAllowGenerate', false)"
          >
            关闭
          </button>
          <button
            :class="{ on: allowGenerate }"
            @click="emit('permission', 'mcpAllowGenerate', true)"
          >
            开启
          </button>
        </div>
      </div>
      <div
        v-if="mcp?.portable"
        class="form-field full"
      >
        <div class="error-box">
          <Icon
            name="warn"
            :size="16"
          />便携版每次运行都会解压到临时目录，路径不固定，agent 无法稳定启动它。请改用安装版。
        </div>
      </div>
      <div
        v-if="!mcp?.portable"
        class="form-field full"
      >
        <label for="mcp-scope">接入范围</label>
        <ThemeSelect
          id="mcp-scope"
          v-model="mcpScope"
          class="mcp-scope"
          aria-label="接入范围"
          :options="scopeOptions"
        />
        <span class="help">
          接入范围决定客户端首次看到哪些工具，不会开启权限。想让助手在画布上提案、查看原图或接管创作模型，可选「画布与
          AI 接管」。完整精修工作台请选「全部功能」。
        </span>
      </div>
      <details
        v-if="!mcp?.portable"
        class="form-field full manual"
      >
        <summary class="disclosure">Agent 自动配置</summary>
        <span class="help"
          >把下面这段话发给你正在用的 agent（Codex、Claude Code、Cursor 等），它会自己把 MCP
          写进它的配置：</span
        >
        <div class="code-box">
          <pre>{{ agentPrompt }}</pre>
          <button
            class="icon-btn sm"
            title="复制"
            @click="copy(agentPrompt)"
          >
            <Icon
              name="copy"
              :size="15"
            />
          </button>
        </div>
        <span class="help">
          配置里的路径取自本软件当前的安装位置，更换安装目录后需要重新配置。
          {{ mcp && !isPackaged ? '当前配置连接本项目的开发版。开发服务运行时可直接连接。' : '' }}
        </span>
      </details>
      <details
        v-if="!mcp?.portable"
        class="form-field full manual"
      >
        <summary class="disclosure">手动配置</summary>
        <label>Codex（~/.codex/config.toml）</label>
        <div class="code-box">
          <pre>{{ codexConfig }}</pre>
          <button
            class="icon-btn sm"
            title="复制"
            @click="copy(codexConfig)"
          >
            <Icon
              name="copy"
              :size="15"
            />
          </button>
        </div>
        <label>Claude Code / Cursor 等（mcpServers JSON）</label>
        <div class="code-box">
          <pre>{{ jsonConfig }}</pre>
          <button
            class="icon-btn sm"
            title="复制"
            @click="copy(jsonConfig)"
          >
            <Icon
              name="copy"
              :size="15"
            />
          </button>
        </div>
        <span class="help">
          服务名 {{ mcp?.serverName ?? 'novel-prompt' }}，传输方式
          stdio。其他客户端按各自格式填写相同的 command / args / env。 保存后重新连接
          MCP，不支持重连时重启客户端。接入步骤见「操作说明 → Agent 与 MCP」。
        </span>
      </details>
      <div class="form-field full">
        <div class="row">
          <button
            class="btn ghost small"
            @click="emit('manageSkills')"
          >
            <Icon
              name="skill"
              :size="14"
            />Skill 启用与优先级
          </button>
        </div>
      </div>
    </div>
    <details class="mcp-log manual">
      <summary class="disclosure">
        调用历史<span v-if="mcp?.log.length"> · {{ mcp.log.length }} 条</span>
      </summary>
      <div class="mcp-log-head">
        <button
          class="btn ghost small ml-auto"
          @click="loadMcp"
        >
          <Icon
            name="refresh"
            :size="13"
          />刷新
        </button>
      </div>
      <div
        v-if="mcp?.log.length"
        class="effect-list"
      >
        <div
          v-for="(entry, index) in mcp.log"
          :key="entry.at + '-' + index"
          class="effect-row"
        >
          <span :class="['pill', entry.ok ? 'ok' : 'bad']">{{ entry.ok ? '成功' : '失败' }}</span>
          <span class="where mono">{{ entry.tool }}</span>
          <span class="grow">{{ entry.summary }}</span>
          <span class="muted small">{{ fmtLogTime(entry.at) }} · {{ entry.ms }}ms</span>
        </div>
      </div>
      <div
        v-else
        class="muted small"
      >
        还没有 agent 调用过
      </div>
    </details>
  </div>
</template>
