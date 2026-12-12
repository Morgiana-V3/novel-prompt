import type {
  CanvasContextQuery,
  CanvasWindowContext,
} from '../../../../shared/contracts/canvas-context'
import type { McpTool } from '../types'

export function canvasContextTool(
  read: (query: CanvasContextQuery, signal: AbortSignal) => Promise<CanvasWindowContext>,
): McpTool {
  return {
    name: 'get_infinite_canvas_context',
    title: '读取画布',
    description:
      '读取已打开的画布标签、活动标签、选择、节点、连线及结果版本。默认读活动标签，可指定 tab_id；不打开窗口或切换标签。open 表示窗口存在，visibility 为 visible 时才可截图和执行前台动作。document.camera 返回相对视口中心的屏幕像素偏移 x/y 和缩放比例 zoom（1 为 100%）。按 nextOffset 分页，跨页核对 revision。node_id 精确读一个节点，可用 output_id 补读指定历史结果。node_id 与 output_offset/output_limit 分页枚举历史输出，nextOutputOffset 为空表示结束。消息提供 references，以及待采纳方案的 edit 和 differences。activeOutputId 为当前展示的结果版本，read_image(name=galleryName) 或 read_image(favorite_id=favoriteId) 查看实际像素。chat.draftAttachments 和 message.attachments 返回附件摘要，附图用 read_image(name=imageName) 查看。include_attachment_text=true 读取当前会话待发送文档正文；带 message_id 时改读指定消息的文档，可用 latestUserMessageId 定位。',
    inputSchema: {
      type: 'object',
      properties: {
        tab_id: { type: 'string', minLength: 1, maxLength: 100 },
        node_id: { type: 'integer', minimum: 1 },
        message_id: {
          type: 'string',
          minLength: 1,
          maxLength: 256,
          description: '读取指定的画布聊天消息或建议',
        },
        include_mask_preview: {
          type: 'boolean',
          description:
            '与 node_id 一起读取该重绘卡当前的黑白遮罩 PNG。白色是重绘区，黑色是保留区。',
        },
        mask_size: {
          type: 'string',
          enum: ['preview', 'source'],
          description:
            '与 node_id 一起读取遮罩。preview 与 include_mask_preview:true 相同，最长边 256。source 使用实际底图尺寸，返回的 PNG 图片块可直接用于 plan_inpaint 的 mask_base64。',
        },
        include_attachment_text: {
          type: 'boolean',
          description: '读取文档附件正文，默认仅返回摘要',
        },
        output_offset: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
        output_limit: { type: 'integer', minimum: 1, maximum: 100 },
        output_id: { type: 'string', minLength: 1, maxLength: 256 },
        offset: { type: 'integer', minimum: 0 },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (args, signal) => {
      if (args.mask_size !== undefined && args.include_mask_preview === false) {
        throw new Error('mask_size 与 include_mask_preview:false 不能一起使用')
      }
      const maskSize =
        (args.mask_size as CanvasContextQuery['maskSize']) ??
        (args.include_mask_preview === true ? 'preview' : undefined)
      if (maskSize && args.node_id === undefined) {
        throw new Error('遮罩预览须指定局部重绘卡的 node_id')
      }
      if (args.output_id !== undefined && args.node_id === undefined) {
        throw new Error('output_id 需要同时指定节点 node_id')
      }
      if (args.node_id !== undefined && (args.offset !== undefined || args.limit !== undefined)) {
        throw new Error('按节点读取时请省略分页参数')
      }
      const historyPage = args.output_offset !== undefined || args.output_limit !== undefined
      if (historyPage && (args.node_id === undefined || args.output_id !== undefined)) {
        throw new Error('输出分页须指定 node_id 并省略 output_id')
      }
      const context = await read(
        {
          messageId: args.message_id as string | undefined,
          maskSize,
          includeAttachmentText: args.include_attachment_text === true,
          tabId: args.tab_id as string | undefined,
          nodeId: args.node_id as number | undefined,
          outputOffset: historyPage ? Number(args.output_offset ?? 0) : undefined,
          outputLimit: args.output_limit as number | undefined,
          outputId: args.output_id as string | undefined,
          offset: Number(args.offset ?? 0),
          limit: Number(args.limit ?? 30),
        },
        signal,
      )
      const { maskPreviewPng, ...data } = context
      if (!maskPreviewPng) {
        if (maskSize) {
          throw new Error('画布未打开或没有返回遮罩')
        }
        return JSON.stringify(data)
      }
      return {
        structuredContent: data,
        content: [
          { type: 'text', text: JSON.stringify(data) },
          { type: 'image', mimeType: 'image/png', data: maskPreviewPng },
        ],
      }
    },
  }
}
