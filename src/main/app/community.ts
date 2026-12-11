import { session, type Session, type WebContents } from 'electron'
import {
  communitySites,
  isPublicGalleryImage,
  isPublicGalleryPage,
  type CommunitySite,
} from '../../shared/communities'
import { enableCommunityImageMenu } from './community-image-menu'

export function configureCommunityBrowser(host: WebContents) {
  const sitesBySession = new Map<Session, CommunitySite>()
  host.on('will-attach-webview', (event, prefs, params) => {
    const site = communitySites.find(
      (entry) => entry.home === params.src && entry.partition === params.partition,
    )
    if (!site) {
      event.preventDefault()
      return
    }
    delete prefs.preload
    prefs.nodeIntegration = false
    prefs.nodeIntegrationInSubFrames = false
    prefs.contextIsolation = true
    prefs.sandbox = true
    prefs.webSecurity = true
    prefs.webviewTag = false
    const browsingSession = session.fromPartition(site.partition)
    sitesBySession.set(browsingSession, site)
    browsingSession.webRequest.onBeforeRequest((request, done) => {
      const type = request.resourceType
      if (type === 'mainFrame') {
        done({ cancel: !isPublicGalleryPage(request.url) })
        return
      }
      if (type === 'image') {
        const url = URL.parse(request.url)
        done({ cancel: !url || !isPublicGalleryImage(url) })
        return
      }
      done({ cancel: type === 'subFrame' || type === 'media' })
    })
    browsingSession.webRequest.onHeadersReceived((response, done) => {
      if (response.resourceType !== 'mainFrame' || !isPublicGalleryPage(response.url)) {
        done({})
        return
      }
      const headers = { ...response.responseHeaders }
      const csp = Object.keys(headers).find(
        (key) => key.toLowerCase() === 'content-security-policy',
      )
      const key = csp ?? 'Content-Security-Policy'
      headers[key] = [
        ...(headers[key] ?? []),
        'img-src https://explore.novelai.net/post/thumbnail/ https://explore.novelai.net/post/blob/; ' +
          "connect-src 'self' https://explore.novelai.net; frame-src 'none'; media-src 'none'; " +
          "worker-src 'none'; object-src 'none'; form-action 'none'",
      ]
      done({ responseHeaders: headers })
    })
    const allowsCopy = (permission: string, url: string) =>
      permission === 'clipboard-sanitized-write' &&
      URL.canParse(url) &&
      site.origins.includes(new URL(url).origin)
    browsingSession.setPermissionRequestHandler((_contents, permission, respond, details) => {
      respond(details.isMainFrame && allowsCopy(permission, details.requestingUrl))
    })
    browsingSession.setPermissionCheckHandler((_contents, permission, origin) =>
      allowsCopy(permission, origin),
    )
  })
  host.on('did-attach-webview', (_event, guest) => {
    const site = sitesBySession.get(guest.session)
    if (site) {
      enableCommunityImageMenu(host, guest, site)
    }
    guest.on('will-navigate', (event) => {
      if (!isPublicGalleryPage(event.url)) {
        event.preventDefault()
      }
    })
    guest.on('will-redirect', (event) => {
      if (event.isMainFrame && !isPublicGalleryPage(event.url)) {
        event.preventDefault()
      }
    })
    guest.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (site && isMainFrame && !isPublicGalleryPage(url)) {
        void guest.loadURL(site.home).catch((error) => console.error('返回公开图库失败', error))
      }
    })
    guest.setWindowOpenHandler(({ url }) => {
      if (isPublicGalleryPage(url)) {
        void guest.loadURL(url).catch((error) => console.error('打开社区作品失败', error))
      }
      return { action: 'deny' }
    })
  })
}
