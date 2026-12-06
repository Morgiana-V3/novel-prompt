import { net, protocol } from 'electron'
import { pathToFileURL } from 'node:url'
import { IMAGE_SCHEME, imagePath, thumbnailResponse } from '../modules/images/access'
import { favoriteImagePath } from '../modules/images/recipes'

export function registerImageProtocol(): void {
  protocol.handle(IMAGE_SCHEME, (req) => {
    const url = new URL(req.url)
    const name = decodeURIComponent(url.pathname.replace(/^\/+/, ''))
    const path = url.hostname === 'favorite' ? favoriteImagePath(name) : imagePath(name)
    const parameter = url.searchParams.get('thumb')
    if (parameter !== null) {
      const size = Number(parameter)
      if (!/^\d{2,3}$/.test(parameter) || size < 64 || size > 640) {
        return new Response('Invalid thumbnail size', { status: 400 })
      }
      return thumbnailResponse(`${url.hostname}/${name}`, path, size, req.signal)
    }
    if (!path) {
      return new Response('Not found', { status: 404 })
    }
    return net.fetch(pathToFileURL(path).toString())
  })
}
