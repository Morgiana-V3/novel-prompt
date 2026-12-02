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
    title: '读取无限画布',
    description:
      '读取已打开的无限画布标签、活动标签、选择、节点、连线及结果版本。默认读活动标签，可指定 tab_id；不打开窗口或切换标签。document.camera 返回相对视口中心的屏幕像素偏移 x/y 和缩放比例 zoom（1 为 100%）。按 nextOffset 分页，跨页核对 revision。node_id 精确读一个节点，可用 output_id 补读指定历史结果。根据 activeOutputId 找当前展示版本，read_image(name=galleryName) 或 read_image(favorite_id=favoriteId) 查看实际像素。chat.draftAttachments 和 message.attachments 返回附件摘要，附图用 read_image(name=imageName) 查看。include_attachment_text=true 读取当前会话待发送文档正文；带 message_id 时改读指定消息的文档，可用 latestUserMessageId 定位。',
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
        include_attachment_text: {
          type: 'boolean',
          description: '读取文档附件正文，默认仅返回摘要',
        },
        output_id: { type: 'string', minLength: 1, maxLength: 256 },
        offset: { type: 'integer', minimum: 0 },
        limit: { type: 'integer', minimum: 1, maximum: 100 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    run: async (args, signal) => {
      if (args.output_id !== undefined && args.node_id === undefined) {
        throw new Error('output_id 需要同时指定操作卡 node_id')
      }
      if (args.node_id !== undefined && (args.offset !== undefined || args.limit !== undefined)) {
        throw new Error('按节点读取时请省略分页参数')
      }
      const context = await read(
        {
          messageId: args.message_id as string | undefined,
          includeAttachmentText: args.include_attachment_text === true,
          tabId: args.tab_id as string | undefined,
          nodeId: args.node_id as number | undefined,
          outputId: args.output_id as string | undefined,
          offset: Number(args.offset ?? 0),
          limit: Number(args.limit ?? 30),
        },
        signal,
      )
      return JSON.stringify(context)
    },
  }
}
