import { BrowserWindow, Menu, type ContextMenuParams, type WebContents } from 'electron'
import {
  isPublicGalleryImage,
  isPublicGalleryPage,
  type CommunitySite,
} from '../../shared/communities'
import type { CommunityImagePhase, CommunityImageResult } from '../../shared/contracts/api'
import { communityPostPrompt, readCommunityPost } from '../modules/prompts/community-image'

async function loadPrompt(guest: WebContents, params: ContextMenuParams, onRestore: () => void) {
  const url = new URL(params.srcURL)
  if (!isPublicGalleryPage(guest.getURL()) || !isPublicGalleryImage(url)) {
    throw new Error('请在官方公开作品上导入提示词')
  }
  const id = url.pathname.split('/')[3]
  const signal = AbortSignal.timeout(20000)
  let record: string
  try {
    const response = await guest.session.fetch(new URL('/post/' + id, url.origin).href, {
      signal,
      redirect: 'error',
      credentials: 'omit',
      headers: { Accept: 'application/json' },
    })
    record = await readCommunityPost(response)
  } catch (error) {
    if (signal.aborted) {
      throw new Error('获取作品记录超时，请右键作品图片重试')
    }
    throw error
  }
  onRestore()
  return communityPostPrompt(record, id)
}

export function enableCommunityImageMenu(
  host: WebContents,
  guest: WebContents,
  site: CommunitySite,
) {
  let latest = 0
  guest.on('context-menu', (event, params) => {
    if (params.mediaType !== 'image' || !params.srcURL) {
      return
    }
    event.preventDefault()
    const window = BrowserWindow.fromWebContents(host)
    if (!window) {
      return
    }
    Menu.buildFromTemplate([
      {
        label: '导入到提示词',
        click: async () => {
          const request = ++latest
          const isCurrent = () => request === latest && !guest.isDestroyed() && !host.isDestroyed()
          const progress = (phase: CommunityImagePhase) => {
            if (isCurrent()) {
              host.send('community:image-prompt', {
                partition: site.partition,
                phase,
              } satisfies CommunityImageResult)
            }
          }
          progress('fetching')
          let result: CommunityImageResult
          try {
            const prompt = await loadPrompt(guest, params, () => progress('restoring'))
            result = { partition: site.partition, prompt }
          } catch (error) {
            result = {
              partition: site.partition,
              error: error instanceof Error ? error.message : '读取图片失败',
            }
          }
          if (isCurrent()) {
            host.send('community:image-prompt', result)
          }
        },
      },
    ]).popup({ window })
  })
}
