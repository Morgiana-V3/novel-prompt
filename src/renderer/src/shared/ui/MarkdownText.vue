<script setup lang="ts">
import { onMounted, ref, watch } from 'vue'
import {
  renderMarkdown,
  renderDocumentMarkdown,
  type CanvasMention,
  type MarkdownOptions,
} from '../lib/markdown'
import { createIncrementalMarkdown } from '../lib/stream-markdown'
import { isWebUrl } from '@shared/web-url'
import { cleanErr } from '../lib/format'
import { toast } from '../lib/notifications'

const props = defineProps<{
  text: string
  documentOptions?: MarkdownOptions
  mentions?: CanvasMention[]
  streaming?: boolean
}>()
const emit = defineEmits<{ localLink: [href: string]; locateNode: [id: number] }>()
const root = ref<HTMLElement | null>(null)
let patch: ReturnType<typeof createIncrementalMarkdown> | undefined

function update() {
  if (!root.value) {
    return
  }
  if (!props.documentOptions && (props.streaming || patch)) {
    patch ??= createIncrementalMarkdown(root.value)
    patch(props.text, Boolean(props.streaming), props.mentions)
    return
  }
  root.value.innerHTML = props.documentOptions
    ? renderDocumentMarkdown(props.text, props.documentOptions)
    : renderMarkdown(props.text, props.mentions)
}

onMounted(update)
watch(() => [props.text, props.documentOptions, props.mentions, props.streaming], update, {
  flush: 'post',
})

async function openLink(event: MouseEvent) {
  const target = event.target instanceof Element ? event.target : null
  const mention = target?.closest<HTMLButtonElement>('button.canvas-mention')
  if (mention) {
    const id = Number(mention.dataset.nodeId)
    if (Number.isInteger(id) && id > 0) {
      emit('locateNode', id)
    }
    return
  }
  const link = target?.closest('a')
  if (!link) {
    return
  }
  event.preventDefault()
  const url = link.getAttribute('href')
  if (isWebUrl(url)) {
    try {
      await window.api.openWebUrl(url)
    } catch (error) {
      toast(cleanErr(error))
    }
  } else if (url && props.documentOptions?.localLinks) {
    emit('localLink', url)
  }
}
</script>
<template>
  <div
    ref="root"
    class="markdown-text"
    @click="openLink"
    @auxclick.prevent
  ></div>
</template>
<style scoped>
.markdown-text {
  white-space: normal;
  overflow-wrap: anywhere;
  user-select: text;
  line-height: 1.8;
  min-width: 0;
}

.markdown-text :deep(p) {
  margin: 0 0 0.8em;
}

.markdown-text :deep(h1),
.markdown-text :deep(h2),
.markdown-text :deep(h3),
.markdown-text :deep(h4),
.markdown-text :deep(h5),
.markdown-text :deep(h6) {
  font-size: 1.02em;
  font-weight: 650;
  line-height: 1.4;
  margin: 1em 0 0.35em;
}

.markdown-text :deep(h1) {
  margin-block: 1.35em 0.55em;
  font-size: 1.5em;
}

.markdown-text :deep(h2) {
  margin-block: 1.25em 0.5em;
  font-size: 1.3em;
}

.markdown-text :deep(h3) {
  margin-block: 1.15em 0.4em;
  font-size: 1.14em;
}

.markdown-text :deep(ul),
.markdown-text :deep(ol) {
  padding-left: 1.6em;
  margin: 0.75em 0;
}

.markdown-text :deep(li) {
  margin: 0.3em 0;
}

.markdown-text :deep(li > p) {
  margin: 0.3em 0;
}

.markdown-text :deep(strong) {
  font-weight: 650;
}

.markdown-text :deep(code) {
  font-family: var(--mono);
  font-size: 0.92em;
  background: var(--hover);
  border: 1px solid color-mix(in srgb, var(--line2) 72%, transparent);
  border-radius: 4px;
  padding: 1px 5px;
  white-space: break-spaces;
}

.markdown-text :deep(pre) {
  max-width: 100%;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  padding: 12px;
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: 10px;
  margin: 0.8em 0;
  line-height: 1.6;
}

.markdown-text :deep(pre code) {
  padding: 0;
  border: 0;
  background: none;
  white-space: inherit;
}

.markdown-text :deep(blockquote) {
  margin: 1em 0;
  padding: 0.45em 0.85em;
  background: var(--side);
  border-inline-start: 2px solid var(--line2);
  color: var(--text2);
}

.markdown-text :deep(blockquote > :last-child) {
  margin-bottom: 0;
}

.markdown-text :deep(a) {
  color: var(--pink-deep);
  text-decoration: underline;
  text-underline-offset: 3px;
}

.markdown-text :deep(.canvas-mention) {
  display: inline;
  padding: 0;
  border: 0;
  background: transparent;
  color: var(--pink-deep);
  font: inherit;
  cursor: pointer;
}

.markdown-text :deep(.canvas-mention:hover) {
  text-decoration: underline;
  text-underline-offset: 2px;
}

.markdown-text :deep(table) {
  display: block;
  max-width: 100%;
  overflow-x: auto;
  overscroll-behavior-x: contain;
  border-collapse: collapse;
  font-size: 0.95em;
  margin: 0.8em 0;
}

.markdown-text :deep(th),
.markdown-text :deep(td) {
  min-width: 6em;
  padding: 7px 10px;
  vertical-align: top;
  border: 1px solid var(--line);
  text-align: left;
}

.markdown-text :deep(hr) {
  border: 0;
  border-top: 1px solid var(--line);
  margin: 1.45em 0;
}

.markdown-text :deep(img) {
  max-width: 100%;
  height: auto;
  border-radius: 6px;
}

.markdown-text :deep(> :first-child) {
  margin-top: 0;
}

.markdown-text :deep(> :last-child) {
  margin-bottom: 0;
}

.markdown-text :deep(.stream-caret)::after {
  content: '';
  display: inline-block;
  width: 0.5em;
  height: 0.5em;
  margin-left: 0.28em;
  border-radius: 50%;
  background: var(--pink);
  vertical-align: 0.06em;
  animation: md-stream-breathe 1.1s ease-in-out infinite;
}

@keyframes md-stream-breathe {
  0%,
  100% {
    opacity: 0.9;
    transform: scale(1);
  }

  50% {
    opacity: 0.35;
    transform: scale(0.72);
  }
}

@media (prefers-reduced-motion: no-preference) {
  .markdown-text :deep(.stream-fresh) {
    animation: md-stream-appear 260ms cubic-bezier(0.22, 1, 0.36, 1);
  }

  @keyframes md-stream-appear {
    from {
      opacity: 0.3;
      transform: translateY(2px);
    }
  }
}

@media (prefers-reduced-motion: reduce) {
  .markdown-text :deep(.stream-caret)::after {
    animation: none;
    opacity: 0.7;
  }
}
</style>
